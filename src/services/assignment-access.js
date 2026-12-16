import crypto from 'node:crypto';
import {
  accounts, assignmentGroups, assignmentPeople, assignments, classMembers, classrooms, groupMembers, studentProfiles, submissions
} from '../db/index.js';
import { PublicTestError } from '../lib/errors.js';
import { randomId } from '../lib/crypto.js';
import { iso, now } from '../lib/time.js';
import { normalizeEmail, roleForEmail } from '../auth/portal-auth.js';
import { adminEmail } from '../data/test-repository.js';
import { isSapId } from '../domain/test-builder.js';
import { JOIN_ALPHABET } from '../domain/classroom.js';
import { FILE_TYPES } from '../domain/file-types.js';
import { assignmentState, groupReady, groupsCloseAtMs, isAssignmentCode, normalizeAssignmentCode, spaceMBOf } from '../domain/assignment.js';

/*
 * Who may do what with an assignment, shared by the assignment and group
 * services. Its teacher - the one who made it - is the only one who sees it
 * from the faculty side. A student may hand in when they are in its
 * classroom, or let in on the assignment itself. Anyone else is told it does
 * not exist - the same answer whether it does or not.
 */

export const NOT_FOUND = 'This assignment does not exist.';
export const isDuplicateKey = (error) => error?.code === 11000;
export const randomCode = (length) => Array.from({ length }, () => JOIN_ALPHABET[crypto.randomInt(JOIN_ALPHABET.length)]).join('');
export const viewerEmail = (req) => normalizeEmail(req.portalUser?.email);
export const groupKey = (groupId) => `g:${groupId}`;

export async function assignmentByCode(code) {
  const normal = normalizeAssignmentCode(code);
  return isAssignmentCode(normal) ? assignments().findOne({ code: normal }) : null;
}

/** The faculty side of an assignment: only the teacher who made it. */
export async function requireOwnedAssignment(req, code) {
  const assignment = await assignmentByCode(code);
  if (!assignment || assignment.ownerEmail !== adminEmail(req)) throw new PublicTestError(404, NOT_FOUND);
  return assignment;
}

/** Assignments are handed in from a student's college account. */
export function requireStudent(req) {
  if (req.portalUser?.role !== 'student' || roleForEmail(viewerEmail(req)) !== 'student') {
    throw new PublicTestError(403, 'Assignments are handed in from a student college account.');
  }
}

/**
 * A student and an assignment: whether they may hand in (`admitted`), and
 * how - in its classroom ('class'), or let in on it ('approved'). One not
 * let in yet sees only its name and where their request stands (`person`).
 * An archived assignment is gone from students' view, as an archived quiz.
 */
export async function studentAccess(req, code) {
  requireStudent(req);
  const assignment = await assignmentByCode(code);
  if (!assignment || assignment.archivedAt) throw new PublicTestError(404, NOT_FOUND);
  const email = viewerEmail(req);
  const [member, person] = await Promise.all([
    assignment.classCode ? classMembers().findOne({ classCode: assignment.classCode, email, status: 'active' }, { projection: { _id: 1 } }) : null,
    assignmentPeople().findOne({ assignmentCode: assignment.code, email })
  ]);
  const via = member ? 'class' : person?.status === 'approved' ? 'approved' : null;
  return { assignment, email, admitted: Boolean(via), via, person };
}

/** As studentAccess, but refused unless they may hand in. */
export async function requireAdmitted(req, code) {
  const access = await studentAccess(req, code);
  if (!access.admitted) {
    throw new PublicTestError(403, access.person?.status === 'pending'
      ? 'Your teacher has not let you into this assignment yet.'
      : 'You are not in this assignment. Open its link to ask your teacher to let you in.');
  }
  return access;
}

/** The name and SAP ID a student goes by: their account's name, else their profile's, else their email before the @. */
export async function identities(emails) {
  const list = [...new Set(emails.map(normalizeEmail).filter(Boolean))];
  if (!list.length) return new Map();
  const [found, profiles] = await Promise.all([
    accounts().find({ _id: { $in: list } }).project({ displayName: 1 }).toArray(),
    studentProfiles().find({ email: { $in: list } }).project({ email: 1, sapId: 1, displayName: 1 }).toArray()
  ]);
  return new Map(list.map((email) => {
    const account = found.find((entry) => entry._id === email);
    const profile = profiles.find((entry) => normalizeEmail(entry.email) === email);
    return [email, {
      email,
      name: String(account?.displayName || profile?.displayName || email.split('@')[0]).slice(0, 120),
      sapId: isSapId(profile?.sapId) ? profile.sapId : null
    }];
  }));
}

/** The student asking, as a person: their name from the session first. */
export async function personOf(req) {
  const email = viewerEmail(req);
  const known = (await identities([email])).get(email);
  return { ...known, name: String(req.portalUser?.displayName || known.name).slice(0, 120) };
}

/**
 * Everyone who may hand in: the classroom's students now, and those let in
 * on the assignment itself - with names and SAP IDs.
 */
export async function rosterOf(assignment) {
  const [members, people] = await Promise.all([
    assignment.classCode
      ? classMembers().find({ classCode: assignment.classCode, status: 'active' }).project({ _id: 0, email: 1, name: 1, sapId: 1 }).toArray()
      : [],
    assignmentPeople().find({ assignmentCode: assignment.code, status: 'approved' }).project({ _id: 0, email: 1, name: 1, sapId: 1 }).toArray()
  ]);
  const roster = new Map();
  for (const person of [...members, ...people]) {
    const email = normalizeEmail(person.email);
    if (!roster.has(email)) roster.set(email, { email, name: person.name || email.split('@')[0], sapId: person.sapId || null, via: members.includes(person) ? 'class' : 'approved' });
  }
  return roster;
}

/** The class an assignment is in, by name, for its pages. */
export async function classTitleOf(classCode) {
  if (!classCode) return null;
  const classroom = await classrooms().findOne({ code: classCode }, { projection: { title: 1 } });
  return classroom?.title || null;
}

/* ---------------------------------------------------------------- groups */

/** A student's group on an assignment, its members (in the order they joined), and its size. */
export async function groupOfStudent(assignment, email) {
  const membership = await groupMembers().findOne({ assignmentCode: assignment.code, email });
  if (!membership) return null;
  return groupWithMembers(assignment, membership.groupId);
}

export async function groupWithMembers(assignment, groupId) {
  const group = await assignmentGroups().findOne({ assignmentCode: assignment.code, id: groupId });
  if (!group) return null;
  const members = await groupMembers().find({ groupId: group.id }).sort({ joinedAt: 1, _id: 1 }).toArray();
  return { group, members, size: members.length };
}

export const isReady = (assignment, entry) => Boolean(entry) && groupReady(assignment, entry.group, entry.size);

/* ----------------------------------------------------------- hand-ins */

/**
 * The hand-in a student (or their group) works on, made the first time it is
 * needed. Two first uploads at once both find the same one: the database
 * refuses the second insert, and it is read back.
 */
export async function ensureSubmission(assignment, owner) {
  const ownerKey = owner.groupId ? groupKey(owner.groupId) : owner.email;
  const at = now();
  const insert = {
    id: randomId(12),
    assignmentCode: assignment.code,
    ownerKey,
    studentEmail: owner.groupId ? null : owner.email,
    groupId: owner.groupId || null,
    name: owner.name || null,
    sapId: owner.sapId || null,
    status: 'draft',
    files: [],
    done: [],
    submittedAt: null,
    submittedBy: null,
    late: false,
    auto: false,
    location: null,
    locationTries: [],
    marks: null,
    feedback: '',
    memberMarks: [],
    markedAt: null,
    returnedAt: null,
    members: [],
    createdAt: at
  };
  try {
    return await submissions().findOneAndUpdate(
      { assignmentCode: assignment.code, ownerKey },
      { $setOnInsert: insert, $set: { updatedAt: at } },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    return submissions().findOne({ assignmentCode: assignment.code, ownerKey });
  }
}

export const findSubmission = (assignment, owner) => submissions().findOne({
  assignmentCode: assignment.code, ownerKey: owner.groupId ? groupKey(owner.groupId) : owner.email
});

/* ------------------------------------------------------------- views */

export const fileView = (file) => ({
  id: file.id,
  name: file.name,
  type: file.type,
  label: FILE_TYPES[file.type]?.label || 'File',
  inline: Boolean(FILE_TYPES[file.type]?.inline),
  bytes: file.bytes,
  uploadedBy: file.uploadedBy || null,
  uploaderName: file.uploaderName || null,
  uploadedAt: iso(file.uploadedAt)
});

const attachmentView = (file) => ({ id: file.id, name: file.name, type: file.type, label: FILE_TYPES[file.type]?.label || 'File', inline: Boolean(FILE_TYPES[file.type]?.inline), bytes: file.bytes });

const groupRules = (groups) => (groups ? { formedBy: groups.formedBy, min: groups.min, max: groups.max, closeAt: iso(groups.closeAt) } : null);

/** What students and teachers both see of an assignment. */
function commonView(assignment, atMs) {
  return {
    code: assignment.code,
    title: assignment.title,
    instructions: assignment.instructions || '',
    attachments: (assignment.attachments || []).map(attachmentView),
    classCode: assignment.classCode || null,
    ownerName: assignment.ownerName || '',
    opensAt: iso(assignment.opensAt),
    dueAt: iso(assignment.dueAt),
    lateMode: assignment.lateMode || 'none',
    lateUntil: iso(assignment.lateUntil),
    closesAt: iso(assignment.closesAt),
    accept: assignment.accept,
    spaceMB: spaceMBOf(assignment),
    marks: assignment.marks ?? null,
    mode: assignment.mode || 'individual',
    groups: groupRules(assignment.groups),
    groupsCloseAt: assignment.mode === 'group' ? new Date(groupsCloseAtMs(assignment)).toISOString() : null,
    state: assignmentState(assignment, atMs)
  };
}

export function teacherAssignmentView(assignment, extra = {}, atMs = Date.now()) {
  return {
    ...commonView(assignment, atMs),
    classWork: assignment.classWork || null,
    autoApprove: Boolean(assignment.autoApprove),
    locationExceptions: assignment.locationExceptions || [],
    archivedAt: iso(assignment.archivedAt),
    createdAt: iso(assignment.createdAt),
    updatedAt: iso(assignment.updatedAt),
    ...extra
  };
}

/** A student sees the class-work rule, never the venue's position. */
export function studentAssignmentView(assignment, extra = {}, atMs = Date.now()) {
  return {
    ...commonView(assignment, atMs),
    classWork: assignment.classWork ? { radiusM: assignment.classWork.radiusM, attendance: Boolean(assignment.classWork.attendance) } : null,
    ...extra
  };
}

/**
 * A hand-in as a student sees it: its files and where it stands; marks and
 * feedback only once the teacher has returned it, and of a group's marks,
 * only their own.
 */
export function studentSubmissionView(submission, email) {
  if (!submission) return null;
  const returned = submission.status === 'returned';
  const own = (submission.memberMarks || []).find((entry) => entry.email === email);
  return {
    id: submission.id,
    status: submission.status,
    files: (submission.files || []).map(fileView),
    done: submission.done || [],
    submittedAt: iso(submission.submittedAt),
    submittedBy: submission.submittedBy || null,
    late: Boolean(submission.late),
    auto: Boolean(submission.auto),
    location: submission.location ? { result: submission.location.result, distanceM: submission.location.distanceM ?? null } : null,
    marks: returned ? (own?.marks ?? submission.marks ?? null) : null,
    feedback: returned ? submission.feedback || '' : '',
    note: returned ? own?.note || '' : '',
    returnedAt: iso(submission.returnedAt)
  };
}
