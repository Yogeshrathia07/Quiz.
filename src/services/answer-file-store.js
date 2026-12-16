import { answerFiles, bucketFiles } from '../db/index.js';
import { removeFromBucket } from '../lib/upload-stream.js';

/**
 * Files added to file-upload questions, removed with the papers they were
 * in: a paper restarted (its old attempt), a test reset (every paper) or
 * deleted. Found by what each was stored with (attempt-service.js
 * addAnswerFile), so nothing has to read the papers first.
 */
export async function removeAnswerFiles({ testCode, attemptId = null, before = null }) {
  if (!testCode) return 0;
  // `before`: a restarted paper keeps its id, so only files from before the restart are its old ones.
  const filter = { 'metadata.testCode': testCode, ...(attemptId ? { 'metadata.attemptId': attemptId } : {}), ...(before ? { uploadDate: { $lt: before } } : {}) };
  const stored = await bucketFiles('answerFiles').find(filter).project({ _id: 1 }).toArray();
  for (const file of stored) await removeFromBucket(answerFiles(), file._id);
  return stored.length;
}
