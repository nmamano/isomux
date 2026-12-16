// A small PNG encoder for the preview-capture tests (task 9bd377fb). It builds
// the files that isBlankPng reads: 8-bit RGB or RGBA, one filter type per row,
// IDAT split into chunks. It is independent of the decoder under test, so a
// test's expected value never comes from the code it checks.

import { deflateSync } from "zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

export const PNG_SIG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export function ihdr(o: {
  width: number;
  height: number;
  bitDepth?: number;
  colorType?: number;
  interlace?: number;
}): Buffer {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(o.width, 0);
  d.writeUInt32BE(o.height, 4);
  d[8] = o.bitDepth ?? 8;
  d[9] = o.colorType ?? 2;
  d[10] = 0;
  d[11] = 0;
  d[12] = o.interlace ?? 0;
  return pngChunk("IHDR", d);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Filter one raw row (PNG spec, section 9): prev is the raw row above, or
// zeros for the first row.
function filterRow(
  type: number,
  row: Uint8Array,
  prev: Uint8Array,
  bpp: number,
): Uint8Array {
  const out = new Uint8Array(row.length + 1);
  out[0] = type;
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? row[i - bpp]! : 0;
    const b = prev[i]!;
    const c = i >= bpp ? prev[i - bpp]! : 0;
    const pred =
      type === 0
        ? 0
        : type === 1
          ? a
          : type === 2
            ? b
            : type === 3
              ? Math.floor((a + b) / 2)
              : paeth(a, b, c);
    out[i + 1] = (row[i]! - pred) & 0xff;
  }
  return out;
}

export interface PngImage {
  width: number;
  height: number;
  // 3 (RGB) or 4 (RGBA) channels per pixel.
  channels: 3 | 4;
  // The color of pixel (x, y).
  pixel: (x: number, y: number) => number[];
}

// One color everywhere, except the pixels `odd` names.
export function image(
  width: number,
  height: number,
  color: number[],
  odd: Array<[number, number, number[]]> = [],
): PngImage {
  const channels = color.length as 3 | 4;
  return {
    width,
    height,
    channels,
    pixel: (x, y) => odd.find(([ox, oy]) => ox === x && oy === y)?.[2] ?? color,
  };
}

export function encodePng(
  img: PngImage,
  o: {
    // The filter type of each row, repeated when shorter than the image.
    filters?: number[];
    // The size of each IDAT chunk; one chunk when absent.
    idatChunk?: number;
    // Chunks to put between IHDR and the first IDAT.
    extraChunks?: Buffer[];
  } = {},
): Buffer {
  const filters = o.filters ?? [0];
  const rowLen = img.width * img.channels;
  const raw: Uint8Array[] = [];
  let prev = new Uint8Array(rowLen);
  for (let y = 0; y < img.height; y++) {
    const row = new Uint8Array(rowLen);
    for (let x = 0; x < img.width; x++)
      row.set(img.pixel(x, y), x * img.channels);
    raw.push(filterRow(filters[y % filters.length]!, row, prev, img.channels));
    prev = row;
  }
  const z = deflateSync(Buffer.concat(raw));
  const size = o.idatChunk ?? z.length;
  const idats: Buffer[] = [];
  for (let i = 0; i < z.length; i += size)
    idats.push(pngChunk("IDAT", z.subarray(i, i + size)));
  return Buffer.concat([
    PNG_SIG,
    ihdr({
      width: img.width,
      height: img.height,
      colorType: img.channels === 4 ? 6 : 2,
    }),
    ...(o.extraChunks ?? []),
    ...idats,
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}
