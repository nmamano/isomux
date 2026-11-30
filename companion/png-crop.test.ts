// cropPng is what keeps the rest of a window on the member's computer: it
// must give exactly the pixels of the rectangle, and nothing (undefined) when
// it cannot, never the image it was given.
import { test, expect } from "bun:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { cropPng } from "./png-crop";
import { decodePng, encodePng, type Png } from "./test-fixtures/png";

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

// A width x 6 image of pseudo-random samples (no two neighbours alike by
// accident), in the given format.
function image(colorType: number, bitDepth: number, seed = 1, width = 7): Png {
  const rowBytes = Math.ceil((width * CHANNELS[colorType]! * bitDepth) / 8);
  const data = new Uint8Array(6 * rowBytes);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    data[i] = colorType === 3 ? (s >>> 16) % 4 : s >>> 24;
  }
  const palette =
    colorType === 3
      ? new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9])
      : undefined;
  return {
    width,
    height: 6,
    colorType,
    bitDepth,
    data,
    ...(palette ? { palette } : {}),
  };
}

// The samples of rect cut out of p by hand.
function cut(p: Png, x: number, y: number, w: number, h: number) {
  const bpp = (CHANNELS[p.colorType]! * p.bitDepth) / 8;
  const rowBytes = p.width * bpp;
  const out = new Uint8Array(w * h * bpp);
  for (let j = 0; j < h; j++)
    out.set(
      p.data.subarray(
        (y + j) * rowBytes + x * bpp,
        (y + j) * rowBytes + (x + w) * bpp,
      ),
      j * w * bpp,
    );
  return out;
}

// Row 0 uses Paeth (its prior row is zeros), and rows 1-4, the rows the
// crop keeps, use Sub, Up, Average and Paeth: a wrong unfilter of any type
// shows in the crop's own pixels.
const FILTERS = [4, 1, 2, 3, 4, 0];

const FORMATS = [
  { name: "RGBA 8-bit", colorType: 6, bitDepth: 8 },
  { name: "RGB 8-bit", colorType: 2, bitDepth: 8 },
  { name: "gray 16-bit", colorType: 0, bitDepth: 16 },
  { name: "gray + alpha 8-bit", colorType: 4, bitDepth: 8 },
  { name: "palette 8-bit", colorType: 3, bitDepth: 8 },
];

for (const f of FORMATS)
  test(`a crop of a ${f.name} PNG with every filter type has exactly the rectangle's pixels`, () => {
    const p = image(f.colorType, f.bitDepth);
    const out = cropPng(encodePng(p, { filters: FILTERS }), {
      x: 2,
      y: 1,
      w: 4,
      h: 4,
    });
    expect(out).toBeDefined();
    const got = decodePng(out!);
    expect([got.width, got.height, got.colorType, got.bitDepth]).toEqual([
      4,
      4,
      f.colorType,
      f.bitDepth,
    ]);
    expect(Buffer.from(got.data).equals(Buffer.from(cut(p, 2, 1, 4, 4)))).toBe(
      true,
    );
    if (p.palette)
      expect(
        Buffer.from(got.palette ?? []).equals(Buffer.from(p.palette)),
      ).toBe(true);
  });

test("a rectangle partly outside the image is cut to the image", () => {
  const p = image(6, 8);
  const png = encodePng(p, { filters: FILTERS });
  const bottomRight = decodePng(cropPng(png, { x: 5, y: 4, w: 10, h: 10 })!);
  expect([bottomRight.width, bottomRight.height]).toEqual([2, 2]);
  expect(
    Buffer.from(bottomRight.data).equals(Buffer.from(cut(p, 5, 4, 2, 2))),
  ).toBe(true);
  const topLeft = decodePng(cropPng(png, { x: -3, y: -2, w: 5, h: 4 })!);
  expect([topLeft.width, topLeft.height]).toEqual([2, 2]);
  expect(
    Buffer.from(topLeft.data).equals(Buffer.from(cut(p, 0, 0, 2, 2))),
  ).toBe(true);
});

test("a rectangle with nothing of the image in it gives no image", () => {
  const png = encodePng(image(6, 8));
  // The control: the same image crops.
  expect(cropPng(png, { x: 0, y: 0, w: 1, h: 1 })).toBeDefined();
  expect(cropPng(png, { x: 7, y: 0, w: 3, h: 3 })).toBeUndefined();
  expect(cropPng(png, { x: 0, y: 6, w: 3, h: 3 })).toBeUndefined();
  expect(cropPng(png, { x: -5, y: 0, w: 5, h: 3 })).toBeUndefined();
  expect(cropPng(png, { x: 1, y: 1, w: 0, h: 3 })).toBeUndefined();
  expect(cropPng(png, { x: 1, y: 1, w: 3, h: 0 })).toBeUndefined();
});

test("a PNG the crop cannot read gives no image, never the input", () => {
  const good = encodePng(image(6, 8));
  const rect = { x: 1, y: 1, w: 3, h: 3 };
  expect(cropPng(good, rect)).toBeDefined();
  const bytes = Buffer.from(good, "base64");

  // Interlaced, and a bit depth below 8.
  expect(
    cropPng(encodePng(image(6, 8), { interlace: true }), rect),
  ).toBeUndefined();
  // Width 8 at 4 bits, cut at even columns: whole bytes everywhere, so only
  // the depth check refuses it, not the data length or a fractional offset.
  expect(
    cropPng(encodePng(image(3, 4, 1, 8)), { x: 2, y: 1, w: 4, h: 3 }),
  ).toBeUndefined();
  // Not a PNG, and a PNG cut short.
  expect(
    cropPng(Buffer.from("not a png at all").toString("base64"), rect),
  ).toBeUndefined();
  expect(
    cropPng(bytes.subarray(0, bytes.length - 30).toString("base64"), rect),
  ).toBeUndefined();

  // A filter type that does not exist in row 2.
  const p = image(6, 8);
  const badFilter = decodeRaw(encodePng(p));
  badFilter.raw[2 * (7 * 4 + 1)] = 5;
  expect(cropPng(rebuild(badFilter), rect)).toBeUndefined();

  // One row more in the IHDR than in the data: the rows the crop needs
  // are all there, so only the data length check refuses it.
  const short = decodeRaw(encodePng(p));
  short.ihdr.writeUInt32BE(7, 4);
  expect(cropPng(rebuild(short), rect)).toBeUndefined();

  // An IHDR that claims a far larger image than the data holds: refused
  // quickly, without a buffer of that size.
  const huge = decodeRaw(encodePng(p));
  huge.ihdr.writeUInt32BE(60_000, 0);
  huge.ihdr.writeUInt32BE(60_000, 4);
  const started = performance.now();
  expect(cropPng(rebuild(huge), rect)).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(1000);
});

// The IHDR and the inflated image data of an encodePng output, to corrupt
// one part and encode the result again with valid CRCs.
function decodeRaw(base64: string) {
  const buf = Buffer.from(base64, "base64");
  let pos = 8;
  let ihdr = Buffer.alloc(0);
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const body = Buffer.from(buf.subarray(pos + 8, pos + 8 + length));
    if (type === "IHDR") ihdr = body;
    if (type === "IDAT") idat.push(body);
    pos += 12 + length;
  }
  return { ihdr, raw: inflateSync(Buffer.concat(idat)) };
}

function rebuild(parts: { ihdr: Buffer; raw: Uint8Array }): string {
  const chunk = (type: string, body: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(
      crc32(Buffer.concat([Buffer.from(type, "latin1"), body])) >>> 0,
    );
    return Buffer.concat([head, body, crc]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", parts.ihdr),
    chunk("IDAT", deflateSync(parts.raw)),
    chunk("IEND", new Uint8Array()),
  ]).toString("base64");
}
