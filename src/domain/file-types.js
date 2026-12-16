import { zipEntriesFromTail } from '../lib/zip-guard.js';

/**
 * Files students hand in
 * ----------------------
 * A teacher chooses which kinds an assignment (or a file-upload question)
 * takes, from this list and nothing else: every kind here has a check on its
 * real bytes, so a file is what it says it is, whatever its name. Web pages,
 * SVG pictures and programs are never on it - opened from this site, or on
 * the teacher's computer, they could run code.
 *
 * Shared with the browser (the picker's `accept`, the labels): nothing in
 * this file may need Node to load. The checks themselves run on the server.
 */

/** The kinds a teacher ticks, in the order they are offered. */
export const FILE_KINDS = [
  { id: 'pdf', label: 'PDF' },
  { id: 'word', label: 'Word' },
  { id: 'powerpoint', label: 'PowerPoint' },
  { id: 'excel', label: 'Excel' },
  { id: 'pictures', label: 'Pictures' },
  { id: 'text', label: 'Text & code' },
  { id: 'zip', label: 'ZIP' }
];
export const FILE_KIND_IDS = FILE_KINDS.map((kind) => kind.id);
/** What a new assignment takes until the teacher chooses otherwise. */
export const DEFAULT_FILE_KINDS = ['pdf', 'pictures'];

/** One file at most this large (a phone's scan of ten pages is far less). */
export const MAX_FILE_MB = 25;
/**
 * A hand-in's space (MB): any number of files go in, until it is full - one
 * file may use it all. The teacher chooses it, up to this (a request can carry
 * at most 100 MB through the tunnel in front of the server).
 */
export const MAX_SPACE_MB = 100;
/** A new assignment's space until the teacher chooses otherwise. */
export const DEFAULT_SPACE_MB = 25;
/** Files in one hand-in at most: a number nobody reaches, only a guard against thousands of tiny ones. */
export const MAX_HANDIN_FILES = 100;

const startsWith = (data, bytes, offset = 0) => data.length >= offset + bytes.length && bytes.every((byte, index) => data[offset + index] === byte);
const ascii = (data, from, to) => (data.length >= to ? String.fromCharCode(...data.subarray(from, to)) : '');
const ZIP = [0x50, 0x4B, 0x03, 0x04];
const OLE = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const isZipStart = ({ head }) => startsWith(head, ZIP);
const isOle = ({ head }) => startsWith(head, OLE);
/** HEIC/HEIF - what an iPhone saves photos as: an ISO box `ftyp` with one of these brands. */
const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'];

/** A zip whose directory (read from the end of the file) is sane, and whose names pass `test`. */
const zipWith = (test) => ({ head, tail, size }) => {
  if (!startsWith(head, ZIP) || !tail) return false;
  try {
    return test(zipEntriesFromTail(tail, size).names);
  } catch {
    return false;
  }
};
/** Word, PowerPoint and Excel files are zips of XML parts: their own folder must be in it. */
const officeZip = (folder) => zipWith((names) => names.includes('[Content_Types].xml') && names.some((name) => name.startsWith(folder)));

/**
 * Each type: its kind, what to call it, the ending it is saved with, whether
 * a browser shows it itself (`inline`), and the check its bytes must pass.
 * `head` is the first 8 KB, `tail` the last megabyte, `size` the whole.
 */
export const FILE_TYPES = {
  'application/pdf': { kind: 'pdf', label: 'PDF', ext: 'pdf', inline: true, check: ({ head }) => startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2D]) },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { kind: 'word', label: 'Word', ext: 'docx', inline: false, check: officeZip('word/') },
  'application/msword': { kind: 'word', label: 'Word', ext: 'doc', inline: false, check: isOle },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { kind: 'powerpoint', label: 'PowerPoint', ext: 'pptx', inline: false, check: officeZip('ppt/') },
  'application/vnd.ms-powerpoint': { kind: 'powerpoint', label: 'PowerPoint', ext: 'ppt', inline: false, check: isOle },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { kind: 'excel', label: 'Excel', ext: 'xlsx', inline: false, check: officeZip('xl/') },
  'application/vnd.ms-excel': { kind: 'excel', label: 'Excel', ext: 'xls', inline: false, check: isOle },
  'image/jpeg': { kind: 'pictures', label: 'Picture', ext: 'jpg', inline: true, check: ({ head }) => startsWith(head, [0xFF, 0xD8, 0xFF]) },
  'image/png': { kind: 'pictures', label: 'Picture', ext: 'png', inline: true, check: ({ head }) => startsWith(head, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) },
  'image/webp': { kind: 'pictures', label: 'Picture', ext: 'webp', inline: true, check: ({ head }) => ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP' },
  'image/heic': { kind: 'pictures', label: 'Picture', ext: 'heic', inline: false, check: ({ head }) => ascii(head, 4, 8) === 'ftyp' && HEIF_BRANDS.includes(ascii(head, 8, 12)) },
  // Plain text: no NUL byte in its first 8 KB - which every binary file has.
  'text/plain': { kind: 'text', label: 'Text', ext: 'txt', inline: true, check: ({ head }) => head.length > 0 && !head.includes(0) },
  'application/zip': { kind: 'zip', label: 'ZIP', ext: 'zip', inline: false, check: zipWith(() => true) }
};

/** A file's type from its ending, for a browser that did not say (or said something vague). */
export const TYPE_BY_ENDING = {
  ...Object.fromEntries(Object.entries(FILE_TYPES).map(([type, info]) => [info.ext, type])),
  jpeg: 'image/jpeg',
  heif: 'image/heic',
  ...Object.fromEntries(['md', 'csv', 'c', 'cpp', 'h', 'py', 'java', 'js', 'sql', 'json', 'ipynb'].map((ending) => [ending, 'text/plain']))
};

export const endingOf = (name) => {
  const base = String(name || '').toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1) : '';
};

/** The kinds as given: known ones only, each once, in the list's own order. */
export const cleanKinds = (value) => FILE_KIND_IDS.filter((id) => (Array.isArray(value) ? value : []).includes(id));

/** The endings a set of kinds takes, for a file picker's `accept` (".pdf,.jpg,..."). */
export function acceptAttribute(kinds) {
  const wanted = new Set(cleanKinds(kinds));
  return Object.entries(TYPE_BY_ENDING)
    .filter(([, type]) => wanted.has(FILE_TYPES[type].kind))
    .map(([ending]) => `.${ending}`)
    .join(',');
}

/** "PDF, Word and pictures" - what a set of kinds takes, as a student reads it (`joiner` "or" for a choice of one). */
export function kindsSentence(kinds, joiner = 'and') {
  const labels = cleanKinds(kinds).map((id) => {
    const label = FILE_KINDS.find((kind) => kind.id === id).label;
    return ['pictures', 'text'].includes(id) ? label.toLowerCase() : label;
  });
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} ${joiner} ${labels.at(-1)}`;
}

/** The kind a file name looks like it is (for the browser, before sending), or null. */
export function kindOfName(name) {
  const type = TYPE_BY_ENDING[endingOf(name)];
  return type ? FILE_TYPES[type].kind : null;
}

/**
 * What a file really is, among the kinds allowed: `{ type }`, or
 * `{ problem }` - 'unknown' (no kind on the list), 'not_accepted' (a kind
 * this one does not take) or 'mismatch' (its bytes are not what it says).
 * Its type is what the browser said, else its ending; when the two name
 * different types, either may be right, and the bytes decide.
 */
export function fileTypeOf({ declared, name, head, tail = null, size = 0, kinds = FILE_KIND_IDS }) {
  const said = String(declared || '').split(';')[0].trim().toLowerCase();
  const candidates = [...new Set([FILE_TYPES[said] ? said : null, TYPE_BY_ENDING[endingOf(name)] || null].filter(Boolean))];
  if (!candidates.length) return { problem: 'unknown' };
  const allowed = candidates.filter((type) => kinds.includes(FILE_TYPES[type].kind));
  if (!allowed.length) return { problem: 'not_accepted' };
  const bytes = { head: head || new Uint8Array(0), tail, size };
  const type = allowed.find((candidate) => FILE_TYPES[candidate].check(bytes));
  return type ? { type } : { problem: 'mismatch' };
}

/** What to tell the student when a file is refused. */
export function refusalOf(problem, kinds) {
  const takes = kindsSentence(kinds, 'or');
  if (problem === 'mismatch') return `This file is not really the kind its name says. Save it again as ${takes}, then add it once more.`;
  return `This kind of file is not taken here. Hand in ${takes}.`;
}
