import crypto from 'node:crypto';
import { once } from 'node:events';
import { PublicTestError } from './errors.js';

/*
 * Files students send, taken as they arrive.
 *
 * A request's body goes straight into GridFS, a chunk at a time: a server
 * never holds a whole file, so two hundred students handing in 25 MB at the
 * deadline cost a few kilobytes each, not five gigabytes. On the way past,
 * the bytes are counted (cut off at the limit, not after), hashed, and their
 * first 8 KB and last megabyte kept - all the type check needs
 * (domain/file-types.js). Anything that stops the upload half way - the
 * student's connection, the database, the size limit - removes what was
 * stored of it.
 */

const HEAD_BYTES = 8 * 1024;
const TAIL_BYTES = 1024 * 1024;

const tooLarge = (maxBytes) => new PublicTestError(413, `A file can be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`);
const isDatabaseError = (error) => /^Mongo/.test(String(error?.name || ''));

/**
 * Streams `source` (a request, or any readable stream of Buffers) into
 * `bucket` as `filename`. Resolves with its stored id, size, SHA-256, and
 * first and last bytes; refuses an empty or over-large file, and removes
 * whatever was stored when anything goes wrong.
 */
export async function receiveIntoBucket(source, bucket, { filename, metadata = {}, maxBytes }) {
  const declared = Number(source.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge(maxBytes);
  const upload = bucket.openUploadStream(filename, { metadata });
  const hash = crypto.createHash('sha256');
  const head = [];
  const tail = [];
  let headBytes = 0;
  let tailBytes = 0;
  let bytes = 0;
  try {
    for await (const piece of source) {
      const chunk = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
      bytes += chunk.length;
      if (bytes > maxBytes) throw tooLarge(maxBytes);
      hash.update(chunk);
      if (headBytes < HEAD_BYTES) {
        const part = chunk.subarray(0, HEAD_BYTES - headBytes);
        head.push(part);
        headBytes += part.length;
      }
      tail.push(chunk);
      tailBytes += chunk.length;
      while (tail.length > 1 && tailBytes - tail[0].length >= TAIL_BYTES) tailBytes -= tail.shift().length;
      if (!upload.write(chunk)) await once(upload, 'drain');
    }
    if (!bytes) throw new PublicTestError(400, 'The file was empty.');
    upload.end();
    await once(upload, 'finish');
  } catch (error) {
    await Promise.resolve(upload.abort()).catch(() => {});
    if (error instanceof PublicTestError) throw error;
    if (isDatabaseError(error)) {
      console.error('Upload:', error?.message);
      throw new PublicTestError(503, 'The file could not be saved just now. It will be sent again in a moment.');
    }
    throw new PublicTestError(400, 'The upload stopped before the whole file arrived. Try again.');
  }
  const kept = Buffer.concat(tail);
  return {
    id: upload.id,
    bytes,
    sha256: hash.digest('hex'),
    head: Buffer.concat(head),
    tail: kept.length > TAIL_BYTES ? kept.subarray(kept.length - TAIL_BYTES) : kept
  };
}

/** Removes a stored file; one already gone is what was wanted. */
export async function removeFromBucket(bucket, id) {
  try {
    await bucket.delete(id);
  } catch (error) {
    if (!/FileNotFound|not found/i.test(String(error?.message || ''))) throw error;
  }
}

/**
 * At most `limit` uploads at once in this process: past that, a student's
 * browser is told to wait a moment and send again (it does, by itself), so a
 * crowd at a deadline never starves a quiz running beside it of database
 * connections. `take()` gives back a release function, or null when full.
 */
export function createSlots(limit) {
  let inUse = 0;
  return {
    take() {
      if (inUse >= limit) return null;
      inUse += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inUse -= 1;
      };
    },
    get inUse() { return inUse; },
    limit
  };
}
