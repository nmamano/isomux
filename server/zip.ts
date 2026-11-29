// Small, deterministic ZIP (stored entries). No customer-side archive tool.
// Used for the browser extension download and the Mac companion download.
// mode: a Unix file mode (for example 0o755) that the unzip tool restores;
// without it the bytes are those of a plain ZIP entry.
export function storedZip(
  entries: { name: string; data: Uint8Array; mode?: number }[],
): Buffer {
  const locals: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const { name, data, mode } of entries) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(name))
      throw new Error("Invalid ZIP entry name");
    const filename = Buffer.from(name);
    const crc = Bun.hash.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12); // 1980-01-01, fixed metadata
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    // Version made by: 2.0, and Unix (3) when the entry carries a mode, so
    // unzip tools (Archive Utility, unzip) restore it from the external
    // attributes.
    central.writeUInt16LE(mode === undefined ? 20 : (3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    if (mode !== undefined)
      central.writeUInt32LE(((0o100000 | (mode & 0o7777)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, filename, Buffer.from(data));
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const central = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
