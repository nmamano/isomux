// The free space and size of a disk (disk-space.ts), against node's own
// statfs.

import { expect, it } from "bun:test";
import { statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dfDiskSpace, diskSpace, diskSpaceSync } from "./disk-space.ts";

// df is the fallback for a Mac whose statfs gives no block size. Another
// process writes to the disk between two reads, so the free space is near,
// not equal.
it.each([
  ["diskSpaceSync", diskSpaceSync],
  ["diskSpace", diskSpace],
  ["dfDiskSpace", dfDiskSpace],
])("%s reads the free space and the size", async (_name, read) => {
  const space = await read(tmpdir());
  const fs = statfsSync(tmpdir());
  const free = Number(fs.bavail) * Number(fs.bsize);
  expect(space.availableBytes).toBeGreaterThan(0);
  expect(space.sizeBytes).toBeGreaterThan(space.availableBytes);
  if (free > 0) {
    expect(Math.abs(space.availableBytes - free)).toBeLessThan(free / 10 + 1e8);
    expect(space.sizeBytes).toBe(Number(fs.blocks) * Number(fs.bsize));
  }
});

it("a folder that does not exist is an error, not an empty disk", async () => {
  const gone = join(tmpdir(), "no-such-folder-520f054c");
  expect(() => diskSpaceSync(gone)).toThrow(/ENOENT/);
  expect(() => dfDiskSpace(gone)).toThrow(/exit 1/);
  await expect(diskSpace(gone)).rejects.toThrow(/ENOENT/);
});
