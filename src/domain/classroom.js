/**
 * Classrooms
 * ----------
 * A teacher's class in one place: its students, the material shared with
 * them, and the quizzes and attendance sessions given to the class.
 *
 * Students join with the class's join code - typed, scanned from its QR or
 * opened from its link - or the teacher adds them from a pasted list of
 * emails or SAP IDs. A join waits for the teacher unless the class lets
 * students in by themselves (`autoApprove`: off for a new class, turned on in
 * Edit classroom). A student sees the class, its material and their own
 * quizzes and attendance in it - never who else is in it.
 *
 * A class may be given an expiry (`expiresAt`). When it comes, the class is
 * archived by itself (services/scheduler.js) and its teacher is asked whether
 * to delete it: nothing is ever deleted without them.
 *
 * A quiz or attendance session given to a class (`classCode` on it) still
 * works as it always did. What the class adds: its members are let into its
 * quizzes on arrival (services/registration-service.js), and its attendance
 * sessions take the class's members as the register, so the absent list is
 * everyone in the class who did not mark (services/attendance-service.js).
 */

/** Join codes are read out in class and typed on phones: no 0/O, 1/I/L. */
export const JOIN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const JOIN_CODE_LENGTH = 6;
const JOIN_CODE = new RegExp(`^[${JOIN_ALPHABET}]{${JOIN_CODE_LENGTH}}$`);

/** A join code as typed - any case, spaces or dashes - in its stored form. */
export const normalizeJoinCode = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const isJoinCode = (value) => JOIN_CODE.test(String(value || ''));

/** A class's own address (`/?classroom=CLS-...`): never the join code, which the teacher can change. */
export const CLASS_CODE = /^CLS-[A-Z0-9]{6}$/;
export const isClassCode = (value) => CLASS_CODE.test(String(value || ''));

/**
 * Where a student stands in a class: `active` (in it), `pending` (asked to
 * join, waiting for the teacher) or `removed` (taken out by the teacher, or
 * left). A removed student keeps their history; they see nothing more.
 */
export const MEMBER_STATUSES = ['active', 'pending', 'removed'];

/** At most this many people from one pasted list. */
export const MEMBER_LIST_MAX = 500;
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const SAP_ID = /^\d{9}$/;

/**
 * A list the teacher pasted - from a spreadsheet column, an email, anything
 * with one person a line or separated by commas - read as college emails and
 * SAP IDs. Anything else is handed back as unreadable, never guessed at.
 */
export function parseMemberList(text) {
  const emails = new Set();
  const sapIds = new Set();
  const unreadable = new Set();
  for (const raw of String(text || '').split(/[\s,;]+/)) {
    const token = raw.trim().replace(/^[<("']+|[>)"'.]+$/g, '').toLowerCase();
    if (!token) continue;
    if (EMAIL.test(token)) emails.add(token);
    else if (SAP_ID.test(token)) sapIds.add(token);
    else unreadable.add(raw.trim());
    if (emails.size + sapIds.size > MEMBER_LIST_MAX) break;
  }
  return { emails: [...emails], sapIds: [...sapIds], unreadable: [...unreadable].slice(0, 50) };
}

/* ------------------------------------------------------------- material */

/** What can be shared: a note written here, a file, or a link to something elsewhere. */
export const MATERIAL_KINDS = ['note', 'file', 'link'];
/** One file: a whole term's slides fit; a video does not belong here. */
export const MAX_MATERIAL_BYTES = 25 * 1024 * 1024;
/** Items in one class: far more than a term needs, small enough to list at once. */
export const MAX_MATERIALS = 400;

const startsWith = (data, bytes) => data.length >= bytes.length && bytes.every((byte, index) => data[index] === byte);
const ZIP = [0x50, 0x4B, 0x03, 0x04];
const OLE = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const isZip = (data) => startsWith(data, ZIP);
const isOle = (data) => startsWith(data, OLE);
/** Plain text: no NUL byte in its first 8 KB - which every binary file has. */
const isText = (data) => !data.subarray(0, 8192).includes(0);

/**
 * The kinds of file a class shares, by their type: what to call them, their
 * usual ending, whether a browser can show them itself (`inline`), and what
 * their first bytes must be. HTML and SVG are not here: opened from this
 * site, they could run script as it.
 */
export const MATERIAL_TYPES = {
  'application/pdf': { label: 'PDF', ext: 'pdf', inline: true, looksRight: (data) => startsWith(data, [0x25, 0x50, 0x44, 0x46, 0x2D]) },
  'image/jpeg': { label: 'Picture', ext: 'jpg', inline: true, looksRight: (data) => startsWith(data, [0xFF, 0xD8, 0xFF]) },
  'image/png': { label: 'Picture', ext: 'png', inline: true, looksRight: (data) => startsWith(data, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) },
  'image/webp': { label: 'Picture', ext: 'webp', inline: true, looksRight: (data) => data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP' },
  'text/plain': { label: 'Text', ext: 'txt', inline: true, looksRight: isText },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { label: 'Word', ext: 'docx', inline: false, looksRight: isZip },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { label: 'PowerPoint', ext: 'pptx', inline: false, looksRight: isZip },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { label: 'Excel', ext: 'xlsx', inline: false, looksRight: isZip },
  'application/msword': { label: 'Word', ext: 'doc', inline: false, looksRight: isOle },
  'application/vnd.ms-powerpoint': { label: 'PowerPoint', ext: 'ppt', inline: false, looksRight: isOle },
  'application/vnd.ms-excel': { label: 'Excel', ext: 'xls', inline: false, looksRight: isOle },
  'application/zip': { label: 'ZIP', ext: 'zip', inline: false, looksRight: isZip }
};

/** A file's type from its name, for a browser that did not say (client and server agree on this list). */
export const TYPE_BY_EXTENSION = Object.fromEntries([
  ...Object.entries(MATERIAL_TYPES).map(([type, info]) => [info.ext, type]),
  ['jpeg', 'image/jpeg'], ['md', 'text/plain'], ['csv', 'text/plain'], ['c', 'text/plain'], ['cpp', 'text/plain'], ['py', 'text/plain'],
  ['java', 'text/plain'], ['js', 'text/plain'], ['sql', 'text/plain']
]);

/**
 * A file's name as kept and offered back: no folders, no control or
 * reserved characters, at most 120 characters with its ending kept.
 */
export function cleanFileName(value, fallback = 'file') {
  const base = String(value || '').split(/[\\/]/).pop()
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  if (!base) return fallback;
  if (base.length <= 120) return base;
  const dot = base.lastIndexOf('.');
  const ending = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : '';
  return `${base.slice(0, 120 - ending.length).trim()}${ending}`;
}

/** The type a file really is, or null: what it says it is, else its ending - and its first bytes must agree. */
export function materialTypeOf(declared, fileName, data) {
  const said = String(declared || '').split(';')[0].trim().toLowerCase();
  const ending = String(fileName || '').toLowerCase().split('.').pop();
  const type = MATERIAL_TYPES[said] ? said : TYPE_BY_EXTENSION[ending] || null;
  if (!type || !Buffer.isBuffer(data) || !data.length) return null;
  return MATERIAL_TYPES[type].looksRight(data) ? type : null;
}

/** A web address to share: http or https only, never script or a file on the student's own device. */
export function cleanLink(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 2000) return null;
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) return null;
  return url.href;
}

/* ------------------------------------------------------------- settings */

/**
 * Each tab's own settings (the gear in its corner): Students - joinOpen and
 * autoApprove; Quizzes - quizAutoApprove, whether the class's students are
 * let into its quizzes on arrival; Attendance - shortPercent, the share under
 * which a student is short; Materials - materialsOpen, whether students see
 * them at all (off during a closed-book quiz, say). Absent, each is on - as
 * classes made before these switches had them. A new class is saved with
 * autoApprove off: its teacher lets students in until they turn it on in
 * Edit classroom.
 */
export const SHORT_PERCENT_DEFAULT = 75;
export const SHORT_PERCENT_MIN = 50;
export const SHORT_PERCENT_MAX = 100;

/** A short-attendance line as given: a whole percentage from 50 to 100, or null. */
export function readShortPercent(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= SHORT_PERCENT_MIN && number <= SHORT_PERCENT_MAX ? number : null;
}

/** A class's settings, every one filled in. */
export const settingsOf = (classroom) => ({
  joinOpen: classroom?.joinOpen !== false,
  autoApprove: classroom?.autoApprove !== false,
  quizAutoApprove: classroom?.quizAutoApprove !== false,
  materialsOpen: classroom?.materialsOpen !== false,
  shortPercent: readShortPercent(classroom?.shortPercent) ?? SHORT_PERCENT_DEFAULT
});

/* --------------------------------------------------------------- expiry */

/** An expiry at most this far ahead: a long course, not "never" written as a date. */
export const EXPIRY_MAX_YEARS = 10;

/**
 * An expiry as given: a moment from now up to EXPIRY_MAX_YEARS ahead (a Date),
 * none at all (null, for an empty value), or undefined for anything else - a
 * moment already past, too far off, or not a time. The form works the moment
 * out (the end of the chosen day, on the teacher's own clock) and sends it.
 */
export function readExpiry(value, atMs = Date.now()) {
  if (value === null || value === '') return null;
  const ms = typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : NaN;
  if (!Number.isFinite(ms) || ms <= atMs) return undefined;
  const latest = new Date(atMs);
  latest.setFullYear(latest.getFullYear() + EXPIRY_MAX_YEARS);
  return ms <= latest.getTime() + 86_400_000 ? new Date(ms) : undefined;
}

/**
 * Whether the class was archived by its expiry rather than by its teacher
 * before it: the scheduler stamps both at the same moment. Kept, such a class
 * comes out of the archive again; one the teacher had archived stays there.
 */
export const archivedByExpiry = (classroom) => Boolean(classroom?.expiredAt && classroom?.archivedAt)
  && new Date(classroom.archivedAt).getTime() >= new Date(classroom.expiredAt).getTime();

/* ------------------------------------------------------- attendance share */

/** A session still taking marks: a round not closed yet. */
export const sessionIsOpen = (session) => (session.rounds || []).some((round) => !round.closedAt);

/** Whether this person marked the session (a mark still pending counts - it becomes present when the round closes; one the teacher removed does not). */
export function markedIn(session, email) {
  const who = String(email || '').toLowerCase();
  return (session.marks || []).some((mark) => !mark.isGuest && String(mark.email || '').toLowerCase() === who
    && (mark.status === 'present' || mark.status === 'pending'));
}

/**
 * One student's attendance in a class's sessions: how many count, how many
 * they marked, and the share as a whole percentage (null with none yet). A
 * session still open counts only once they have marked it - until it closes
 * they may still be on their way.
 */
export function attendanceShare(sessions, email) {
  let total = 0;
  let present = 0;
  for (const session of sessions || []) {
    const marked = markedIn(session, email);
    if (!marked && sessionIsOpen(session)) continue;
    total += 1;
    if (marked) present += 1;
  }
  return { total, present, percent: total ? Math.round((present / total) * 100) : null };
}
