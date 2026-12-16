import { PublicTestError } from '../lib/errors.js';
import { MAX_FILE_MB, cleanKinds } from './file-types.js';

/**
 * File-upload questions
 * ---------------------
 * A question answered with files - a photo of working done on paper, a PDF -
 * marked by hand, like a short answer. It is stored as one (`manualGrading`)
 * with its rules in `upload`, so everything that marks, counts, mixes and
 * exports written answers takes it as one; only the paper (an upload in
 * place of a text box) and the marking view (the files) tell it apart.
 *
 * `camera: 'only'` takes a photo inside the test page and nothing else: the
 * student never leaves the paper to pick a file, so no away check is paused
 * for them. 'allowed' also lets them choose a file from the device - the away
 * check pauses while the picker is open, for at most PICKER_ALLOWANCE_MS.
 */

export const ANSWER_FILES_MAX = 5;
export const DEFAULT_ANSWER_KINDS = ['pictures', 'pdf'];
export const CAMERA_MODES = ['allowed', 'only'];
/** How long the device's file picker may keep a student off the paper before it counts as leaving. */
export const PICKER_ALLOWANCE_MS = 60_000;

const whole = (value, fallback, min, max, label) => {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new PublicTestError(400, `${label} must be a whole number from ${min} to ${max}.`);
  return number;
};

/** A file-upload question's rules, checked: what it takes, how many, how big, and whether only the camera. */
export function readUploadRules(raw = {}, label = 'This question') {
  const camera = CAMERA_MODES.includes(raw.camera) ? raw.camera : 'allowed';
  // Photos taken in the page are pictures: a camera-only question takes nothing else.
  const accept = camera === 'only' ? ['pictures'] : cleanKinds(raw.accept ?? DEFAULT_ANSWER_KINDS);
  if (!accept.length) throw new PublicTestError(400, `${label}: choose at least one kind of file.`);
  return {
    accept,
    maxFiles: whole(raw.maxFiles, 1, 1, ANSWER_FILES_MAX, `${label}'s number of files`),
    maxMB: whole(raw.maxMB, 5, 1, MAX_FILE_MB, `${label}'s file size (MB)`),
    camera
  };
}

export const isFileQuestion = (question) => Boolean(question?.upload);

/** A file in an answer, as the paper and the marking view show it. */
export const answerFileView = (file) => ({
  id: file.id,
  name: file.name,
  type: file.type,
  bytes: file.bytes,
  uploadId: file.uploadId,
  late: file.late ? { madeAt: new Date(file.late.madeAt).toISOString(), arrivedAt: new Date(file.late.arrivedAt).toISOString() } : null,
  uploadedAt: file.uploadedAt ? new Date(file.uploadedAt).toISOString() : null
});

/** "photo.jpg, page2.jpg" - an answer's files as one line (an export's cell). */
export const answerFilesLine = (answer) => (answer?.files || []).map((file) => file.name).join(', ');
