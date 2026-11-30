// A small PNG encoder and decoder for companion tests, written apart from
// companion/png-crop.ts so a test does not check the crop with its own code.
// The encoder can give each row its own filter type, so a crop that does not
// undo every filter shows wrong pixels.
import { crc32, deflateSync, inflateSync } from "node:zlib";

export interface Png {
  width: number;
  height: number;
  // 0 gray, 2 RGB, 3 palette, 4 gray + alpha, 6 RGBA.
  colorType: number;
  bitDepth: number;
  // Unfiltered samples, row after row, no filter bytes.
  data: Uint8Array;
  palette?: Uint8Array;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const bytesPerPixel = (p: Pick<Png, "colorType" | "bitDepth">) =>
  (CHANNELS[p.colorType] * p.bitDepth) / 8;

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(
    crc32(Buffer.concat([Buffer.from(type, "latin1"), body])) >>> 0,
  );
  return Buffer.concat([head, body, crc]);
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

// Row y uses filter filters[y % filters.length] (0 None, 1 Sub, 2 Up,
// 3 Average, 4 Paeth). The IDAT is split in two chunks, as encoders may do.
export function encodePng(
  p: Png,
  options: { filters?: number[]; interlace?: boolean } = {},
): string {
  const filters = options.filters ?? [0];
  const bpp = Math.max(1, bytesPerPixel(p));
  const rowBytes = Math.ceil(
    (p.width * CHANNELS[p.colorType] * p.bitDepth) / 8,
  );
  const raw = Buffer.alloc(p.height * (rowBytes + 1));
  for (let y = 0; y < p.height; y++) {
    const filter = filters[y % filters.length];
    raw[y * (rowBytes + 1)] = filter;
    for (let i = 0; i < rowBytes; i++) {
      const x = p.data[y * rowBytes + i];
      const a = i >= bpp ? p.data[y * rowBytes + i - bpp] : 0;
      const b = y > 0 ? p.data[(y - 1) * rowBytes + i] : 0;
      const c = y > 0 && i >= bpp ? p.data[(y - 1) * rowBytes + i - bpp] : 0;
      const predicted = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      raw[y * (rowBytes + 1) + 1 + i] = (x - predicted) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(p.width, 0);
  ihdr.writeUInt32BE(p.height, 4);
  ihdr[8] = p.bitDepth;
  ihdr[9] = p.colorType;
  ihdr[12] = options.interlace ? 1 : 0;
  const idat = deflateSync(raw);
  const half = idat.length >> 1;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    ...(p.palette ? [chunk("PLTE", p.palette)] : []),
    chunk("IDAT", idat.subarray(0, half)),
    chunk("IDAT", idat.subarray(half)),
    chunk("IEND", new Uint8Array()),
  ]).toString("base64");
}

// Decodes a non-interlaced PNG of bit depth 8 or 16, checking every chunk's
// CRC; throws on anything else.
export function decodePng(base64: string): Png {
  const buf = Buffer.from(base64, "base64");
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG");
  let pos = 8;
  let ihdr: Buffer | undefined;
  let palette: Uint8Array | undefined;
  const idat: Buffer[] = [];
  for (;;) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    const crc = buf.readUInt32BE(pos + 8 + length);
    if (crc32(buf.subarray(pos + 4, pos + 8 + length)) >>> 0 !== crc)
      throw new Error(`bad CRC in ${type}`);
    pos += 12 + length;
    if (type === "IHDR") ihdr = body;
    else if (type === "PLTE") palette = new Uint8Array(body);
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
  }
  if (!ihdr) throw new Error("no IHDR");
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  if (ihdr[12] !== 0) throw new Error("interlaced");
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error("bit depth");
  const bpp = bytesPerPixel({ colorType, bitDepth });
  const rowBytes = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== height * (rowBytes + 1)) throw new Error("data length");
  const data = new Uint8Array(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    for (let i = 0; i < rowBytes; i++) {
      const v = raw[y * (rowBytes + 1) + 1 + i];
      const a = i >= bpp ? data[y * rowBytes + i - bpp] : 0;
      const b = y > 0 ? data[(y - 1) * rowBytes + i] : 0;
      const c = y > 0 && i >= bpp ? data[(y - 1) * rowBytes + i - bpp] : 0;
      const predicted = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      if (predicted === undefined) throw new Error("bad filter");
      data[y * rowBytes + i] = (v + predicted) & 0xff;
    }
  }
  return {
    width,
    height,
    colorType,
    bitDepth,
    data,
    ...(palette ? { palette } : {}),
  };
}

// An 8-bit RGBA image whose every pixel names its place: R = x, G = y,
// B = seed, A = 255.
export function placePng(width: number, height: number, seed: number): Png {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data.set([x, y, seed, 255], (y * width + x) * 4);
  return { width, height, colorType: 6, bitDepth: 8, data };
}

// The pixels a correct crop of placePng gives: the rectangle at (x, y).
export function placeCrop(
  x: number,
  y: number,
  w: number,
  h: number,
  seed: number,
): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++)
      data.set([x + i, y + j, seed, 255], (j * w + i) * 4);
  return data;
}
