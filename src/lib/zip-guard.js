/*
 * An .xlsx is a zip. Before a workbook library unpacks one, read the zip's
 * own directory (at the end of the file) and refuse a file that says it would
 * unpack to far more than any real spreadsheet - a "zip bomb" built to
 * exhaust the server's memory - or that has an absurd number of parts.
 *
 * A file a student hands in is read the same way, from only its last bytes
 * (zipEntriesFromTail): it is never unpacked here, but the names in its
 * directory tell a real Word, PowerPoint or Excel file from a renamed ZIP.
 */
const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
/** The end record is 22 bytes, after which a comment of up to 64 KB may follow. */
const END_SEARCH = 22 + 0xFFFF;

/**
 * Walks the directory of a zip `size` bytes long, of which `buffer` holds the
 * bytes from `base` to the end. Throws `refuse(reason)`'s error unless it is
 * a zip within the limits; returns its entries, unpacked size and names.
 */
function walkDirectory(buffer, base, size, { maxEntries, maxUnpackedBytes, refuse, names: wantNames }) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw refuse('not a zip');
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - END_SEARCH); at -= 1) {
    if (buffer.readUInt32LE(at) === END_OF_DIRECTORY) { end = at; break; }
  }
  if (end < 0) throw refuse('not a zip');
  const entries = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryAt = buffer.readUInt32LE(end + 16);
  // ZIP64 (sizes too large for the classic fields) never comes from a file this size.
  if (entries === 0xFFFF || directoryAt === 0xFFFFFFFF || directorySize === 0xFFFFFFFF) throw refuse('zip64');
  if (entries > maxEntries) throw refuse('too many parts');
  if (directoryAt + directorySize > size) throw refuse('truncated');
  // Only the end of the file is here: a directory that starts before it cannot be read.
  if (directoryAt < base) throw refuse('directory too large');
  let at = directoryAt - base;
  let unpacked = 0;
  const names = [];
  for (let index = 0; index < entries; index += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== DIRECTORY_ENTRY) throw refuse('corrupt directory');
    const packed = buffer.readUInt32LE(at + 20);
    const unpackedSize = buffer.readUInt32LE(at + 24);
    if (packed === 0xFFFFFFFF || unpackedSize === 0xFFFFFFFF) throw refuse('zip64');
    unpacked += unpackedSize;
    if (unpacked > maxUnpackedBytes) throw refuse('too large unpacked');
    const nameLength = buffer.readUInt16LE(at + 28);
    if (wantNames) {
      if (at + 46 + nameLength > buffer.length) throw refuse('corrupt directory');
      names.push(buffer.toString('utf8', at + 46, at + 46 + nameLength));
    }
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return { entries, unpacked, names };
}

/** Throws `refuse(reason)`'s error unless the zip in `buffer` stays within the limits. */
export function checkZip(buffer, { maxEntries = 2_000, maxUnpackedBytes = 100 * 1024 * 1024, refuse = (reason) => new Error(reason) } = {}) {
  const { entries, unpacked } = walkDirectory(buffer, 0, Buffer.isBuffer(buffer) ? buffer.length : 0, { maxEntries, maxUnpackedBytes, refuse, names: false });
  return { entries, unpacked };
}

/**
 * The directory of a zip `size` bytes long, read from `tail` - its last bytes
 * only (an upload keeps the last megabyte as it streams past). Throws
 * `refuse(reason)`'s error unless it is a zip within the limits.
 */
export function zipEntriesFromTail(tail, size, { maxEntries = 10_000, maxUnpackedBytes = 1024 * 1024 * 1024, refuse = (reason) => new Error(reason) } = {}) {
  const length = Buffer.isBuffer(tail) ? tail.length : 0;
  if (!length || size < length) throw refuse('not a zip');
  return walkDirectory(tail, size - length, size, { maxEntries, maxUnpackedBytes, refuse, names: true });
}
