import { isRetryable, isSignedOut } from './api.js';
import { serverNow } from './server-clock.js';
import { newUploadId, sendFile } from './send-file.js';

/*
 * Files for a test's file-upload questions, on their way to the server.
 *
 * A file is kept on this device (IndexedDB) the moment it is picked or
 * photographed, then sent - and sent again, under the same upload id, after
 * a dropped connection, a reload, or the phone going offline; the server
 * takes it once however many times it arrives. Each carries when it was
 * picked (`madeAt`, on the server's clock), so one held back by the
 * connection past the time can still be taken, marked late (attempt-service
 * addAnswerFile). Submit waits for these as it waits for unsent answers.
 *
 * Listeners hear every change, and every file the server took (with its reply).
 */

const DB_NAME = 'campus-quiz-answer-files';
const STORE = 'pending';
const RETRY_EVERY_MS = 15_000;
/** What only holds a file back, as it holds an answer: the connection, a lock, a pause, the venue, being signed out. */
const HELD_BACK = new Set(['LOCKED', 'PAUSED', 'VENUE_CLOSED']);
const heldBack = (error) => isRetryable(error) || isSignedOut(error) || error?.status === 423 || HELD_BACK.has(error?.code);

const uploads = new Map();
const listeners = new Set();
let database = null;

const notify = (event) => { for (const listener of listeners) listener(event); };
const urlOf = (record) => `/api/test-attempts/${encodeURIComponent(record.attemptId)}/questions/${encodeURIComponent(record.questionId)}/files/${encodeURIComponent(record.uploadId)}`;

function openStore() {
  if (database) return database;
  database = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'uploadId' }).createIndex('attemptId', 'attemptId');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
  return database;
}

async function stored(mode, work) {
  const db = await openStore();
  if (!db) return null;
  return new Promise((resolve) => {
    const transaction = db.transaction(STORE, mode);
    const result = work(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(result?.result ?? null);
    transaction.onerror = () => resolve(null);
    transaction.onabort = () => resolve(null);
  });
}

const keep = (record) => stored('readwrite', (store) => store.put(record));
const forget = (uploadId) => stored('readwrite', (store) => store.delete(uploadId));

/** Hears every change: `{ type: 'change' }`, or `{ type: 'sent', attemptId, questionId, reply }`. */
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The files still on their way for one question (or a whole attempt). */
export const pendingFor = (attemptId, questionId = null) => [...uploads.values()]
  .filter((entry) => entry.attemptId === attemptId && (questionId === null || entry.questionId === questionId));

/** How many files of an attempt are still to send (failed ones, refused for good, are not waited for). */
export const pendingCount = (attemptId) => pendingFor(attemptId).filter((entry) => entry.state !== 'failed').length;

const update = (uploadId, change) => {
  const entry = uploads.get(uploadId);
  if (!entry) return;
  uploads.set(uploadId, { ...entry, ...change });
  notify({ type: 'change' });
};

async function send(uploadId) {
  const entry = uploads.get(uploadId);
  if (!entry || entry.sending) return;
  update(uploadId, { sending: true, state: 'sending', error: '', progress: 0 });
  const file = new File([entry.blob], entry.name, { type: entry.type });
  try {
    const reply = await sendFile(urlOf(entry), file, {
      tries: 4,
      headers: { 'x-made-at': String(entry.madeAt) },
      onProgress: (progress) => update(uploadId, { progress }),
      onRetry: (_error, seconds) => update(uploadId, { state: 'waiting', error: `Sending again in ${seconds} s…` })
    });
    uploads.delete(uploadId);
    void forget(uploadId);
    notify({ type: 'sent', attemptId: entry.attemptId, questionId: entry.questionId, reply });
    notify({ type: 'change' });
  } catch (error) {
    if (heldBack(error)) {
      // Still kept on this device: sent again when the connection is back, or in a little while.
      update(uploadId, { sending: false, state: 'waiting', error: isRetryable(error) ? 'Kept on this device - it sends when you are back online.' : `Kept on this device - ${error.message}` });
      window.setTimeout(() => { if (uploads.get(uploadId)?.state === 'waiting') void send(uploadId); }, RETRY_EVERY_MS);
    } else {
      // Refused for good (wrong kind, too big, the question closed): nothing more to send.
      void forget(uploadId);
      update(uploadId, { sending: false, state: 'failed', error: error.message });
    }
  }
}

/** A file for a question: kept on this device at once, then sent. */
export async function addFile(attemptId, questionId, file) {
  const record = {
    uploadId: newUploadId(), attemptId, questionId, name: file.name || 'photo.jpg', type: file.type || 'application/octet-stream',
    madeAt: Math.round(serverNow()), blob: file, size: file.size
  };
  uploads.set(record.uploadId, { ...record, progress: 0, state: 'sending', error: '', sending: false });
  notify({ type: 'change' });
  await keep(record);
  void send(record.uploadId);
  return record.uploadId;
}

/** Files of this attempt kept on the device from before (a reload, a dead battery): back in the queue. */
export async function resumeFiles(attemptId) {
  const records = await stored('readonly', (store) => store.index('attemptId').getAll(attemptId));
  for (const record of records || []) {
    if (uploads.has(record.uploadId)) continue;
    uploads.set(record.uploadId, { ...record, progress: 0, state: 'sending', error: '', sending: false });
    void send(record.uploadId);
  }
  notify({ type: 'change' });
}

export const retryFile = (uploadId) => send(uploadId);

/** A failed file taken off the list (it was never stored by the server). */
export function dropFile(uploadId) {
  uploads.delete(uploadId);
  void forget(uploadId);
  notify({ type: 'change' });
}

/** Every file of a finished attempt off this device. */
export async function clearFiles(attemptId) {
  for (const entry of pendingFor(attemptId)) uploads.delete(entry.uploadId);
  const records = await stored('readonly', (store) => store.index('attemptId').getAll(attemptId));
  for (const record of records || []) await forget(record.uploadId);
  notify({ type: 'change' });
}

if (typeof window !== 'undefined') {
  // Back online: everything waiting goes now.
  window.addEventListener('online', () => {
    for (const [uploadId, entry] of uploads) if (entry.state === 'waiting' && !entry.sending) void send(uploadId);
  });
}
