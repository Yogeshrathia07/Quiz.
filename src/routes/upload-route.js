import { config } from '../config.js';
import { PublicTestError } from '../lib/errors.js';
import { createLimiter, waitWords } from '../lib/security.js';
import { createSlots } from '../lib/upload-stream.js';

/*
 * Every route that takes a file - a hand-in, a test answer, a teacher's file
 * on an assignment - runs through here. A file arrives as the request's body
 * and is streamed into storage, never held whole; uploads share a fixed
 * number of slots per process (config.performance.uploadSlots). A browser
 * that finds them full is told to send again in a moment, and does - so a
 * crowd at a deadline never takes every database connection from a quiz.
 */

const slots = createSlots(config.performance.uploadSlots);
/** Uploads waiting for a slot, received, and refused for their kind - for the health check. */
export const uploadStats = { busy: 0, received: 0, refused: 0 };
export const uploadsInFlight = () => slots.inUse;

// One account's uploads: far more than any hand-in or paper needs, few enough to stop a script.
const perAccount = createLimiter({ windowMs: 10 * 60_000, max: 120 });

/**
 * A route that takes a file. `handler(req)` resolves with the reply; one
 * marked `duplicate` (the same upload sent again) is a 200, a new file 201.
 * One line goes to the log for each: what, how big, how long, how it ended -
 * never who.
 */
export const uploadRoute = (kind, handler) => async (req, res, next) => {
  const key = String(req.portalUser?.email || req.ip || '');
  const wait = perAccount.waitFor(key);
  if (wait) {
    res.set('Retry-After', String(wait));
    res.status(429).json({ error: `Too many files sent in a short time. Try again in ${waitWords(wait)}.` });
    return;
  }
  const release = slots.take();
  if (!release) {
    uploadStats.busy += 1;
    res.set('Retry-After', '3');
    res.status(503).json({ error: 'Many files are arriving at once. Yours is sent again in a moment.', code: 'BUSY' });
    return;
  }
  perAccount.hit(key);
  const began = Date.now();
  let outcome = 'ok';
  try {
    const reply = await handler(req, res);
    uploadStats.received += 1;
    res.status(reply?.duplicate ? 200 : 201).json(reply);
  } catch (error) {
    outcome = error instanceof PublicTestError ? String(error.status) : 'error';
    if (error instanceof PublicTestError && error.status === 415) uploadStats.refused += 1;
    next(error);
  } finally {
    release();
    console.log(JSON.stringify({ event: 'upload', kind, bytes: Number(req.headers['content-length']) || null, ms: Date.now() - began, outcome }));
  }
};
