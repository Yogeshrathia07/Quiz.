import { shortDateTime } from './format.js';

/*
 * Where assignments live, for the teacher and for students (screens/assignment),
 * and the few words every list and page shares about one.
 */

const enc = encodeURIComponent;

/* Pages */
export const ASSIGNMENTS_URL = '/?admin=assignments';
export const MY_ASSIGNMENTS_URL = '/?page=assignments';
export const teacherAssignmentUrl = (code, tab = '') => `/?admin=assignments&assignment=${enc(code)}${tab ? `&tab=${enc(tab)}` : ''}`;
export const studentAssignmentUrl = (code) => `/?assignment=${enc(code)}`;

/**
 * A student's assignment opened over the list it is in (`listUrl`), at an
 * address of its own (`&open=`): Back closes it, and a reload or a copied
 * link opens the list with it open. Closing goes back when it was opened
 * from the list, else to the list's own address.
 */
export function assignmentPopupLinks(go, listUrl) {
  const href = (code) => `${listUrl}${listUrl.includes('?') ? '&' : '?'}open=${enc(code)}`;
  return {
    href,
    open: (code) => go(href(code), { assignmentPopup: true }),
    close: () => { if (window.history.state?.assignmentPopup) window.history.back(); else go(listUrl); }
  };
}

/* API */
export const TEACHER_ASSIGNMENTS = '/api/admin/assignments';
export const MY_ASSIGNMENTS = '/api/assignments';
export const teacherAssignmentPath = (code) => `${TEACHER_ASSIGNMENTS}/${enc(code)}`;
export const studentAssignmentPath = (code) => `${MY_ASSIGNMENTS}/${enc(code)}`;
export const handInFileUrl = (code, submissionId, fileId, { download = false } = {}) => `${teacherAssignmentPath(code)}/hand-ins/${enc(submissionId)}/files/${enc(fileId)}${download ? '?download=1' : ''}`;
export const myFileUrl = (code, fileId, { download = false } = {}) => `${studentAssignmentPath(code)}/files/${enc(fileId)}${download ? '?download=1' : ''}`;
export const attachmentUrl = (code, fileId, { download = false } = {}) => `${studentAssignmentPath(code)}/attachments/${enc(fileId)}${download ? '?download=1' : ''}`;

/** Where an assignment stands, in a word, with the tone of its dot. */
export const STATE_WORDS = {
  scheduled: { label: 'Scheduled', tone: 'soon' },
  open: { label: 'Open', tone: 'live' },
  late: { label: 'Taking late work', tone: 'late' },
  closed: { label: 'Closed', tone: 'done' }
};

/** When it is due, and what happens after - in one line. */
export function dueLine(assignment) {
  if (assignment.state === 'scheduled' && assignment.opensAt) return `Opens ${shortDateTime(assignment.opensAt)} · due ${shortDateTime(assignment.dueAt)}`;
  if (assignment.state === 'closed') return `Closed · was due ${shortDateTime(assignment.dueAt)}`;
  if (assignment.state === 'late') {
    return assignment.lateMode === 'always' ? `Was due ${shortDateTime(assignment.dueAt)} · late work taken` : `Was due ${shortDateTime(assignment.dueAt)} · late work until ${shortDateTime(assignment.lateUntil)}`;
  }
  return `Due ${shortDateTime(assignment.dueAt)}`;
}

/** Its dates without where it stands, for beside its state ("Open · Due Dec 9, 5:00 PM"). */
export function dateFacts(assignment) {
  const due = shortDateTime(assignment.dueAt);
  if (assignment.state === 'scheduled' && assignment.opensAt) return `Opens ${shortDateTime(assignment.opensAt)} · due ${due}`;
  if (assignment.state === 'late') return `Was due ${due} · late work ${assignment.lateMode === 'until' ? `until ${shortDateTime(assignment.lateUntil)}` : 'always taken'}`;
  return assignment.state === 'closed' ? `Was due ${due}` : `Due ${due}`;
}

/** Where a student's own work stands, as their lists say it. */
export const MY_STATUS = {
  to_do: { label: 'To do', tone: 'info' },
  draft: { label: 'Not handed in', tone: 'warn' },
  handed_in: { label: 'Handed in', tone: 'ok' },
  late: { label: 'Handed in late', tone: 'warn' },
  returned: { label: 'Returned', tone: 'ok' },
  missed: { label: 'Missed', tone: 'bad' }
};

/** Where a row of the teacher's list stands. */
export const HAND_IN_STATUS = {
  missing: { label: 'Not handed in', tone: 'muted' },
  draft: { label: 'Uploaded, not handed in', tone: 'warn' },
  on_time: { label: 'To mark', tone: 'gold' },
  late: { label: 'To mark · late', tone: 'warn' },
  marked: { label: 'Marked', tone: 'info' },
  returned: { label: 'Returned', tone: 'ok' }
};

export const GROUP_STATUS = {
  forming: { label: 'Forming', tone: 'muted' },
  pending: { label: 'Waiting for approval', tone: 'gold' },
  approved: { label: 'Approved', tone: 'ok' },
  rejected: { label: 'Turned down', tone: 'bad' }
};

export const FORMED_BY = [
  { value: 'students_approve', title: 'Students, with approval', description: 'Students create and join groups; a frozen group waits for your approval.' },
  { value: 'students', title: 'Students, without approval', description: 'Students create and join groups; a group is final once its admin freezes it.' },
  { value: 'teacher', title: 'Teacher only', description: 'You form every group. Students see the group you assign them to.' }
];

export const LATE_OPTIONS = [
  { value: 'none', title: 'Not accepted', description: 'Submissions close at the due date.' },
  { value: 'until', title: 'Until a set date', description: 'Late submissions are accepted until the date you set, and marked late.' },
  { value: 'always', title: 'Always accepted', description: 'Late submissions are always accepted and marked late. The assignment never closes.' }
];

export const LOCATION_WORDS = {
  at_venue: 'At the classroom',
  uncertain: 'Uncertain location',
  excepted: 'Allowed from anywhere',
  outside: 'Away from the classroom',
  none: 'No location'
};

export const plural = (count, word, words = `${word}s`) => `${count} ${count === 1 ? word : words}`;
