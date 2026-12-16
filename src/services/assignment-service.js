import { ObjectId } from 'mongodb';
import QRCode from 'qrcode';
import {
  assignmentFiles, assignmentGroups, assignmentPeople, assignments, attendanceSessions, bucketFiles, classMembers, classrooms, groupMembers, groupRequests,
  studentProfiles, submissionFiles, submissions
} from '../db/index.js';
import { PublicTestError } from '../lib/errors.js';
import { iso, now } from '../lib/time.js';
import { normalizeEmail, roleForEmail } from '../auth/portal-auth.js';
import { adminEmail } from '../data/test-repository.js';
import { receiveIntoBucket, removeFromBucket } from '../lib/upload-stream.js';
import { qrSvg } from '../domain/qr-art.js';
import { cleanFileName, markedIn, parseMemberList } from '../domain/classroom.js';
import { FILE_KIND_IDS, MAX_FILE_MB, MAX_HANDIN_FILES, fileTypeOf, refusalOf } from '../domain/file-types.js';
import { flagReadings } from '../domain/location-log.js';
import {
  ATTENDANCE_LOOKBACK_MS, UPLOAD_GRACE_MS, assignmentState, closesAtOf, distanceWords, groupFrozen, groupsCloseAtMs, isLateAt, judgeLocation, readAssignment,
  readFeedback, readGivenMarks, spaceMBOf, takesHandIns
} from '../domain/assignment.js';
import { ownedClassCode } from './classroom-service.js';
import {
  NOT_FOUND, assignmentByCode, classTitleOf, ensureSubmission, fileView, findSubmission, groupKey, groupOfStudent, identities, isDuplicateKey, isReady,
  personOf, randomCode, requireAdmitted, requireOwnedAssignment, rosterOf, studentAccess, studentAssignmentView, studentSubmissionView, teacherAssignmentView,
  viewerEmail
} from './assignment-access.js';

/*
 * Assignments: the teacher's side (making them, who may hand in, marking)
 * and the student's (uploading, handing in). Groups have their own service
 * (assignment-groups.js); who may do what is in assignment-access.js; the
 * rules themselves in domain/assignment.js.
 *
 * Every write is one atomic update of one document (the database runs
 * without transactions): a hand-in is one document per student or group, so
 * a whole class handing in at the deadline never queues on itself, and the
 * conditions of each update - still a draft, still room for a file, not this
 * upload already - are what keep two requests at once from both winning.
 */

const MB = 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const UPLOAD_ID = /^[A-Za-z0-9_-]{8,64}$/;
const LOCATION_TRIES_MAX = 20;
const PAGE_MAX = 200;

const decodeName = (value) => {
  try { return decodeURIComponent(String(value || '')); } catch { return String(value || ''); }
};
const fileNameOf = (req) => cleanFileName(decodeName(req.headers?.['x-file-name']), 'file');
/**
 * The type the browser gave the file. It is sent in its own header, the body
 * always as plain bytes: a student's .json file sent as application/json
 * would otherwise be read - and swallowed - as a request's JSON.
 */
const declaredType = (req) => String(req.headers?.['x-file-type'] || '').slice(0, 200);
/** When the browser began sending this file (sent again after a dropped connection): at most UPLOAD_GRACE_MS ago. */
const madeAtOf = (req, fallback) => {
  const at = Number(req.headers?.['x-started-at']);
  return Number.isFinite(at) && at > 0 && at <= fallback.getTime() ? new Date(Math.max(at, fallback.getTime() - UPLOAD_GRACE_MS)) : fallback;
};

/* ============================================================= teacher */

/** One request each, whatever the number of assignments: how many may hand in, how many did, and what is waiting. */
async function countsFor(list) {
  if (!list.length) return new Map();
  const codes = list.map((assignment) => assignment.code);
  const classCodes = [...new Set(list.map((assignment) => assignment.classCode).filter(Boolean))];
  const [classSizes, people, handIns, groups] = await Promise.all([
    classCodes.length ? classMembers().aggregate([{ $match: { classCode: { $in: classCodes }, status: 'active' } }, { $group: { _id: '$classCode', n: { $sum: 1 } } }]).toArray() : [],
    assignmentPeople().aggregate([{ $match: { assignmentCode: { $in: codes } } }, { $group: { _id: { code: '$assignmentCode', status: '$status' }, n: { $sum: 1 } } }]).toArray(),
    submissions().aggregate([
      { $match: { assignmentCode: { $in: codes } } },
      { $group: {
        _id: '$assignmentCode',
        handedIn: { $sum: { $cond: [{ $in: ['$status', ['submitted', 'returned']] }, 1, 0] } },
        late: { $sum: { $cond: [{ $and: [{ $in: ['$status', ['submitted', 'returned']] }, '$late'] }, 1, 0] } },
        toMark: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'submitted'] }, { $eq: ['$markedAt', null] }] }, 1, 0] } }
      } }
    ]).toArray(),
    assignmentGroups().aggregate([{ $match: { assignmentCode: { $in: codes } } }, { $group: { _id: { code: '$assignmentCode', status: '$status' }, n: { $sum: 1 } } }]).toArray()
  ]);
  return new Map(list.map((assignment) => {
    const count = (rows, status) => rows.find((row) => row._id.code === assignment.code && row._id.status === status)?.n || 0;
    const work = handIns.find((row) => row._id === assignment.code) || {};
    const approved = count(people, 'approved');
    const inClass = classSizes.find((row) => row._id === assignment.classCode)?.n || 0;
    return [assignment.code, {
      people: inClass + approved,
      pendingPeople: count(people, 'pending'),
      handedIn: work.handedIn || 0,
      late: work.late || 0,
      toMark: work.toMark || 0,
      groups: ['forming', 'pending', 'approved', 'rejected'].reduce((total, status) => total + count(groups, status), 0),
      pendingGroups: count(groups, 'pending')
    }];
  }));
}

async function classTitles(list) {
  const codes = [...new Set(list.map((assignment) => assignment.classCode).filter(Boolean))];
  if (!codes.length) return new Map();
  const found = await classrooms().find({ code: { $in: codes } }).project({ _id: 0, code: 1, title: 1 }).toArray();
  return new Map(found.map((classroom) => [classroom.code, classroom.title]));
}

/** The teacher's assignments, newest first, each with its counts. */
export async function listAssignments(req) {
  const list = await assignments().find({ ownerEmail: adminEmail(req) }).sort({ createdAt: -1 }).limit(1000).toArray();
  const [counts, titles] = await Promise.all([countsFor(list), classTitles(list)]);
  return {
    assignments: list.map((assignment) => teacherAssignmentView(assignment, {
      instructions: undefined,
      classTitle: titles.get(assignment.classCode) || null,
      counts: counts.get(assignment.code)
    }))
  };
}

export async function assignmentForTeacher(req, code) {
  const assignment = await requireOwnedAssignment(req, code);
  const [counts, classTitle] = await Promise.all([countsFor([assignment]), classTitleOf(assignment.classCode)]);
  return { assignment: teacherAssignmentView(assignment, { classTitle, counts: counts.get(assignment.code) }) };
}

/** A new assignment code nobody has. The index refuses a clash a moment later too, and the insert is tried again. */
async function insertWithFreeCode(doc) {
  for (let tries = 0; ; tries += 1) {
    doc.code = `ASG-${randomCode(6)}`;
    try {
      await assignments().insertOne(doc);
      return doc;
    } catch (error) {
      delete doc._id;
      if (!isDuplicateKey(error) || tries >= 6) throw error;
    }
  }
}

export async function createAssignment(req, raw = {}) {
  const fields = readAssignment(raw);
  const classCode = await ownedClassCode(req, raw.classCode);
  const at = now();
  const doc = await insertWithFreeCode({
    ...fields,
    ownerEmail: adminEmail(req),
    ownerName: String(req.portalUser?.displayName || '').trim().slice(0, 120),
    classCode,
    attachments: [],
    locationExceptions: [],
    archivedAt: null,
    sweptAt: null,
    createdAt: at,
    updatedAt: at
  });
  return assignmentForTeacher(req, doc.code);
}

/** The stored assignment as the form sends it, so an edit can change a few fields and keep the rest. */
const asForm = (assignment) => ({
  title: assignment.title,
  instructions: assignment.instructions,
  opensAt: iso(assignment.opensAt),
  dueAt: iso(assignment.dueAt),
  lateMode: assignment.lateMode,
  lateUntil: iso(assignment.lateUntil),
  accept: assignment.accept,
  spaceMB: spaceMBOf(assignment),
  marks: assignment.marks,
  classWork: assignment.classWork,
  mode: assignment.mode,
  groups: assignment.groups ? { ...assignment.groups, closeAt: iso(assignment.groups.closeAt) } : null,
  autoApprove: assignment.autoApprove
});

/**
 * Changing an assignment. Work already handed in stays as it is. Done alone
 * or in groups cannot change once anyone has uploaded, nor - once groups
 * exist - can the way they are made. Hand-ins taken again after an
 * extension: whatever is uploaded and not handed in by the new close is
 * handed in then.
 */
export async function updateAssignment(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const fields = readAssignment({ ...asForm(assignment), ...raw }, { existing: assignment });
  if (fields.mode !== (assignment.mode || 'individual')) {
    const started = await submissions().findOne({ assignmentCode: assignment.code, 'files.0': { $exists: true } }, { projection: { _id: 1 } });
    if (started) throw new PublicTestError(409, 'Students have already uploaded work, so this assignment cannot switch between alone and in groups.');
    if (fields.mode === 'individual') {
      await Promise.all([
        assignmentGroups().deleteMany({ assignmentCode: assignment.code }), groupMembers().deleteMany({ assignmentCode: assignment.code }),
        groupRequests().deleteMany({ assignmentCode: assignment.code })
      ]);
    }
  }
  const set = { ...fields, updatedAt: now() };
  if (raw.classCode !== undefined) set.classCode = await ownedClassCode(req, raw.classCode);
  const reopened = !set.closesAt || set.closesAt.getTime() > Date.now();
  if (reopened) set.sweptAt = null;
  // Groups closing later than now: those still forming freeze again when they do (assignment-groups.js).
  if (set.mode === 'group' && groupsCloseAtMs({ ...assignment, ...set }) > Date.now()) set.groupsSweptAt = null;
  await assignments().updateOne({ code: assignment.code }, { $set: set });
  return assignmentForTeacher(req, assignment.code);
}

/** Archived: gone from students' view (marks kept); restoring brings it back. */
export async function archiveAssignment(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  await assignments().updateOne({ code: assignment.code }, { $set: { archivedAt: raw.archived === false ? null : assignment.archivedAt || now(), updatedAt: now() } });
  return assignmentForTeacher(req, assignment.code);
}

/** Deleting an assignment: its hand-ins, every file in them, its groups and who was let in go with it. */
export async function deleteAssignment(req, code) {
  const assignment = await requireOwnedAssignment(req, code);
  const stored = await bucketFiles('submissionFiles').find({ 'metadata.assignmentCode': assignment.code }).project({ _id: 1 }).toArray();
  for (const file of stored) await removeFromBucket(submissionFiles(), file._id);
  for (const file of assignment.attachments || []) await removeFromBucket(assignmentFiles(), new ObjectId(file.id));
  await Promise.all([
    submissions().deleteMany({ assignmentCode: assignment.code }),
    assignmentPeople().deleteMany({ assignmentCode: assignment.code }),
    assignmentGroups().deleteMany({ assignmentCode: assignment.code }),
    groupMembers().deleteMany({ assignmentCode: assignment.code }),
    groupRequests().deleteMany({ assignmentCode: assignment.code })
  ]);
  await assignments().deleteOne({ code: assignment.code });
  return { deleted: assignment.code };
}

/**
 * The same assignment again, for another class (a teacher with sections) or
 * none: its settings and the teacher's files, nobody's work. A due time
 * already past moves a week on, so the copy can be used.
 */
export async function duplicateAssignment(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const classCode = raw.classCode === undefined ? assignment.classCode : await ownedClassCode(req, raw.classCode);
  const at = now();
  const shift = assignment.dueAt.getTime() <= at.getTime() ? at.getTime() + 7 * 86_400_000 - assignment.dueAt.getTime() : 0;
  const moved = (value) => (value ? new Date(new Date(value).getTime() + shift) : null);
  const copy = {
    ...asForm(assignment),
    opensAt: shift && assignment.opensAt ? null : assignment.opensAt,
    dueAt: moved(assignment.dueAt),
    lateUntil: moved(assignment.lateUntil),
    groups: assignment.groups ? { ...assignment.groups, closeAt: moved(assignment.groups.closeAt) } : null,
    title: `${assignment.title}`.slice(0, 160)
  };
  const fields = readAssignment(copy);
  // The teacher's own files are copied, so deleting one assignment never takes another's.
  const attachments = [];
  for (const file of assignment.attachments || []) {
    const source = assignmentFiles().openDownloadStream(new ObjectId(file.id));
    const stored = await receiveIntoBucket(source, assignmentFiles(), { filename: file.name, metadata: { copiedFrom: file.id }, maxBytes: MAX_FILE_MB * MB });
    attachments.push({ ...file, id: String(stored.id) });
  }
  const doc = await insertWithFreeCode({
    ...fields, ownerEmail: assignment.ownerEmail, ownerName: assignment.ownerName, classCode, attachments, locationExceptions: [],
    archivedAt: null, sweptAt: null, createdAt: at, updatedAt: at
  });
  return assignmentForTeacher(req, doc.code);
}

export async function assignmentQrSvg(req, code, linkOf) {
  const assignment = await requireOwnedAssignment(req, code);
  return qrSvg(QRCode.create(linkOf(assignment.code), { errorCorrectionLevel: 'M' }).modules, 320);
}

/** Gives assignments to a class (one class each: one in another class moves here). */
export async function giveToClass(req, classCode, raw = {}) {
  const code = await ownedClassCode(req, classCode);
  if (!code) throw new PublicTestError(404, 'This classroom does not exist.');
  const codes = [...new Set((Array.isArray(raw.codes) ? raw.codes : []).map((value) => String(value || '').toUpperCase()).filter(Boolean))].slice(0, 200);
  if (!codes.length) throw new PublicTestError(400, 'Choose at least one assignment.');
  const result = await assignments().updateMany({ ownerEmail: adminEmail(req), code: { $in: codes } }, { $set: { classCode: code, updatedAt: now() } });
  if (result.matchedCount !== codes.length) throw new PublicTestError(404, 'One of those assignments does not exist.');
  return { linked: codes.length };
}

export async function removeFromClass(req, classCode, code) {
  const owned = await ownedClassCode(req, classCode);
  const result = await assignments().updateOne({ ownerEmail: adminEmail(req), code: String(code || '').toUpperCase(), classCode: owned }, { $set: { classCode: null, updatedAt: now() } });
  if (!result.matchedCount) throw new PublicTestError(404, 'That assignment is not in this classroom.');
  return { unlinked: String(code || '').toUpperCase() };
}

/* -------------------------------------------- the teacher's own files */

/** A file of the teacher's on the assignment - the question sheet, a template - any kind on the list. */
export async function uploadAttachment(req, code) {
  const assignment = await requireOwnedAssignment(req, code);
  if ((assignment.attachments || []).length >= MAX_ATTACHMENTS) throw new PublicTestError(409, `An assignment holds at most ${MAX_ATTACHMENTS} files of yours. Remove one first.`);
  const name = fileNameOf(req);
  const stored = await receiveIntoBucket(req, assignmentFiles(), { filename: name, metadata: { assignmentCode: assignment.code }, maxBytes: MAX_FILE_MB * MB });
  const detected = fileTypeOf({ declared: declaredType(req), name, head: stored.head, tail: stored.tail, size: stored.bytes, kinds: FILE_KIND_IDS });
  if (!detected.type) {
    await removeFromBucket(assignmentFiles(), stored.id);
    throw new PublicTestError(415, refusalOf(detected.problem, FILE_KIND_IDS));
  }
  const file = { id: String(stored.id), name, type: detected.type, bytes: stored.bytes };
  const result = await assignments().updateOne(
    { code: assignment.code, [`attachments.${MAX_ATTACHMENTS - 1}`]: { $exists: false } },
    { $push: { attachments: file }, $set: { updatedAt: now() } }
  );
  if (!result.modifiedCount) {
    await removeFromBucket(assignmentFiles(), stored.id);
    throw new PublicTestError(409, `An assignment holds at most ${MAX_ATTACHMENTS} files of yours. Remove one first.`);
  }
  return assignmentForTeacher(req, assignment.code);
}

export async function removeAttachment(req, code, fileId) {
  const assignment = await requireOwnedAssignment(req, code);
  const file = (assignment.attachments || []).find((entry) => entry.id === String(fileId));
  if (!file) throw new PublicTestError(404, 'This file is no longer on the assignment.');
  await assignments().updateOne({ code: assignment.code }, { $pull: { attachments: { id: file.id } }, $set: { updatedAt: now() } });
  await removeFromBucket(assignmentFiles(), new ObjectId(file.id));
  return assignmentForTeacher(req, assignment.code);
}

/** One of the teacher's files, for the teacher or a student let in. */
export async function attachmentFile(req, code, fileId) {
  let assignment;
  if (req.portalUser?.role === 'admin') {
    assignment = await assignmentByCode(code);
    if (!assignment || assignment.ownerEmail !== adminEmail(req)) throw new PublicTestError(404, NOT_FOUND);
  } else {
    ({ assignment } = await requireAdmitted(req, code));
  }
  const file = (assignment.attachments || []).find((entry) => entry.id === String(fileId));
  if (!file) throw new PublicTestError(404, 'This file is no longer on the assignment.');
  return { file, stream: assignmentFiles().openDownloadStream(new ObjectId(file.id)) };
}

/* --------------------------------------- people, for one outside a class */

const personRow = (person) => ({
  email: person.email,
  name: person.name || person.email,
  sapId: person.sapId || null,
  status: person.status,
  addedBy: person.addedBy || 'self',
  requestedAt: iso(person.requestedAt),
  decidedAt: iso(person.decidedAt)
});

export async function peopleForTeacher(req, code) {
  const assignment = await requireOwnedAssignment(req, code);
  const people = await assignmentPeople().find({ assignmentCode: assignment.code }).sort({ name: 1, email: 1 }).toArray();
  return { people: people.map(personRow) };
}

const PEOPLE_ACTIONS = {
  approve: { from: ['pending', 'rejected'], set: (at) => ({ status: 'approved', decidedAt: at }) },
  reject: { from: ['pending'], set: (at) => ({ status: 'rejected', decidedAt: at }) },
  remove: { from: ['approved', 'pending'], set: (at) => ({ status: 'rejected', decidedAt: at }) }
};

/** Letting in, turning away or taking out - one student or several. Their work stays. */
export async function decidePeople(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const action = PEOPLE_ACTIONS[raw.action];
  if (!action) throw new PublicTestError(400, 'Choose approve, reject or remove.');
  const emails = [...new Set((Array.isArray(raw.emails) ? raw.emails : []).map(normalizeEmail).filter(Boolean))].slice(0, 1000);
  if (!emails.length) throw new PublicTestError(400, 'Choose at least one student.');
  const result = await assignmentPeople().updateMany(
    { assignmentCode: assignment.code, email: { $in: emails }, status: { $in: action.from } },
    { $set: action.set(now()) }
  );
  return { changed: result.modifiedCount, ...(await peopleForTeacher(req, assignment.code)) };
}

/** Students from a pasted list of college emails and SAP IDs: let in at once. */
export async function addPeople(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const { emails, sapIds, unreadable } = parseMemberList(raw.text);
  if (!emails.length && !sapIds.length) {
    throw new PublicTestError(400, unreadable.length ? 'Nothing in the list is a college email or a 9-digit SAP ID.' : 'Paste at least one college email or SAP ID.');
  }
  const bySap = sapIds.length ? await studentProfiles().find({ sapId: { $in: sapIds } }).project({ email: 1, sapId: 1 }).toArray() : [];
  const notFound = sapIds.filter((sapId) => !bySap.some((profile) => profile.sapId === sapId));
  const notStudents = emails.filter((email) => roleForEmail(email) !== 'student');
  const wanted = [...new Set([...emails.filter((email) => roleForEmail(email) === 'student'), ...bySap.map((profile) => normalizeEmail(profile.email))])];
  const names = await identities(wanted);
  const at = now();
  if (wanted.length) {
    await assignmentPeople().bulkWrite(wanted.map((email) => ({
      updateOne: {
        filter: { assignmentCode: assignment.code, email },
        update: { $set: { status: 'approved', decidedAt: at }, $setOnInsert: { name: names.get(email).name, sapId: names.get(email).sapId, requestedAt: at, addedBy: 'teacher' } },
        upsert: true
      }
    })), { ordered: false });
  }
  return { added: wanted.length, notFound, notStudents, unreadable, ...(await peopleForTeacher(req, assignment.code)) };
}

/** Lets one student hand in class work from anywhere (their phone's location is broken, say), or takes that back. */
export async function setLocationException(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const email = normalizeEmail(raw.email);
  if (!email) throw new PublicTestError(400, 'Choose the student.');
  await assignments().updateOne({ code: assignment.code }, raw.allowed === false
    ? { $pull: { locationExceptions: email }, $set: { updatedAt: now() } }
    : { $addToSet: { locationExceptions: email }, $set: { updatedAt: now() } });
  return assignmentForTeacher(req, assignment.code);
}

/* --------------------------------------------------------- hand-ins list */

/** Where one row stands, in one word the filters and the chips share. */
function rowStatus(submission) {
  if (!submission || !(submission.files || []).length) return 'missing';
  if (submission.status === 'draft') return 'draft';
  if (submission.status === 'returned') return 'returned';
  if (submission.markedAt) return 'marked';
  return submission.late ? 'late' : 'on_time';
}

const STATUSES = ['missing', 'draft', 'on_time', 'late', 'marked', 'returned'];
/** Where a row sits in the teacher's list: handed in (0), handed in late (1), not handed in (2). */
const standing = (row) => (['missing', 'draft'].includes(row.status) ? 2 : row.late ? 1 : 0);
const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });

/**
 * The order the teacher chose for the list ('field-way'): by where each
 * stands (the usual: handed in, late, not handed in), name, SAP ID, when it
 * was handed in, or marks. Rows with nothing to sort by (no SAP ID, not
 * handed in, not marked) go last either way; name breaks every tie.
 */
function handInOrder(raw) {
  const [field, way] = String(raw || '').split('-');
  const flip = way === 'desc' ? -1 : 1;
  if (field === 'name') return (a, b) => flip * byName(a, b);
  const keyOf = {
    sap: (row) => row.sapId || null,
    time: (row) => (row.submittedAt ? Date.parse(row.submittedAt) : null),
    marks: (row) => (typeof row.marks === 'number' ? row.marks : null)
  }[field];
  if (!keyOf) return (a, b) => flip * (standing(a) - standing(b)) || byName(a, b);
  return (a, b) => {
    const [x, y] = [keyOf(a), keyOf(b)];
    if (x === null || y === null) return (x === null) - (y === null) || byName(a, b);
    return flip * (typeof x === 'string' ? x.localeCompare(y) : x - y) || byName(a, b);
  };
}

/**
 * Every row of the teacher's list: one per student (alone), or per group -
 * everyone who may hand in, those who did and those who did not, with what
 * they handed in, and the same file handed in by more than one (by its
 * SHA-256) called out. Searched, filtered by where each stands, a page at a
 * time; the counts are for all of them.
 */
export async function handInsForTeacher(req, code, query = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const all = await submissions().find({ assignmentCode: assignment.code }).toArray();
  let rows;
  let ungrouped = [];
  if (assignment.mode === 'group') {
    const [groups, members, roster] = await Promise.all([
      assignmentGroups().find({ assignmentCode: assignment.code }).sort({ createdAt: 1 }).toArray(),
      groupMembers().find({ assignmentCode: assignment.code }).sort({ joinedAt: 1 }).toArray(),
      rosterOf(assignment)
    ]);
    const grouped = new Set(members.map((member) => member.email));
    ungrouped = [...roster.values()].filter((person) => !grouped.has(person.email)).map(({ email, name, sapId }) => ({ email, name, sapId }));
    rows = groups.map((group) => {
      const own = members.filter((member) => member.groupId === group.id);
      const submission = all.find((entry) => entry.ownerKey === groupKey(group.id)) || null;
      return {
        key: groupKey(group.id),
        kind: 'group',
        groupId: group.id,
        name: group.name,
        groupStatus: group.status,
        ready: isReady(assignment, { group, size: own.length }),
        leaderEmail: group.leaderEmail,
        members: own.map((member) => ({ email: member.email, name: member.name, sapId: member.sapId, done: (submission?.done || []).includes(member.email) })),
        submission
      };
    });
  } else {
    const roster = await rosterOf(assignment);
    for (const submission of all) {
      if (submission.studentEmail && !roster.has(submission.studentEmail)) {
        roster.set(submission.studentEmail, { email: submission.studentEmail, name: submission.name || submission.studentEmail, sapId: submission.sapId || null, via: 'left' });
      }
    }
    rows = [...roster.values()].map((person) => {
      const submission = all.find((entry) => entry.ownerKey === person.email) || null;
      return {
        key: person.email,
        kind: 'student',
        email: person.email,
        // The name they handed in under (their account's), before a class list's guess from their email.
        name: submission?.name || person.name,
        sapId: person.sapId || submission?.sapId || null,
        left: person.via === 'left',
        submission
      };
    });
  }
  // The same file (by its fingerprint) in more than one hand-in.
  const owners = new Map();
  for (const row of rows) {
    for (const file of row.submission?.files || []) {
      if (!owners.has(file.sha256)) owners.set(file.sha256, new Set());
      owners.get(file.sha256).add(row.key);
    }
  }
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const shaped = rows.map((row) => {
    const status = rowStatus(row.submission);
    counts[status] += 1;
    const sameAs = new Set();
    for (const file of row.submission?.files || []) for (const key of owners.get(file.sha256) || []) if (key !== row.key) sameAs.add(key);
    const { submission, ...rest } = row;
    return {
      ...rest,
      status,
      submissionId: submission?.id || null,
      files: (submission?.files || []).length,
      submittedAt: iso(submission?.submittedAt),
      late: Boolean(submission?.late),
      auto: Boolean(submission?.auto),
      location: submission?.location ? { result: submission.location.result, distanceM: submission.location.distanceM ?? null } : null,
      marks: submission?.marks ?? null,
      memberMarks: submission?.memberMarks || [],
      sameAs: [...sameAs].map((key) => rows.find((entry) => entry.key === key)?.name || key)
    };
  });
  const wanted = String(query.status || '').split(',').filter((status) => STATUSES.includes(status));
  const text = String(query.q || '').trim().toLowerCase();
  const matches = shaped
    .filter((row) => !wanted.length || wanted.includes(row.status))
    .filter((row) => !text || [row.name, row.email, row.sapId, ...(row.members || []).flatMap((member) => [member.name, member.email, member.sapId])]
      .some((value) => String(value || '').toLowerCase().includes(text)))
    // Usually handed in first, then handed in late, then not handed in - by name within each.
    .sort(handInOrder(query.sort));
  const limit = Math.min(PAGE_MAX, Math.max(1, Number(query.limit) || 50));
  const page = Math.max(1, Number(query.page) || 1);
  return {
    rows: matches.slice((page - 1) * limit, page * limit),
    total: matches.length,
    page,
    limit,
    counts,
    everyone: shaped.length,
    ungrouped
  };
}

/** One hand-in in full, for marking: its files, who is done, where it was handed in from (every try, flagged). */
export async function handInForTeacher(req, code, submissionId) {
  const assignment = await requireOwnedAssignment(req, code);
  const submission = await submissions().findOne({ assignmentCode: assignment.code, id: String(submissionId || '') });
  if (!submission) throw new PublicTestError(404, 'This hand-in does not exist.');
  let group = null;
  if (submission.groupId) {
    const [found, members] = await Promise.all([
      assignmentGroups().findOne({ assignmentCode: assignment.code, id: submission.groupId }),
      groupMembers().find({ groupId: submission.groupId }).sort({ joinedAt: 1 }).toArray()
    ]);
    group = found ? {
      id: found.id,
      name: found.name,
      status: found.status,
      leaderEmail: found.leaderEmail,
      members: members.map((member) => ({ email: member.email, name: member.name, sapId: member.sapId, done: (submission.done || []).includes(member.email) }))
    } : null;
  }
  const tries = flagReadings((submission.locationTries || []).map((entry) => ({ ...entry, at: entry.at })));
  return {
    submission: {
      id: submission.id,
      status: submission.status,
      studentEmail: submission.studentEmail,
      name: submission.name,
      sapId: submission.sapId,
      files: (submission.files || []).map((file) => ({ ...fileView(file), sha256: file.sha256 })),
      done: submission.done || [],
      submittedAt: iso(submission.submittedAt),
      submittedBy: submission.submittedBy,
      late: Boolean(submission.late),
      auto: Boolean(submission.auto),
      location: submission.location || null,
      locationTries: tries.map((entry) => ({ ...entry, at: iso(entry.at) })),
      members: submission.members || [],
      marks: submission.marks ?? null,
      feedback: submission.feedback || '',
      memberMarks: submission.memberMarks || [],
      markedAt: iso(submission.markedAt),
      returnedAt: iso(submission.returnedAt)
    },
    group
  };
}

/**
 * Marks and feedback on a hand-in - for a group, one mark for everyone and,
 * where one member's should differ, theirs - and returning it, which is
 * when the student sees them.
 */
export async function markHandIn(req, code, submissionId, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  const submission = await submissions().findOne({ assignmentCode: assignment.code, id: String(submissionId || '') });
  if (!submission) throw new PublicTestError(404, 'This hand-in does not exist.');
  if (!['submitted', 'returned'].includes(submission.status)) throw new PublicTestError(409, 'This work has not been handed in yet.');
  const set = { updatedAt: now() };
  if (raw.marks !== undefined) {
    if (assignment.marks === null || assignment.marks === undefined) {
      if (raw.marks !== null && raw.marks !== '') throw new PublicTestError(400, 'This assignment is not marked. Give it marks in Edit first.');
      set.marks = null;
    } else set.marks = readGivenMarks(raw.marks, assignment.marks);
  }
  if (raw.feedback !== undefined) set.feedback = readFeedback(raw.feedback);
  if (raw.memberMarks !== undefined && submission.groupId) {
    const members = new Set((await groupMembers().find({ groupId: submission.groupId }).project({ email: 1 }).toArray()).map((member) => member.email)
      .concat((submission.members || []).map((member) => member.email)));
    set.memberMarks = (Array.isArray(raw.memberMarks) ? raw.memberMarks : [])
      .map((entry) => ({ email: normalizeEmail(entry?.email), marks: assignment.marks === null ? null : readGivenMarks(entry?.marks, assignment.marks), note: readFeedback(entry?.note).slice(0, 1000) }))
      .filter((entry) => members.has(entry.email) && (entry.marks !== null || entry.note));
  }
  if (set.marks !== undefined || set.feedback !== undefined || set.memberMarks !== undefined) set.markedAt = now();
  if (raw.returned === true) {
    set.status = 'returned';
    set.returnedAt = submission.returnedAt || now();
  } else if (raw.returned === false) {
    set.status = 'submitted';
    set.returnedAt = null;
  }
  await submissions().updateOne({ id: submission.id, status: { $in: ['submitted', 'returned'] } }, { $set: set });
  return handInForTeacher(req, assignment.code, submission.id);
}

/** A file in a hand-in, for its teacher. */
export async function handInFileForTeacher(req, code, submissionId, fileId) {
  const assignment = await requireOwnedAssignment(req, code);
  const submission = await submissions().findOne({ assignmentCode: assignment.code, id: String(submissionId || '') }, { projection: { files: 1 } });
  const file = (submission?.files || []).find((entry) => entry.id === String(fileId));
  if (!file) throw new PublicTestError(404, 'This file is no longer in the hand-in.');
  return { file, stream: submissionFiles().openDownloadStream(new ObjectId(file.id)) };
}

const folderSafe = (value) => String(value || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'student';

/**
 * Every file handed in, for one download: a folder per student (SAP ID and
 * name) or group, the files as they were named. Work not handed in is left
 * out. The files are sent one after another, never all opened at once.
 */
export async function handInsArchive(req, code, archive) {
  const assignment = await requireOwnedAssignment(req, code);
  const list = await submissions().find({ assignmentCode: assignment.code, status: { $in: ['submitted', 'returned'] }, 'files.0': { $exists: true } }).toArray();
  const groups = assignment.mode === 'group'
    ? new Map((await assignmentGroups().find({ assignmentCode: assignment.code }).project({ id: 1, name: 1 }).toArray()).map((group) => [group.id, group.name]))
    : new Map();
  const people = await identities(list.map((submission) => submission.studentEmail).filter(Boolean));
  const used = new Set();
  for (const submission of list) {
    const who = submission.groupId
      ? `Group - ${groups.get(submission.groupId) || submission.groupId}`
      : [people.get(submission.studentEmail)?.sapId || submission.sapId, submission.name || people.get(submission.studentEmail)?.name || submission.studentEmail].filter(Boolean).join('_');
    let folder = folderSafe(`${who}${submission.late ? ' (late)' : ''}`);
    for (let n = 2; used.has(folder); n += 1) folder = folderSafe(`${who} ${n}`);
    used.add(folder);
    const names = new Set();
    for (const file of submission.files) {
      let name = folderSafe(file.name);
      for (let n = 2; names.has(name); n += 1) name = folderSafe(`${n} - ${file.name}`);
      names.add(name);
      await new Promise((resolve, reject) => {
        const stream = submissionFiles().openDownloadStream(new ObjectId(file.id));
        stream.once('error', reject);
        archive.once('entry', resolve);
        archive.append(stream, { name: `${folder}/${name}` });
      });
    }
  }
  return { assignment, count: list.length };
}

/* ============================================================= students */

/** What a link to an assignment opens on, before signing in too: its name, its teacher, its class. */
export async function assignmentPreview(req, code) {
  const assignment = await assignmentByCode(code);
  if (!assignment || assignment.archivedAt) throw new PublicTestError(404, NOT_FOUND);
  return {
    assignment: { code: assignment.code, title: assignment.title, ownerName: assignment.ownerName || '', classTitle: await classTitleOf(assignment.classCode) }
  };
}

/** Asking to be let into an assignment outside your classroom: in at once when it lets students in by themselves. */
export async function requestAccess(req, code) {
  const access = await studentAccess(req, code);
  if (access.admitted) return assignmentForStudent(req, code);
  if (access.person?.status === 'pending') return assignmentForStudent(req, code);
  // A classroom's assignment is for those in the class: one joins the class, not the assignment (nobody would see the request).
  if (access.assignment.classCode) throw new PublicTestError(403, 'This assignment is for a classroom. Join the classroom with its code from your teacher, then open it again.', 'CLASS_ONLY');
  const person = await personOf(req);
  const at = now();
  // Turned away or taken out before: they ask again, and the teacher decides - even where students are let in by themselves.
  const status = access.assignment.autoApprove && access.person?.status !== 'rejected' ? 'approved' : 'pending';
  await assignmentPeople().updateOne(
    { assignmentCode: access.assignment.code, email: access.email },
    {
      $set: { status, requestedAt: at, decidedAt: status === 'approved' ? at : null, name: person.name, sapId: person.sapId },
      $setOnInsert: { addedBy: 'self' }
    },
    { upsert: true }
  );
  return assignmentForStudent(req, code);
}

/** Where a student stands with their work, in one word for their lists. */
function myStatus(submission, assignment, atMs) {
  if (submission?.status === 'returned') return 'returned';
  if (submission?.status === 'submitted') return submission.late ? 'late' : 'handed_in';
  if ((submission?.files || []).length) return 'draft';
  return ['closed'].includes(assignmentState(assignment, atMs)) ? 'missed' : 'to_do';
}

/**
 * A student's assignments: those of the classes they are in, and those they
 * were let into (or asked to be) - each with where their work stands.
 */
export async function myAssignments(req) {
  const email = viewerEmail(req);
  const [memberships, people, groupRows] = await Promise.all([
    classMembers().find({ email, status: 'active' }).project({ classCode: 1 }).toArray(),
    assignmentPeople().find({ email, status: { $in: ['approved', 'pending'] } }).project({ assignmentCode: 1, status: 1 }).toArray(),
    groupMembers().find({ email }).project({ assignmentCode: 1, groupId: 1 }).toArray()
  ]);
  const classCodes = memberships.map((member) => member.classCode);
  const list = await assignments().find({
    archivedAt: null,
    $or: [...(classCodes.length ? [{ classCode: { $in: classCodes } }] : []), { code: { $in: people.map((person) => person.assignmentCode) } }]
  }).sort({ dueAt: 1 }).limit(500).toArray();
  if (!list.length) return { assignments: [] };
  const keys = list.flatMap((assignment) => {
    const group = groupRows.find((row) => row.assignmentCode === assignment.code);
    return [{ assignmentCode: assignment.code, ownerKey: group ? groupKey(group.groupId) : email }];
  });
  const [mine, titles] = await Promise.all([
    submissions().find({ $or: keys }).project({ assignmentCode: 1, ownerKey: 1, status: 1, late: 1, files: 1, marks: 1, memberMarks: 1 }).toArray(),
    classTitles(list)
  ]);
  const atMs = Date.now();
  return {
    assignments: list.map((assignment) => {
      const inClass = assignment.classCode && classCodes.includes(assignment.classCode);
      const person = people.find((entry) => entry.assignmentCode === assignment.code);
      const submission = mine.find((entry) => entry.assignmentCode === assignment.code);
      const own = (submission?.memberMarks || []).find((entry) => entry.email === email);
      return {
        code: assignment.code,
        title: assignment.title,
        classCode: assignment.classCode || null,
        classTitle: titles.get(assignment.classCode) || null,
        opensAt: iso(assignment.opensAt),
        dueAt: iso(assignment.dueAt),
        closesAt: iso(assignment.closesAt),
        lateMode: assignment.lateMode,
        mode: assignment.mode,
        classWork: Boolean(assignment.classWork),
        marksOutOf: assignment.marks ?? null,
        state: assignmentState(assignment, atMs),
        waiting: !inClass && person?.status === 'pending',
        mine: {
          status: myStatus(submission, assignment, atMs),
          files: (submission?.files || []).length,
          marks: submission?.status === 'returned' ? (own?.marks ?? submission.marks ?? null) : null
        }
      };
    })
  };
}

/** An assignment from inside, for a student: the brief, their (or their group's) work, and their group. */
export async function assignmentForStudent(req, code) {
  const access = await studentAccess(req, code);
  const { assignment, email } = access;
  const classTitle = await classTitleOf(assignment.classCode);
  if (!access.admitted) {
    return {
      assignment: { code: assignment.code, title: assignment.title, ownerName: assignment.ownerName || '', classTitle },
      access: { admitted: false, status: access.person?.status || null, classOnly: Boolean(assignment.classCode) }
    };
  }
  const entry = assignment.mode === 'group' ? await groupOfStudent(assignment, email) : null;
  const owner = entry ? { groupId: entry.group.id } : { email };
  const submission = assignment.mode === 'group' && !entry ? null : await findSubmission(assignment, owner);
  const isAdmin = Boolean(entry) && entry.group.leaderEmail === email;
  // The admin sees who is asking to join; a student in no group sees where their own request stands.
  const [asking, myRequest] = assignment.mode !== 'group' ? [[], null] : await Promise.all([
    isAdmin ? groupRequests().find({ assignmentCode: assignment.code, groupId: entry.group.id, status: 'pending' }).sort({ requestedAt: 1 }).limit(100).toArray() : [],
    entry ? null : groupRequests().findOne({ assignmentCode: assignment.code, email })
  ]);
  return {
    assignment: studentAssignmentView(assignment, { classTitle }),
    access: { admitted: true, via: access.via },
    submission: studentSubmissionView(submission, email),
    group: entry ? {
      id: entry.group.id,
      name: entry.group.name,
      description: entry.group.description || '',
      status: entry.group.status,
      frozen: groupFrozen(entry.group),
      entryOpen: entry.group.entryOpen !== false,
      membersVisible: entry.group.membersVisible !== false,
      note: entry.group.note || '',
      leaderEmail: entry.group.leaderEmail,
      isLeader: isAdmin,
      ready: isReady(assignment, entry),
      createdBy: entry.group.createdBy,
      members: entry.members.map((member) => ({ email: member.email, name: member.name, isMe: member.email === email })),
      requests: asking.map((request) => ({ email: request.email, name: request.name || request.email, sapId: request.sapId || null, at: iso(request.requestedAt) }))
    } : null,
    joinRequest: myRequest ? { groupId: myRequest.groupId, groupName: myRequest.groupName || 'a group', status: myRequest.status } : null,
    me: email,
    locationExcepted: (assignment.locationExceptions || []).includes(email)
  };
}

/**
 * Whose work a student is working on, and whether they may change it now:
 * their own, or - in groups - their group's, once it may work (approved, or
 * big enough where no approval is needed).
 */
async function workOf(req, code, { atMs = Date.now() } = {}) {
  const access = await requireAdmitted(req, code);
  const { assignment, email } = access;
  if (!takesHandIns(assignment, atMs)) {
    const state = assignmentState(assignment, atMs);
    throw new PublicTestError(403, state === 'scheduled' ? 'This assignment is not open yet.' : 'This assignment is no longer taking work.');
  }
  if (assignment.mode !== 'group') {
    const person = await personOf(req);
    return { assignment, email, owner: { email, name: person.name, sapId: person.sapId }, person, entry: null };
  }
  const entry = await groupOfStudent(assignment, email);
  if (!entry) throw new PublicTestError(403, 'Create a group or join one first.');
  if (!isReady(assignment, entry)) {
    throw new PublicTestError(403, entry.group.status === 'pending'
      ? 'Your teacher has to approve your group before it can upload work.'
      : 'Your group admin has to freeze your group before it can upload work.');
  }
  const person = await personOf(req);
  return { assignment, email, owner: { groupId: entry.group.id, name: entry.group.name }, person, entry };
}

const handedInWords = (assignment) => (assignment.mode === 'group'
  ? 'Your group\'s work is handed in. Your group admin can take it back to change it.'
  : 'Your work is handed in. Take it back to change it.');

const usedBytes = (files = []) => files.reduce((sum, file) => sum + (file.bytes || 0), 0);
const mbWords = (bytes) => `${Math.max(0, bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
const tooManyFiles = () => new PublicTestError(409, `This work already has ${MAX_HANDIN_FILES} files. Remove one to add another.`);
/** The space is used up, or what is left is less than this file. */
const noRoom = (spaceMB, leftBytes) => new PublicTestError(413, leftBytes > 0
  ? `This file does not fit: ${mbWords(leftBytes)} of the ${spaceMB} MB space is left. Remove a file to make room.`
  : `The ${spaceMB} MB space is full. Remove a file to make room.`);

/**
 * One file into a student's (or group's) hand-in, as the request's body.
 * Any number of files go in until the hand-in's space is full: what is left
 * caps the file as it streams in, and the database takes it only if it still
 * fits - so two group members sending at once cannot overfill it.
 * `uploadId` is the browser's own name for this file: sent again after a
 * dropped connection, it is the same file, never a second copy. An upload
 * that began before hand-ins closed may finish after.
 */
export async function uploadHandInFile(req, code, uploadId) {
  if (!UPLOAD_ID.test(String(uploadId || ''))) throw new PublicTestError(400, 'This upload has no name. Reload the page and try again.');
  const startedAt = now();
  const work = await workOf(req, code, { atMs: madeAtOf(req, startedAt).getTime() });
  const { assignment, email, owner, person } = work;
  let submission = await ensureSubmission(assignment, owner);
  const already = (submission.files || []).find((file) => file.uploadId === uploadId);
  if (already) return { file: fileView(already), duplicate: true, ...(await assignmentForStudent(req, assignment.code)) };
  if (submission.status !== 'draft') throw new PublicTestError(409, handedInWords(assignment));
  if ((submission.done || []).includes(email)) throw new PublicTestError(409, 'You pressed Done. Undo it to change your files.');
  if ((submission.files || []).length >= MAX_HANDIN_FILES) throw tooManyFiles();
  const spaceMB = spaceMBOf(assignment);
  const space = spaceMB * MB;
  const left = space - usedBytes(submission.files);
  if (left <= 0) throw noRoom(spaceMB, 0);
  const name = fileNameOf(req);
  let stored;
  try {
    stored = await receiveIntoBucket(req, submissionFiles(), {
      filename: name,
      metadata: { assignmentCode: assignment.code, submissionId: submission.id, uploadId, uploadedBy: email, attached: false },
      maxBytes: left
    });
  } catch (error) {
    if (error.status === 413) throw noRoom(spaceMB, left);
    throw error;
  }
  const detected = fileTypeOf({ declared: declaredType(req), name, head: stored.head, tail: stored.tail, size: stored.bytes, kinds: assignment.accept });
  if (!detected.type) {
    await removeFromBucket(submissionFiles(), stored.id);
    throw new PublicTestError(415, refusalOf(detected.problem, assignment.accept));
  }
  const file = {
    id: String(stored.id), uploadId, name, type: detected.type, bytes: stored.bytes, sha256: stored.sha256,
    uploadedBy: email, uploaderName: person.name, uploadedAt: now(), startedAt
  };
  const result = await submissions().updateOne(
    {
      id: submission.id, status: 'draft', 'files.uploadId': { $ne: uploadId }, [`files.${MAX_HANDIN_FILES - 1}`]: { $exists: false },
      // Still fits beside whatever went in while it was on its way.
      $expr: { $lte: [{ $add: [{ $sum: '$files.bytes' }, file.bytes] }, space] },
      ...(assignment.mode === 'group' ? { done: { $ne: email } } : {})
    },
    { $push: { files: file }, $set: { updatedAt: now() } }
  );
  if (!result.modifiedCount) {
    await removeFromBucket(submissionFiles(), stored.id);
    submission = await submissions().findOne({ id: submission.id });
    const same = (submission?.files || []).find((entry) => entry.uploadId === uploadId);
    if (same) return { file: fileView(same), duplicate: true, ...(await assignmentForStudent(req, assignment.code)) };
    if (submission?.status !== 'draft') throw new PublicTestError(409, handedInWords(assignment));
    if ((submission?.done || []).includes(email)) throw new PublicTestError(409, 'You pressed Done. Undo it to change your files.');
    if ((submission?.files || []).length >= MAX_HANDIN_FILES) throw tooManyFiles();
    throw noRoom(spaceMB, space - usedBytes(submission?.files));
  }
  await bucketFiles('submissionFiles').updateOne({ _id: stored.id }, { $set: { 'metadata.attached': true } });
  return { file: fileView(file), duplicate: false, ...(await assignmentForStudent(req, assignment.code)) };
}

/** Taking a file out before handing in: your own - or, as a group's admin, anyone's. */
export async function removeHandInFile(req, code, fileId) {
  const { assignment, email, owner, entry } = await workOf(req, code);
  const submission = await findSubmission(assignment, owner);
  const file = (submission?.files || []).find((item) => item.id === String(fileId));
  if (!file) throw new PublicTestError(404, 'This file is no longer in the work.');
  if (submission.status !== 'draft') throw new PublicTestError(409, handedInWords(assignment));
  const leader = entry && entry.group.leaderEmail === email;
  if (entry && file.uploadedBy !== email && !leader) throw new PublicTestError(403, 'Only the person who added a file, or your group admin, can take it out.');
  if (entry && (submission.done || []).includes(file.uploadedBy) && !leader) throw new PublicTestError(409, 'You pressed Done. Undo it to change your files.');
  const result = await submissions().updateOne({ id: submission.id, status: 'draft' }, { $pull: { files: { id: file.id } }, $set: { updatedAt: now() } });
  if (!result.modifiedCount) throw new PublicTestError(409, handedInWords(assignment));
  await removeFromBucket(submissionFiles(), new ObjectId(file.id));
  return assignmentForStudent(req, assignment.code);
}

/** A group member's own part: Done (their files are kept as they are), or not done yet. */
export async function setDone(req, code, raw = {}) {
  const { assignment, email, owner } = await workOf(req, code);
  if (assignment.mode !== 'group') throw new PublicTestError(400, 'Done is for work in groups.');
  const submission = await ensureSubmission(assignment, owner);
  const result = await submissions().updateOne(
    { id: submission.id, status: 'draft' },
    raw.done === false ? { $pull: { done: email }, $set: { updatedAt: now() } } : { $addToSet: { done: email }, $set: { updatedAt: now() } }
  );
  if (!result.matchedCount) throw new PublicTestError(409, handedInWords(assignment));
  return assignmentForStudent(req, assignment.code);
}

/** Whether a student marked the class's attendance in a session taken around this class work. */
async function presentInClass(assignment, email) {
  if (!assignment.classCode) return true;
  const since = new Date((assignment.opensAt || assignment.createdAt).getTime() - ATTENDANCE_LOOKBACK_MS);
  const sessions = await attendanceSessions().find({ classCode: assignment.classCode, createdAt: { $gte: since } })
    .project({ _id: 0, 'marks.email': 1, 'marks.isGuest': 1, 'marks.status': 1 }).toArray();
  return sessions.some((session) => markedIn(session, email));
}

/**
 * Handing in: the student's own work, or - in groups - the group admin, for
 * everyone (members not done are shown to the teacher, never a reason to
 * refuse). Class work also needs the device's location within the venue
 * (a vague reading is taken and marked uncertain; one clearly away is
 * refused and kept), and, where asked, the student's attendance mark.
 */
export async function submitHandIn(req, code, raw = {}) {
  const { assignment, email, owner, entry } = await workOf(req, code);
  if (entry && entry.group.leaderEmail !== email) throw new PublicTestError(403, 'Only your group admin hands in. Press Done when your part is ready.');
  const submission = await findSubmission(assignment, owner);
  if (!submission || !(submission.files || []).length) throw new PublicTestError(400, 'Add at least one file before handing in.');
  if (submission.status !== 'draft') return assignmentForStudent(req, assignment.code);
  const at = now();
  let location = null;
  if (assignment.classWork) {
    const excepted = (assignment.locationExceptions || []).includes(email);
    const reading = judgeLocation(assignment.classWork, raw.location || {});
    const record = { at, latitude: reading.latitude, longitude: reading.longitude, accuracyMeters: reading.accuracyM, distanceMeters: reading.distanceM, result: excepted ? 'excepted' : reading.result };
    await submissions().updateOne({ id: submission.id }, { $push: { locationTries: { $each: [record], $slice: -LOCATION_TRIES_MAX } } });
    if (!excepted) {
      if (reading.result === 'none') throw new PublicTestError(400, 'Class work is handed in from the classroom: allow this page to use your location, then hand in again.', 'LOCATION_NEEDED');
      if (reading.result === 'outside') {
        throw new PublicTestError(403, `You are ${distanceWords(reading.distanceM)} from the classroom. Class work is handed in from the classroom.`, 'OUTSIDE_VENUE');
      }
      if (assignment.classWork.attendance && !(await presentInClass(assignment, email))) {
        throw new PublicTestError(403, 'Mark your attendance in this class first: class work is taken only from students marked present.', 'NOT_PRESENT');
      }
    }
    location = { result: excepted ? 'excepted' : reading.result, distanceM: reading.distanceM, accuracyM: reading.accuracyM, latitude: reading.latitude, longitude: reading.longitude, at };
  }
  const members = entry ? entry.members.map((member) => ({ email: member.email, name: member.name, sapId: member.sapId || null })) : [];
  await submissions().updateOne(
    { id: submission.id, status: 'draft', 'files.0': { $exists: true } },
    { $set: { status: 'submitted', submittedAt: at, submittedBy: email, late: isLateAt(assignment, at.getTime()), auto: false, location, members, updatedAt: at } }
  );
  return assignmentForStudent(req, assignment.code);
}

/** Taking work back to change it, while hand-ins are still taken and before the teacher has marked it. */
export async function unsubmitHandIn(req, code) {
  const { assignment, email, owner, entry } = await workOf(req, code);
  if (entry && entry.group.leaderEmail !== email) throw new PublicTestError(403, 'Only your group admin can take the work back.');
  const submission = await findSubmission(assignment, owner);
  if (!submission || submission.status === 'draft') return assignmentForStudent(req, assignment.code);
  const result = await submissions().updateOne(
    { id: submission.id, status: 'submitted', markedAt: null },
    { $set: { status: 'draft', submittedAt: null, submittedBy: null, late: false, auto: false, done: [], updatedAt: now() } }
  );
  if (!result.modifiedCount) throw new PublicTestError(409, 'Your teacher has already marked this work, so it cannot be taken back.');
  return assignmentForStudent(req, assignment.code);
}

/** A file in a student's own (or their group's) work. */
export async function myHandInFile(req, code, fileId) {
  const { assignment, email } = await requireAdmitted(req, code);
  const entry = assignment.mode === 'group' ? await groupOfStudent(assignment, email) : null;
  if (assignment.mode === 'group' && !entry) throw new PublicTestError(404, 'This file is no longer in your work.');
  const submission = await findSubmission(assignment, entry ? { groupId: entry.group.id } : { email });
  const file = (submission?.files || []).find((item) => item.id === String(fileId));
  if (!file) throw new PublicTestError(404, 'This file is no longer in your work.');
  return { file, stream: submissionFiles().openDownloadStream(new ObjectId(file.id)) };
}

/* ============================================================ scheduler */

/**
 * When an assignment stops taking work, what each student or group uploaded
 * and did not hand in is handed in for them - stamped at the closing time,
 * marked so. Once per close: an extension clears the mark (updateAssignment).
 */
export async function handInWhenClosed(atMs = Date.now()) {
  const at = new Date(atMs);
  // After the grace for uploads already on their way at the close (UPLOAD_GRACE_MS), so they are handed in too.
  const due = await assignments().find({ sweptAt: null, closesAt: { $ne: null, $lte: new Date(atMs - UPLOAD_GRACE_MS) } })
    .project({ code: 1, closesAt: 1, dueAt: 1, lateMode: 1, lateUntil: 1 }).limit(100).toArray();
  for (const assignment of due) {
    const closesAt = closesAtOf(assignment);
    await submissions().updateMany(
      { assignmentCode: assignment.code, status: 'draft', 'files.0': { $exists: true } },
      { $set: { status: 'submitted', auto: true, submittedAt: closesAt, submittedBy: null, late: closesAt.getTime() > assignment.dueAt.getTime(), updatedAt: at } }
    );
    await assignments().updateOne({ code: assignment.code, sweptAt: null }, { $set: { sweptAt: at } });
  }
  return due.length;
}

/** Whether a stored file is in a hand-in after all (services/file-sweep.js). */
export const submissionFileAttached = async (file) => Boolean(await submissions().findOne(
  { assignmentCode: file.metadata?.assignmentCode, 'files.id': String(file._id) }, { projection: { _id: 1 } }
));
