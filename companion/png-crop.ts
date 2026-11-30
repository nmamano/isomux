// Crops a PNG on the companion, so only the part of a window an agent asked
// for leaves the member's computer. It fails closed: on any input it cannot
// read, it gives nothing, never the image it was given.
import { crc32, deflateSync, inflateSync } from "node:zlib";

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Samples per pixel, per colour type.
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// The largest inflated image the crop reads (a driver screenshot is about
// 1568x1568 RGBA, under 10 MB).
const MAX_RAW = 256 * 1024 * 1024;

// The base64 PNG cut to rect (whole image pixels, clamped to the image), or
// undefined when the crop is empty or the PNG cannot be cropped: interlaced,
// a bit depth below 8, or not a valid PNG.
export function cropPng(
  pngBase64: string,
  rect: PixelRect,
): string | undefined {
  try {
    return crop(Buffer.from(pngBase64, "base64"), rect);
  } catch {
    return undefined;
  }
}

function crop(buf: Buffer, rect: PixelRect): string | undefined {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) return undefined;
  let ihdr: Buffer | undefined;
  let plte: Buffer | undefined;
  let trns: Buffer | undefined;
  const idat: Buffer[] = [];
  let ended = false;
  for (let pos = 8; pos + 12 <= buf.length;) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    if (pos + 12 + length > buf.length) return undefined;
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (type === "IHDR") ihdr = body;
    else if (type === "PLTE") plte = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") {
      ended = true;
      break;
    }
    pos += 12 + length;
  }
  if (!ended || !ihdr || ihdr.length !== 13 || !idat.length) return undefined;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const channels = CHANNELS[colorType];
  if (!channels || ihdr[12] !== 0) return undefined;
  if (bitDepth !== 8 && !(bitDepth === 16 && colorType !== 3)) return undefined;
  if (colorType === 3 && !plte) return undefined;
  const bpp = (channels * bitDepth) / 8;
  const rowBytes = width * bpp;

  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
  if (x1 <= x0 || y1 <= y0) return undefined;

  // The data length must match the header before any buffer of the header's
  // size is made: a bad IHDR cannot ask for a huge allocation.
  const expected = height * (rowBytes + 1);
  if (expected > MAX_RAW) return undefined;
  const raw = inflateSync(Buffer.concat(idat), {
    maxOutputLength: expected + 1,
  });
  if (raw.length !== expected) return undefined;

  // Unfilter only the rows up to the crop's bottom edge; each row needs the
  // one above it.
  let prior = new Uint8Array(rowBytes);
  const outRowBytes = (x1 - x0) * bpp;
  const out = Buffer.alloc((y1 - y0) * (outRowBytes + 1));
  for (let y = 0; y < y1; y++) {
    const start = y * (rowBytes + 1);
    const filter = raw[start];
    const row = new Uint8Array(raw.subarray(start + 1, start + 1 + rowBytes));
    if (!unfilter(filter, row, prior, bpp)) return undefined;
    if (y >= y0) {
      // Filter byte 0 (None) for every output row.
      const at = (y - y0) * (outRowBytes + 1);
      out.set(row.subarray(x0 * bpp, x1 * bpp), at + 1);
    }
    prior = row;
  }

  const head = Buffer.from(ihdr);
  head.writeUInt32BE(x1 - x0, 0);
  head.writeUInt32BE(y1 - y0, 4);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", head),
    ...(plte ? [chunk("PLTE", plte)] : []),
    ...(trns ? [chunk("tRNS", trns)] : []),
    chunk("IDAT", deflateSync(out)),
    chunk("IEND", new Uint8Array()),
  ]).toString("base64");
}

// Undoes one row's filter in place. False for an unknown filter type.
function unfilter(
  filter: number,
  row: Uint8Array,
  prior: Uint8Array,
  bpp: number,
): boolean {
  switch (filter) {
    case 0:
      return true;
    case 1:
      for (let i = bpp; i < row.length; i++)
        row[i] = (row[i] + row[i - bpp]) & 0xff;
      return true;
    case 2:
      for (let i = 0; i < row.length; i++) row[i] = (row[i] + prior[i]) & 0xff;
      return true;
    case 3:
      for (let i = 0; i < row.length; i++) {
        const a = i >= bpp ? row[i - bpp] : 0;
        row[i] = (row[i] + ((a + prior[i]) >> 1)) & 0xff;
      }
      return true;
    case 4:
      for (let i = 0; i < row.length; i++) {
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = prior[i];
        const c = i >= bpp ? prior[i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        row[i] =
          (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      return true;
    default:
      return false;
  }
}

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

// The width and height in a PNG's header, or undefined when it has none.
export function pngSize(
  pngBase64: string,
): { width: number; height: number } | undefined {
  const head = Buffer.from(pngBase64.slice(0, 44), "base64");
  if (
    head.length < 24 ||
    !head.subarray(0, 8).equals(SIGNATURE) ||
    head.toString("latin1", 12, 16) !== "IHDR"
  )
    return undefined;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}
