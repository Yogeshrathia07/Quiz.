import { answerFiles, assignmentFiles, assignments, bucketFiles, registrations, submissionFiles } from '../db/index.js';
import { removeFromBucket } from '../lib/upload-stream.js';
import { submissionFileAttached } from './assignment-service.js';

/*
 * Files stored but never attached to anything: an upload is stored first and
 * attached in a second write, and a server stopped between the two leaves the
 * file behind. Each is marked `attached: false` until the second write lands;
 * an hour on, one still so is looked up - kept (and marked) if it is in use
 * after all, removed if not. A few hundred at a time, every few minutes.
 */

const AGE_MS = 60 * 60 * 1000;
const EVERY_MS = 10 * 60 * 1000;
const BATCH = 200;

const SOURCES = [
  { bucketName: 'submissionFiles', bucket: submissionFiles, inUse: submissionFileAttached },
  {
    bucketName: 'answerFiles',
    bucket: answerFiles,
    inUse: async (file) => Boolean(await registrations().findOne(
      { testCode: file.metadata?.testCode, 'attempt.answers.files.id': String(file._id) }, { projection: { _id: 1 } }
    ))
  },
  {
    bucketName: 'assignmentFiles',
    bucket: assignmentFiles,
    inUse: async (file) => Boolean(await assignments().findOne({ 'attachments.id': String(file._id) }, { projection: { _id: 1 } }))
  }
];

/** One pass: returns how many files it removed. */
export async function sweepUnattachedFiles(atMs = Date.now()) {
  let removed = 0;
  for (const source of SOURCES) {
    const stale = await bucketFiles(source.bucketName)
      .find({ 'metadata.attached': false, uploadDate: { $lt: new Date(atMs - AGE_MS) } })
      .limit(BATCH).toArray();
    for (const file of stale) {
      if (await source.inUse(file)) {
        await bucketFiles(source.bucketName).updateOne({ _id: file._id }, { $set: { 'metadata.attached': true } });
      } else {
        await removeFromBucket(source.bucket(), file._id);
        removed += 1;
      }
    }
  }
  return removed;
}

let lastSweptAt = 0;
/** The pass, at most every EVERY_MS - for the scheduler's tick, which runs every few seconds. */
export async function sweepWhenDue(atMs = Date.now()) {
  if (atMs - lastSweptAt < EVERY_MS) return 0;
  lastSweptAt = atMs;
  return sweepUnattachedFiles(atMs);
}
