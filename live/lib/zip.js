// Zip files, as much as session exports need (net/transfer.js): contents stay Blobs, so large files are never all in memory
// (compressing is for the app's own files, which are small enough). Reads its own and those of other tools (someone may have
// unpacked and packed one again). No zip64: a file or an archive of 4 GB or more is refused.
const LIMIT = 0xffffffff;
const UTF8 = 0x0800; // flag: names are UTF-8

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

async function crc32(blob) {
  let c = 0xffffffff;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return (c ^ 0xffffffff) >>> 0;
    for (let i = 0; i < value.length; i++) c = TABLE[(c ^ value[i]) & 0xff] ^ (c >>> 8);
  }
}

/** Little-endian fields: [[bytes (2 or 4), value], …]. */
function record(fields) {
  const out = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, v] of fields) {
    if (size === 2) out.setUint16(at, v, true);
    else out.setUint32(at, v, true);
    at += size;
  }
  return out.buffer;
}

/** @param {{ name: string, data: Blob | Uint8Array | string, compress?: boolean }[]} files @returns {Promise<Blob>} */
export async function writeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  if (files.length >= 0xffff) throw new Error('too many files for a zip');
  for (const f of files) {
    const blob = f.data instanceof Blob ? f.data : new Blob([f.data]);
    const name = new TextEncoder().encode(f.name);
    const packed = f.compress ? await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob() : blob;
    const start = offset;
    if (start + packed.size >= LIMIT || blob.size >= LIMIT) throw new Error('the export would be 4 GB or more, which this zip format cannot hold');
    // From "version needed" to "extra length": the same in both headers.
    const common = [[2, 20], [2, UTF8], [2, f.compress ? 8 : 0], [2, time], [2, date], [4, await crc32(blob)], [4, packed.size], [4, blob.size], [2, name.length], [2, 0]];
    parts.push(record([[4, 0x04034b50], ...common]), name, packed);
    offset += 30 + name.length + packed.size;
    central.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, start]]), name);
    centralSize += 46 + name.length;
  }
  if (offset + centralSize >= LIMIT) throw new Error('the export would be 4 GB or more, which this zip format cannot hold');
  const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, centralSize], [4, offset], [2, 0]]);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

/**
 * The files of a zip: name -> { size, blob() }. blob() reads (and unpacks) one, and rejects if it is longer than it says.
 * @param {Blob} zip
 */
export async function readZip(zip) {
  const view = async (from, to) => new DataView(await zip.slice(from, to).arrayBuffer());
  const tailAt = Math.max(0, zip.size - 65557); // the end record, with the longest comment it can have
  const tail = await view(tailAt, zip.size);
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  const count = tail.getUint16(e + 10, true);
  const size = tail.getUint32(e + 12, true);
  const start = tail.getUint32(e + 16, true);
  if (start === LIMIT || count === 0xffff) throw new Error('zip64 files are not supported');
  if (start + size > zip.size) throw new Error('the zip file is damaged or incomplete');
  const dir = await view(start, start + size);
  const files = new Map();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || dir.getUint32(at, true) !== 0x02014b50) throw new Error('the zip file is damaged');
    const method = dir.getUint16(at + 10, true);
    const packed = dir.getUint32(at + 20, true);
    const full = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const local = dir.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, at + 46, nameLength));
    at += 46 + nameLength + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
    if (name.endsWith('/')) continue;
    files.set(name, {
      size: full,
      async blob() {
        const h = await view(local, local + 30);
        if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw new Error(`${name}: the zip file is damaged`);
        const from = local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const data = zip.slice(from, from + packed);
        if (method === 0) return data;
        if (method !== 8) throw new Error(`${name}: compressed in a way that isn't supported`);
        const chunks = [];
        let n = 0;
        const reader = data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          n += value.length;
          if (n > full) throw (reader.cancel().catch(() => {}), new Error(`${name}: larger than the zip file says`));
          chunks.push(value);
        }
        return new Blob(chunks);
      },
    });
  }
  return files;
}
