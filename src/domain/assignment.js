import { PublicTestError } from '../lib/errors.js';
import { cleanText } from './test-builder.js';
import { tidyLines } from './rich-text.js';
import { coordinate, distanceMeters } from './location-log.js';
import { DEFAULT_FILE_KINDS, DEFAULT_SPACE_MB, MAX_SPACE_MB, cleanKinds } from './file-types.js';

/**
 * Assignments
 * -----------
 * Work a teacher sets and students hand in as files. Like a quiz, an
 * assignment stands on its own - its own code, link and QR - and may be given
 * to one classroom (`classCode`): then everyone in the class may hand in,
 * and the "not handed in" list is everyone in it who has not. One outside a
 * classroom ("generic") takes whoever opens it with a college account, let in
 * by the teacher or at once (`autoApprove`), or added from a pasted list.
 *
 * Times: it opens at once or at `opensAt`; hand-ins after `dueAt` are late.
 * Late work (`lateMode`) is not taken ('none'), taken until `lateUntil`
 * ('until'), or always ('always' - it never closes). When hand-ins stop
 * (`closesAt`), whatever a student uploaded and did not hand in is handed in
 * for them, marked so.
 *
 * Class work (`classWork`): hand-ins only from the classroom - the device's
 * location at Hand in must be within the radius of the venue; a reading too
 * vague to tell (worse than ±200 m, common indoors) is taken and marked
 * uncertain, as attendance does. It may also ask for the student's mark in
 * the class's attendance (`classWork.attendance`).
 *
 * Groups (`mode: 'group'`): groups for this assignment only. A student
 * creates one - its group admin, who names and describes it - and others ask
 * to join; the admin accepts or declines, adds classmates directly, removes
 * members, closes entry (and opens it again), chooses whether students
 * looking for a group see who is in it, and freezes it once it is complete.
 * A frozen group is final: nobody joins, leaves, is added or removed. Where
 * the teacher approves groups ('students_approve') freezing sends it to them;
 * with no approval ('students') it is final at once; or only the teacher
 * makes groups ('teacher'). Groups still forming freeze themselves when
 * groups close. Only a final (approved) group uploads work. The teacher can
 * always make, change, unfreeze and remove groups. Each member uploads their
 * part and presses Done; the group admin hands in for everyone - even with
 * someone not done, which the teacher sees.
 */

export { ASSIGNMENT_CODE, isAssignmentCode, normalizeAssignmentCode } from './assignment-code.js';

export const LATE_MODES = ['none', 'until', 'always'];
export const GROUP_FORMED_BY = ['students_approve', 'students', 'teacher'];
export const GROUP_SIZE_MAX = 20;
export const MAX_ASSIGNMENT_MARKS = 1000;
export const INSTRUCTIONS_MAX = 20_000;
export const TITLE_MIN = 3;
export const TITLE_MAX = 160;
/** A venue's radius, as a test's venue takes it. */
export const RADIUS_MIN = 10;
export const RADIUS_MAX = 100_000;
/** A reading vaguer than this cannot place anyone in a room (as tests and attendance judge it). */
export const IMPRECISE_METERS = 200;
/** Attendance counted for class work: a session of the class taken from this long before the assignment opened. */
export const ATTENDANCE_LOOKBACK_MS = 6 * 60 * 60 * 1000;
/** Feedback to a student or group, and a note on one member. */
export const FEEDBACK_MAX = 4000;
/**
 * An upload that began before hand-ins closed may still finish (a big file
 * on a slow phone): its start counts, up to this long before it arrived.
 * What it brings is handed in by the pass after the close, which waits as long.
 */
export const UPLOAD_GRACE_MS = 5 * 60 * 1000;

const ms = (value) => (value ? new Date(value).getTime() : null);

/** A moment as the form sends it (an ISO time), or a plain refusal naming `label`. */
function readMoment(value, label) {
  const at = typeof value === 'string' || typeof value === 'number' ? new Date(value) : value instanceof Date ? value : null;
  if (!at || !Number.isFinite(at.getTime())) throw new PublicTestError(400, `Choose the ${label}.`);
  return at;
}

const wholeNumber = (value, label, min, max) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new PublicTestError(400, `${label} must be a whole number from ${min} to ${max}.`);
  return number;
};

/** Marks: none (not marked) or a positive number up to MAX_ASSIGNMENT_MARKS, to two places. */
export function readMarks(value, label = 'Marks') {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > MAX_ASSIGNMENT_MARKS) {
    throw new PublicTestError(400, `${label} must be more than 0 and at most ${MAX_ASSIGNMENT_MARKS}.`);
  }
  return Math.round(number * 100) / 100;
}

/** Marks given to one hand-in: 0 up to what the assignment is worth. */
export function readGivenMarks(value, outOf) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  const most = outOf ?? MAX_ASSIGNMENT_MARKS;
  if (!Number.isFinite(number) || number < 0 || number > most) throw new PublicTestError(400, `Give marks from 0 to ${most}.`);
  return Math.round(number * 100) / 100;
}

export function readInstructions(value) {
  const text = tidyLines(value || '');
  if (text.length > INSTRUCTIONS_MAX) throw new PublicTestError(400, `The instructions can be at most ${INSTRUCTIONS_MAX} characters. Add a longer brief as a file.`);
  return text;
}

export function readFeedback(value) {
  const text = tidyLines(value || '');
  if (text.length > FEEDBACK_MAX) throw new PublicTestError(400, `Feedback can be at most ${FEEDBACK_MAX} characters.`);
  return text;
}

/** The venue for class work, or null for none. */
export function readClassWork(raw) {
  if (!raw) return null;
  const latitude = coordinate(raw.latitude, 90);
  const longitude = coordinate(raw.longitude, 180);
  if (latitude === null || longitude === null) throw new PublicTestError(400, 'Set the classroom\'s location for class work: use your current location, or type its latitude and longitude.');
  return {
    latitude,
    longitude,
    radiusM: wholeNumber(raw.radiusM, 'The allowed radius (metres)', RADIUS_MIN, RADIUS_MAX),
    attendance: raw.attendance === true
  };
}

/** How groups work, for an assignment done in groups. */
export function readGroups(raw, dueAt) {
  const formedBy = GROUP_FORMED_BY.includes(raw?.formedBy) ? raw.formedBy : null;
  if (!formedBy) throw new PublicTestError(400, 'Choose who makes the groups.');
  const min = wholeNumber(raw.min, 'The smallest group', 1, GROUP_SIZE_MAX);
  const max = wholeNumber(raw.max, 'The largest group', 2, GROUP_SIZE_MAX);
  if (max < min) throw new PublicTestError(400, 'The largest group cannot be smaller than the smallest.');
  const closeAt = raw.closeAt ? readMoment(raw.closeAt, 'time groups close') : null;
  if (closeAt && dueAt && closeAt.getTime() > dueAt.getTime()) throw new PublicTestError(400, 'Groups must close by the due time.');
  return { formedBy, min, max, closeAt };
}

/** When hand-ins stop: the due time, the late deadline, or never (null). */
export function closesAtOf({ dueAt, lateMode, lateUntil }) {
  if (lateMode === 'always') return null;
  if (lateMode === 'until') return lateUntil ? new Date(lateUntil) : new Date(dueAt);
  return new Date(dueAt);
}

/**
 * A teacher's form, checked: everything an assignment stores but who owns
 * it, its code and its class. `existing`: the assignment being edited - a
 * due time already past may stay as it is; a new one must still be to come.
 */
/**
 * A hand-in's space in MB. Assignments made before it had one took a number
 * of files of a size each: they keep the room that gave them (at most the
 * largest space a teacher can now choose).
 */
export function spaceMBOf(assignment = {}) {
  if (Number.isInteger(assignment.spaceMB) && assignment.spaceMB > 0) return assignment.spaceMB;
  if (assignment.maxFiles && assignment.maxMB) return Math.min(MAX_SPACE_MB, Math.max(1, Math.round(assignment.maxFiles * assignment.maxMB)));
  return DEFAULT_SPACE_MB;
}

export function readAssignment(raw = {}, { existing = null, atMs = Date.now() } = {}) {
  const title = cleanText(raw.title, 'Title', TITLE_MIN, TITLE_MAX);
  const instructions = readInstructions(raw.instructions);
  const opensAt = raw.opensAt ? readMoment(raw.opensAt, 'opening time') : null;
  const dueAt = readMoment(raw.dueAt, 'due date and time');
  const dueChanged = !existing || ms(existing.dueAt) !== dueAt.getTime();
  if (dueChanged && dueAt.getTime() <= atMs) throw new PublicTestError(400, 'The due time has already passed. Choose a time still to come.');
  if (opensAt && opensAt.getTime() >= dueAt.getTime()) throw new PublicTestError(400, 'The assignment must open before it is due.');
  const lateMode = LATE_MODES.includes(raw.lateMode) ? raw.lateMode : 'none';
  const lateUntil = lateMode === 'until' ? readMoment(raw.lateUntil, 'last time late work is taken') : null;
  if (lateUntil && lateUntil.getTime() <= dueAt.getTime()) throw new PublicTestError(400, 'Late work must be taken until a time after the due time.');
  const accept = cleanKinds(raw.accept ?? DEFAULT_FILE_KINDS);
  if (!accept.length) throw new PublicTestError(400, 'Choose at least one kind of file students may hand in.');
  const mode = raw.mode === 'group' ? 'group' : 'individual';
  return {
    title,
    instructions,
    opensAt,
    dueAt,
    lateMode,
    lateUntil,
    closesAt: closesAtOf({ dueAt, lateMode, lateUntil }),
    accept,
    spaceMB: wholeNumber(raw.spaceMB ?? spaceMBOf(raw), 'The space for each hand-in (MB)', 1, MAX_SPACE_MB),
    marks: readMarks(raw.marks),
    classWork: readClassWork(raw.classWork),
    mode,
    groups: mode === 'group' ? readGroups(raw.groups || {}, dueAt) : null,
    autoApprove: raw.autoApprove === true
  };
}

/**
 * Where an assignment stands: 'scheduled' (not open yet), 'open' (before it
 * is due), 'late' (past due, late work still taken) or 'closed'.
 */
export function assignmentState(assignment, atMs = Date.now()) {
  if (assignment.opensAt && ms(assignment.opensAt) > atMs) return 'scheduled';
  if (atMs <= ms(assignment.dueAt)) return 'open';
  const closesAt = assignment.closesAt === undefined ? closesAtOf(assignment) : assignment.closesAt;
  return !closesAt || atMs <= ms(closesAt) ? 'late' : 'closed';
}

export const takesHandIns = (assignment, atMs = Date.now()) => ['open', 'late'].includes(assignmentState(assignment, atMs));
export const isLateAt = (assignment, atMs) => atMs > ms(assignment.dueAt);

/** Until when students may make, join and leave groups: their own time, else the due time. */
export const groupsCloseAtMs = (assignment) => ms(assignment.groups?.closeAt) ?? ms(assignment.dueAt);
export const groupsOpen = (assignment, atMs = Date.now()) => assignment.mode === 'group'
  && assignmentState(assignment, atMs) !== 'scheduled' && atMs <= groupsCloseAtMs(assignment);

/**
 * Whether a group may work and hand in: final - frozen by its admin where no
 * approval is needed, approved by the teacher, or made by them.
 */
export function groupReady(assignment, group) {
  return Boolean(group) && group.status === 'approved';
}

/** Frozen: final, or waiting for the teacher to approve it - nobody joins, leaves, is added or removed. */
export const groupFrozen = (group) => ['pending', 'approved'].includes(group?.status);

/** What freezing a group makes it: waiting for the teacher where they approve groups, else final. */
export const frozenStatus = (assignment) => (assignment.groups?.formedBy === 'students_approve' ? 'pending' : 'approved');

/** Students may change who is in a group still forming (or turned down), before groups close. */
export const groupEditable = (assignment, group, atMs = Date.now()) => groupsOpen(assignment, atMs)
  && ['forming', 'rejected'].includes(group?.status);

/**
 * Where a reading at Hand in puts the student, for class work: 'at_venue'
 * (within the radius), 'uncertain' (outside it, but too vague to rule the
 * venue out - indoor readings often are: taken, and marked so), or 'outside'
 * (clearly away: refused) - with the distance, when there is a position.
 */
export function judgeLocation(classWork, reading) {
  const latitude = coordinate(reading?.latitude, 90);
  const longitude = coordinate(reading?.longitude, 180);
  if (latitude === null || longitude === null) return { result: 'none', distanceM: null, accuracyM: null, latitude: null, longitude: null };
  const accuracyM = reading.accuracyMeters !== null && reading.accuracyMeters !== undefined && reading.accuracyMeters !== ''
    && Number.isFinite(Number(reading.accuracyMeters)) && Number(reading.accuracyMeters) >= 0 ? Math.round(Number(reading.accuracyMeters)) : null;
  const distanceM = Math.round(distanceMeters(classWork.latitude, classWork.longitude, latitude, longitude));
  let result;
  if (distanceM <= classWork.radiusM) result = 'at_venue';
  else if (accuracyM === null || distanceM - accuracyM <= classWork.radiusM) result = 'uncertain';
  else result = 'outside';
  return { result, distanceM, accuracyM, latitude, longitude, imprecise: accuracyM === null || accuracyM > IMPRECISE_METERS };
}

/** "1.2 km" / "340 m". */
export const distanceWords = (metres) => (metres >= 1000 ? `${Math.round(metres / 100) / 10} km` : `${Math.round(metres)} m`);
