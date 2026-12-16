import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { ObjectId } from 'mongodb';
import {
  accounts, attendanceSessions, classFiles, classMaterials, classMembers, classrooms, registrations, studentProfiles, tests
} from '../db/index.js';
import { PublicTestError } from '../lib/errors.js';
import { randomId } from '../lib/crypto.js';
import { iso, now } from '../lib/time.js';
import { normalizeEmail, roleForEmail } from '../auth/portal-auth.js';
import { adminEmail, invalidateTestCache } from '../data/test-repository.js';
import { cleanText, isSapId } from '../domain/test-builder.js';
import { oneLine, tidyLines } from '../domain/rich-text.js';
import { qrSvg } from '../domain/qr-art.js';
import {
  EXPIRY_MAX_YEARS, JOIN_ALPHABET, JOIN_CODE_LENGTH, MATERIAL_TYPES, MAX_MATERIALS, MAX_MATERIAL_BYTES, archivedByExpiry, attendanceShare,
  cleanFileName, cleanLink, isClassCode, isJoinCode, materialTypeOf, normalizeJoinCode, parseMemberList, readExpiry, readShortPercent,
  sessionIsOpen, settingsOf
} from '../domain/classroom.js';

/*
 * Classrooms: the class, its people and what is shared with it (see
 * domain/classroom.js). The teacher who made a class is the only one who sees
 * it from the faculty side; a student sees a class they are in. Anyone else
 * asking about a class is told it does not exist - the same answer whether it
 * does or not.
 */

const randomCode = (length) => Array.from({ length }, () => JOIN_ALPHABET[crypto.randomInt(JOIN_ALPHABET.length)]).join('');
const NOT_FOUND = 'This classroom does not exist.';
const isDuplicateKey = (error) => error?.code === 11000;
const upper = (value) => String(value || '').trim().toUpperCase();
const classByCode = (code) => (isClassCode(upper(code)) ? classrooms().findOne({ code: upper(code) }) : null);
const ownerOf = (req) => adminEmail(req);
const viewerEmail = (req) => normalizeEmail(req.portalUser?.email);

/** A class's own page for its teacher: everything, the join code too. */
function teacherView(classroom, counts = {}) {
  return {
    code: classroom.code,
    title: classroom.title,
    description: classroom.description || '',
    ownerName: classroom.ownerName || '',
    joinCode: classroom.joinCode,
    ...settingsOf(classroom),
    archivedAt: iso(classroom.archivedAt),
    // When it expires, and whether it has: an expired class waits for its teacher to delete or keep it.
    expiresAt: iso(classroom.expiresAt),
    expired: Boolean(classroom.expiredAt),
    createdAt: iso(classroom.createdAt),
    counts: {
      active: counts.active || 0,
      pending: counts.pending || 0,
      materials: counts.materials || 0,
      quizzes: counts.quizzes || 0,
      sessions: counts.sessions || 0
    }
  };
}

/** A class as its students see it: no join code, no one else in it. */
const studentView = (classroom) => ({
  code: classroom.code,
  title: classroom.title,
  description: classroom.description || '',
  ownerName: classroom.ownerName || '',
  // What a student's page needs of the settings: whether the materials show, and where short attendance starts.
  materialsOpen: settingsOf(classroom).materialsOpen,
  shortPercent: settingsOf(classroom).shortPercent,
  archivedAt: iso(classroom.archivedAt)
});

const membershipView = (member) => (member ? {
  status: member.status,
  requestedAt: iso(member.requestedAt),
  joinedAt: iso(member.joinedAt)
} : null);

/** The faculty side of a class: only the teacher who made it. */
export async function requireOwnedClassroom(req, code) {
  const classroom = await classByCode(code);
  if (!classroom || classroom.ownerEmail !== ownerOf(req)) throw new PublicTestError(404, NOT_FOUND);
  return classroom;
}

/** Its teacher, or someone in it: who may read its material. */
async function requireClassAccess(req, code) {
  const classroom = await classByCode(code);
  if (!classroom) throw new PublicTestError(404, NOT_FOUND);
  const email = viewerEmail(req);
  if (req.portalUser?.role === 'admin' && classroom.ownerEmail === email) return { classroom, teacher: true };
  const member = await classMembers().findOne({ classCode: classroom.code, email, status: 'active' });
  if (!member) throw new PublicTestError(404, NOT_FOUND);
  return { classroom, teacher: false, member };
}

/* ------------------------------------------------- used by other services */

/** Whether this person is in the class now. */
export async function isActiveMember(classCode, email) {
  if (!classCode || !email) return false;
  return Boolean(await classMembers().findOne({ classCode, email: normalizeEmail(email), status: 'active' }, { projection: { _id: 1 } }));
}

/**
 * Whether the class's quiz lets this person in on arrival (registration-service.js):
 * they are in the class, and the class lets its students into its quizzes (Quizzes ⚙).
 */
export async function classLetsIn(classCode, email) {
  if (!classCode || !email) return false;
  const classroom = await classrooms().findOne({ code: classCode }, { projection: { quizAutoApprove: 1 } });
  return Boolean(classroom) && settingsOf(classroom).quizAutoApprove && await isActiveMember(classCode, email);
}

/** A class code the teacher may give something to: theirs, or nothing at all. Throws for anyone else's. */
export async function ownedClassCode(req, code) {
  if (code === null || code === undefined || code === '') return null;
  return (await requireOwnedClassroom(req, code)).code;
}

/** Everyone in the class now, for an attendance register (attendance-service.js). */
export async function classRosterMembers(classCode) {
  return classMembers().find({ classCode, status: 'active' }).project({ _id: 0, email: 1, name: 1, sapId: 1 }).toArray();
}

/* ------------------------------------------------------------- teacher */

const countBy = (rows) => new Map(rows.map((row) => [row._id, row.n]));
const groupCount = (match, by = '$classCode') => [{ $match: match }, { $group: { _id: by, n: { $sum: 1 } } }];

/** Counts for the teacher's classes, in four small requests whatever the number of classes. */
async function countsFor(ownerEmail, codes) {
  if (!codes.length) return new Map();
  const [members, materials, quizzes, sessions] = await Promise.all([
    classMembers().aggregate([
      { $match: { classCode: { $in: codes }, status: { $in: ['active', 'pending'] } } },
      { $group: { _id: { code: '$classCode', status: '$status' }, n: { $sum: 1 } } }
    ]).toArray(),
    classMaterials().aggregate(groupCount({ classCode: { $in: codes } })).toArray(),
    tests().aggregate(groupCount({ ownerEmail, classCode: { $in: codes }, archivedAt: null })).toArray(),
    attendanceSessions().aggregate(groupCount({ ownerEmail, classCode: { $in: codes } })).toArray()
  ]);
  const material = countBy(materials);
  const quiz = countBy(quizzes);
  const session = countBy(sessions);
  return new Map(codes.map((code) => [code, {
    active: members.find((row) => row._id.code === code && row._id.status === 'active')?.n || 0,
    pending: members.find((row) => row._id.code === code && row._id.status === 'pending')?.n || 0,
    materials: material.get(code) || 0,
    quizzes: quiz.get(code) || 0,
    sessions: session.get(code) || 0
  }]));
}

export async function listClassrooms(req) {
  const ownerEmail = ownerOf(req);
  const list = await classrooms().find({ ownerEmail }).sort({ createdAt: -1 }).toArray();
  const counts = await countsFor(ownerEmail, list.map((classroom) => classroom.code));
  return { classrooms: list.map((classroom) => teacherView(classroom, counts.get(classroom.code))) };
}

const readDescription = (value) => {
  const text = tidyLines(value || '');
  if (text.length > 1000) throw new PublicTestError(400, 'The description can be at most 1000 characters.');
  return text;
};

/** An expiry as given, or a plain refusal: a day still to come, at most EXPIRY_MAX_YEARS ahead. */
function expiryOf(value) {
  const expiresAt = readExpiry(value);
  if (expiresAt === undefined) throw new PublicTestError(400, `Choose an expiry from tomorrow up to ${EXPIRY_MAX_YEARS} years ahead.`);
  return expiresAt;
}

/** A new code no other class has. The index refuses a clash a moment later too, and the insert is tried again. */
async function freeJoinCode() {
  for (let tries = 0; tries < 20; tries += 1) {
    const joinCode = randomCode(JOIN_CODE_LENGTH);
    if (!(await classrooms().findOne({ joinCode }, { projection: { _id: 1 } }))) return joinCode;
  }
  throw new PublicTestError(503, 'A join code could not be made. Try again.');
}

export async function createClassroom(req, raw = {}) {
  const createdAt = now();
  const doc = {
    code: `CLS-${randomCode(6)}`,
    title: cleanText(raw.title, 'Class name', 2, 120),
    description: readDescription(raw.description),
    ownerEmail: ownerOf(req),
    ownerName: String(req.portalUser?.displayName || '').trim().slice(0, 120),
    joinCode: await freeJoinCode(),
    joinOpen: true,
    // Off: the teacher lets each student in, until they turn it on in Edit classroom.
    autoApprove: raw.autoApprove === true,
    archivedAt: null,
    expiresAt: raw.expiresAt === undefined ? null : expiryOf(raw.expiresAt),
    expiredAt: null,
    createdAt,
    updatedAt: createdAt
  };
  for (let tries = 0; ; tries += 1) {
    try {
      await classrooms().insertOne(doc);
      break;
    } catch (error) {
      if (!isDuplicateKey(error) || tries >= 4) throw error;
      doc.code = `CLS-${randomCode(6)}`;
      doc.joinCode = await freeJoinCode();
      delete doc._id;
    }
  }
  return { classroom: teacherView(doc) };
}

export async function classroomForTeacher(req, code) {
  const classroom = await requireOwnedClassroom(req, code);
  const counts = await countsFor(classroom.ownerEmail, [classroom.code]);
  return { classroom: teacherView(classroom, counts.get(classroom.code)) };
}

/**
 * Name, description, how students get in, its expiry, archived or not.
 * Letting students in by themselves lets those waiting in too. An expired
 * class that is kept - restored, or given a new expiry or none - comes out of
 * the archive its expiry put it in (one its teacher archived before stays),
 * and an expiry already past goes with it, or the class would expire again.
 */
export async function updateClassroom(req, code, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  const set = { updatedAt: now() };
  if (raw.title !== undefined) set.title = cleanText(raw.title, 'Class name', 2, 120);
  if (raw.description !== undefined) set.description = readDescription(raw.description);
  if (raw.joinOpen !== undefined) set.joinOpen = raw.joinOpen === true;
  if (raw.autoApprove !== undefined) set.autoApprove = raw.autoApprove === true;
  if (raw.quizAutoApprove !== undefined) set.quizAutoApprove = raw.quizAutoApprove === true;
  if (raw.materialsOpen !== undefined) set.materialsOpen = raw.materialsOpen === true;
  if (raw.shortPercent !== undefined) {
    set.shortPercent = readShortPercent(raw.shortPercent);
    if (set.shortPercent === null) throw new PublicTestError(400, 'Short attendance is a whole percentage from 50 to 100.');
  }
  if (raw.expiresAt !== undefined) set.expiresAt = expiryOf(raw.expiresAt);
  if (raw.archived !== undefined) set.archivedAt = raw.archived === true ? classroom.archivedAt || now() : null;
  const kept = raw.archived === false || raw.expiresAt !== undefined;
  if (kept && classroom.expiredAt) {
    set.expiredAt = null;
    if (raw.archived === undefined && archivedByExpiry(classroom)) set.archivedAt = null;
  }
  if (kept && set.expiresAt === undefined && classroom.expiresAt && classroom.expiresAt <= now()) set.expiresAt = null;
  await classrooms().updateOne({ code: classroom.code }, { $set: set });
  if (set.autoApprove === true && classroom.autoApprove === false) {
    const at = now();
    await classMembers().updateMany({ classCode: classroom.code, status: 'pending' }, { $set: { status: 'active', decidedAt: at, joinedAt: at } });
  }
  return classroomForTeacher(req, classroom.code);
}

/** A new join code: the old one, its link and its QR stop working at once. Those already in stay in. */
export async function newJoinCode(req, code) {
  const classroom = await requireOwnedClassroom(req, code);
  for (let tries = 0; ; tries += 1) {
    try {
      await classrooms().updateOne({ code: classroom.code }, { $set: { joinCode: await freeJoinCode(), updatedAt: now() } });
      break;
    } catch (error) {
      if (!isDuplicateKey(error) || tries >= 4) throw error;
    }
  }
  return classroomForTeacher(req, classroom.code);
}

/**
 * Deleting a class: its people and material go with it. Its quizzes and
 * attendance sessions stay, with their papers and marks - no longer in a class.
 */
export async function deleteClassroom(req, code) {
  const classroom = await requireOwnedClassroom(req, code);
  const files = await classMaterials().find({ classCode: classroom.code, 'file.id': { $exists: true } }).project({ 'file.id': 1 }).toArray();
  await Promise.all(files.map((material) => removeStoredFile(material.file.id)));
  const quizzes = await tests().find({ ownerEmail: classroom.ownerEmail, classCode: classroom.code }).project({ code: 1 }).toArray();
  await Promise.all([
    classMaterials().deleteMany({ classCode: classroom.code }),
    classMembers().deleteMany({ classCode: classroom.code }),
    tests().updateMany({ ownerEmail: classroom.ownerEmail, classCode: classroom.code }, { $unset: { classCode: '' } }),
    attendanceSessions().updateMany({ ownerEmail: classroom.ownerEmail, classCode: classroom.code }, { $unset: { classCode: '' } })
  ]);
  await Promise.all(quizzes.map((quiz) => invalidateTestCache(quiz.code)));
  await classrooms().deleteOne({ code: classroom.code });
  return { deleted: classroom.code };
}

export async function classroomQrSvg(req, code, joinUrlOf) {
  const classroom = await requireOwnedClassroom(req, code);
  return qrSvg(QRCode.create(joinUrlOf(classroom.joinCode), { errorCorrectionLevel: 'M' }).modules, 320);
}

/* ---------------------------------------------------------------- people */

const memberRow = (member, extra = {}) => ({
  email: member.email,
  name: member.name || member.email,
  sapId: member.sapId || null,
  status: member.status,
  addedBy: member.addedBy || 'self',
  requestedAt: iso(member.requestedAt),
  joinedAt: iso(member.joinedAt),
  removedAt: iso(member.removedAt),
  removedBy: member.removedBy || null,
  ...extra
});

/**
 * Everyone who has been in the class or asked to be, with how each is doing
 * in it: their attendance share across its sessions and how many of its
 * quizzes they handed in.
 */
export async function membersForTeacher(req, code) {
  const classroom = await requireOwnedClassroom(req, code);
  const members = await classMembers().find({ classCode: classroom.code }).sort({ name: 1, email: 1 }).toArray();
  const [sessions, quizzes] = await Promise.all([
    attendanceSessions().find({ ownerEmail: classroom.ownerEmail, classCode: classroom.code })
      .project({ _id: 0, code: 1, 'rounds.closedAt': 1, 'marks.email': 1, 'marks.isGuest': 1, 'marks.status': 1 }).toArray(),
    tests().find({ ownerEmail: classroom.ownerEmail, classCode: classroom.code, archivedAt: null }).project({ _id: 0, code: 1 }).toArray()
  ]);
  const quizCodes = quizzes.map((quiz) => quiz.code);
  const papers = quizCodes.length && members.length
    ? await registrations().find({ testCode: { $in: quizCodes }, collegeEmail: { $in: members.map((member) => member.email) }, 'attempt.status': 'submitted' })
      .project({ _id: 0, collegeEmail: 1 }).toArray()
    : [];
  const handedIn = new Map();
  for (const paper of papers) handedIn.set(paper.collegeEmail, (handedIn.get(paper.collegeEmail) || 0) + 1);
  return {
    members: members.map((member) => memberRow(member, {
      attendance: attendanceShare(sessions, member.email),
      quizzesDone: handedIn.get(member.email) || 0
    })),
    // A session still open counts for each student only once they mark it (attendanceShare).
    totals: { sessions: sessions.length, openSessions: sessions.filter(sessionIsOpen).length, quizzes: quizCodes.length }
  };
}

const MEMBER_ACTIONS = {
  approve: { from: ['pending'], set: (at) => ({ status: 'active', decidedAt: at, joinedAt: at, removedAt: null, removedBy: null }) },
  reject: { from: ['pending'], set: (at) => ({ status: 'removed', decidedAt: at, removedAt: at, removedBy: 'teacher' }) },
  remove: { from: ['active', 'pending'], set: (at) => ({ status: 'removed', removedAt: at, removedBy: 'teacher' }) },
  restore: { from: ['removed'], set: (at) => ({ status: 'active', joinedAt: at, removedAt: null, removedBy: null }) }
};

/** Letting in, turning away, taking out or bringing back - one person or several at once. */
export async function decideMembers(req, code, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  const action = MEMBER_ACTIONS[raw.action];
  if (!action) throw new PublicTestError(400, 'Choose approve, reject, remove or restore.');
  const emails = [...new Set((Array.isArray(raw.emails) ? raw.emails : []).map(normalizeEmail).filter(Boolean))].slice(0, 1000);
  if (!emails.length) throw new PublicTestError(400, 'Choose at least one student.');
  const result = await classMembers().updateMany(
    { classCode: classroom.code, email: { $in: emails }, status: { $in: action.from } },
    { $set: action.set(now()) }
  );
  return { changed: result.modifiedCount, ...(await membersForTeacher(req, classroom.code)) };
}

/** The name a person goes by: their account's, else their profile's, else their email before the @. */
async function namesFor(emails) {
  if (!emails.length) return new Map();
  const [found, profiles] = await Promise.all([
    accounts().find({ _id: { $in: emails } }).project({ displayName: 1 }).toArray(),
    studentProfiles().find({ email: { $in: emails } }).project({ email: 1, sapId: 1, displayName: 1 }).toArray()
  ]);
  return new Map(emails.map((email) => {
    const account = found.find((entry) => entry._id === email);
    const profile = profiles.find((entry) => entry.email === email);
    return [email, {
      name: String(account?.displayName || profile?.displayName || email.split('@')[0]).slice(0, 120),
      sapId: isSapId(profile?.sapId) ? profile.sapId : null
    }];
  }));
}

/**
 * The teacher adds people from a pasted list of college emails and SAP IDs.
 * They are in the class at once - a student with no account yet finds it
 * there when they sign up. A SAP ID nobody has given yet, an address that is
 * not a student's, and anything unreadable come back named, never guessed.
 */
export async function addMembers(req, code, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  const { emails, sapIds, unreadable } = parseMemberList(raw.text);
  if (!emails.length && !sapIds.length) {
    throw new PublicTestError(400, unreadable.length ? 'Nothing in the list is a college email or a 9-digit SAP ID.' : 'Paste at least one college email or SAP ID.');
  }
  const bySap = sapIds.length ? await studentProfiles().find({ sapId: { $in: sapIds } }).project({ email: 1, sapId: 1 }).toArray() : [];
  const notFound = sapIds.filter((sapId) => !bySap.some((profile) => profile.sapId === sapId));
  const notStudents = emails.filter((email) => roleForEmail(email) !== 'student');
  const wanted = [...new Set([...emails.filter((email) => roleForEmail(email) === 'student'), ...bySap.map((profile) => normalizeEmail(profile.email))])];
  const existing = wanted.length ? await classMembers().find({ classCode: classroom.code, email: { $in: wanted } }).toArray() : [];
  const already = existing.filter((member) => member.status === 'active').map((member) => member.email);
  const toAdd = wanted.filter((email) => !already.includes(email));
  const names = await namesFor(toAdd);
  const at = now();
  if (toAdd.length) {
    await classMembers().bulkWrite(toAdd.map((email) => ({
      updateOne: {
        filter: { classCode: classroom.code, email },
        update: {
          $set: { status: 'active', decidedAt: at, joinedAt: at, removedAt: null, removedBy: null },
          $setOnInsert: { name: names.get(email).name, sapId: names.get(email).sapId, requestedAt: at, addedBy: 'teacher' }
        },
        upsert: true
      }
    })), { ordered: false });
  }
  return { added: toAdd.length, already: already.length, notFound, notStudents, unreadable, ...(await membersForTeacher(req, classroom.code)) };
}

/* ------------------------------------------------- quizzes and attendance */

/** Gives the teacher's quizzes to the class (one class each: a quiz in another class moves here). */
export async function linkQuizzes(req, code, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  const codes = [...new Set((Array.isArray(raw.codes) ? raw.codes : []).map(upper).filter(Boolean))].slice(0, 200);
  if (!codes.length) throw new PublicTestError(400, 'Choose at least one quiz.');
  const owned = await tests().find({ ownerEmail: classroom.ownerEmail, code: { $in: codes } }).project({ code: 1 }).toArray();
  if (owned.length !== codes.length) throw new PublicTestError(404, 'One of those quizzes does not exist.');
  await tests().updateMany({ ownerEmail: classroom.ownerEmail, code: { $in: codes } }, { $set: { classCode: classroom.code } });
  await Promise.all(codes.map((quiz) => invalidateTestCache(quiz)));
  return { linked: codes.length };
}

export async function unlinkQuiz(req, code, quizCode) {
  const classroom = await requireOwnedClassroom(req, code);
  const result = await tests().updateOne({ ownerEmail: classroom.ownerEmail, code: upper(quizCode), classCode: classroom.code }, { $unset: { classCode: '' } });
  if (!result.matchedCount) throw new PublicTestError(404, 'That quiz is not in this classroom.');
  await invalidateTestCache(upper(quizCode));
  return { unlinked: upper(quizCode) };
}

/** Gives earlier attendance sessions to the class: they count in its students' attendance. */
export async function linkSessions(req, code, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  const codes = [...new Set((Array.isArray(raw.codes) ? raw.codes : []).map(upper).filter(Boolean))].slice(0, 500);
  if (!codes.length) throw new PublicTestError(400, 'Choose at least one session.');
  const result = await attendanceSessions().updateMany({ ownerEmail: classroom.ownerEmail, code: { $in: codes } }, { $set: { classCode: classroom.code } });
  if (result.matchedCount !== codes.length) throw new PublicTestError(404, 'One of those sessions does not exist.');
  return { linked: codes.length };
}

export async function unlinkSession(req, code, sessionCode) {
  const classroom = await requireOwnedClassroom(req, code);
  const result = await attendanceSessions().updateOne({ ownerEmail: classroom.ownerEmail, code: upper(sessionCode), classCode: classroom.code }, { $unset: { classCode: '' } });
  if (!result.matchedCount) throw new PublicTestError(404, 'That session is not in this classroom.');
  return { unlinked: upper(sessionCode) };
}

/* -------------------------------------------------------------- students */

const requireStudentAccount = (req) => {
  if (req.portalUser?.role !== 'student' || roleForEmail(viewerEmail(req)) !== 'student') {
    throw new PublicTestError(403, 'Classrooms are joined with a student college account.');
  }
};

/** The student's classes: those they are in, and those still waiting for the teacher. */
export async function myClassrooms(req) {
  const email = viewerEmail(req);
  const memberships = await classMembers().find({ email, status: { $in: ['active', 'pending'] } }).toArray();
  if (!memberships.length) return { classrooms: [] };
  const codes = memberships.map((member) => member.classCode);
  const active = memberships.filter((member) => member.status === 'active').map((member) => member.classCode);
  const [list, materials, quizzes] = await Promise.all([
    classrooms().find({ code: { $in: codes } }).toArray(),
    active.length ? classMaterials().aggregate(groupCount({ classCode: { $in: active } })).toArray() : [],
    active.length ? tests().aggregate(groupCount({ classCode: { $in: active }, archivedAt: null, isClosed: { $ne: true } })).toArray() : []
  ]);
  const material = countBy(materials);
  const open = countBy(quizzes);
  return {
    classrooms: list
      .map((classroom) => {
        const member = memberships.find((entry) => entry.classCode === classroom.code);
        const isIn = member.status === 'active';
        return {
          ...studentView(classroom),
          membership: membershipView(member),
          counts: {
            materials: isIn && settingsOf(classroom).materialsOpen ? material.get(classroom.code) || 0 : 0,
            openQuizzes: isIn ? open.get(classroom.code) || 0 : 0
          }
        };
      })
      .sort((a, b) => String(b.membership.joinedAt || b.membership.requestedAt).localeCompare(String(a.membership.joinedAt || a.membership.requestedAt)))
  };
}

async function classByJoinCode(raw) {
  const joinCode = normalizeJoinCode(raw);
  const classroom = isJoinCode(joinCode) ? await classrooms().findOne({ joinCode }) : null;
  if (!classroom) throw new PublicTestError(404, 'No classroom has this code. Check it with your teacher.');
  return classroom;
}

/** What a join link opens on: the class's name and teacher, and where this person stands in it. */
export async function joinPreview(req, raw) {
  const classroom = await classByJoinCode(raw);
  const email = viewerEmail(req);
  const member = email ? await classMembers().findOne({ classCode: classroom.code, email }) : null;
  return {
    classroom: { code: classroom.code, title: classroom.title, ownerName: classroom.ownerName || '' },
    open: classroom.joinOpen !== false && !classroom.archivedAt,
    isOwner: Boolean(email && classroom.ownerEmail === email),
    membership: membershipView(member)
  };
}

/**
 * A student joins with the code. In at once when the class lets students in
 * by themselves - unless the teacher took them out before: then they ask
 * again, and the teacher decides.
 */
export async function joinClassroom(req, raw) {
  requireStudentAccount(req);
  const classroom = await classByJoinCode(raw);
  const email = viewerEmail(req);
  const member = await classMembers().findOne({ classCode: classroom.code, email });
  if (member && member.status !== 'removed') return { classroom: studentView(classroom), membership: membershipView(member) };
  if (classroom.joinOpen === false || classroom.archivedAt) throw new PublicTestError(403, 'This classroom is not taking new students. Ask your teacher.');
  const at = now();
  const status = classroom.autoApprove !== false && member?.removedBy !== 'teacher' ? 'active' : 'pending';
  const profile = await studentProfiles().findOne({ email }, { projection: { sapId: 1 } });
  await classMembers().updateOne(
    { classCode: classroom.code, email },
    {
      $set: {
        status, requestedAt: at, joinedAt: status === 'active' ? at : null, decidedAt: status === 'active' ? at : null,
        removedAt: null, removedBy: null, name: String(req.portalUser?.displayName || email.split('@')[0]).slice(0, 120),
        sapId: isSapId(profile?.sapId) ? profile.sapId : null
      },
      $setOnInsert: { addedBy: 'self' }
    },
    { upsert: true }
  );
  return { classroom: studentView(classroom), membership: membershipView(await classMembers().findOne({ classCode: classroom.code, email })) };
}

/** Leaving a class (or a request to join it): its material and quizzes are no longer theirs to open. */
export async function leaveClassroom(req, code) {
  const classroom = await classByCode(code);
  const email = viewerEmail(req);
  const result = classroom
    ? await classMembers().updateOne({ classCode: classroom.code, email, status: { $in: ['active', 'pending'] } }, { $set: { status: 'removed', removedAt: now(), removedBy: 'self' } })
    : { matchedCount: 0 };
  if (!result.matchedCount) throw new PublicTestError(404, NOT_FOUND);
  return { left: classroom.code };
}

/** Where a class's quiz stands: still to start, running, or over. */
const quizState = (test) => (test.isClosed ? 'closed' : test.isStarted ? 'live' : 'upcoming');

/**
 * A class from inside, for a student in it: its quizzes with where they stand
 * on each, and their own attendance in its sessions - theirs only. A request
 * still waiting shows the class's name and nothing of it.
 */
export async function classroomForStudent(req, code) {
  const classroom = await classByCode(code);
  const email = viewerEmail(req);
  const member = classroom ? await classMembers().findOne({ classCode: classroom.code, email }) : null;
  if (!member || member.status === 'removed') throw new PublicTestError(404, NOT_FOUND);
  if (member.status !== 'active') return { classroom: studentView(classroom), membership: membershipView(member), quizzes: [], attendance: null };
  const [quizzes, sessions] = await Promise.all([
    tests().find({ classCode: classroom.code, archivedAt: null })
      .project({ _id: 0, code: 1, title: 1, isStarted: 1, isClosed: 1, startMode: 1, opensAt: 1, endsAt: 1, endMode: 1, durationMinutes: 1, untimed: 1, startedAt: 1, closedAt: 1, createdAt: 1 })
      .sort({ createdAt: -1 }).toArray(),
    attendanceSessions().find({ classCode: classroom.code })
      .project({ _id: 0, code: 1, title: 1, createdAt: 1, rounds: 1, 'marks.email': 1, 'marks.isGuest': 1, 'marks.status': 1 })
      .sort({ createdAt: -1 }).toArray()
  ]);
  const papers = quizzes.length
    ? await registrations().find({ testCode: { $in: quizzes.map((quiz) => quiz.code) }, collegeEmail: email })
      .project({ _id: 0, testCode: 1, status: 1, 'attempt.status': 1 }).toArray()
    : [];
  const markOf = (session) => (session.marks || []).find((mark) => !mark.isGuest && String(mark.email || '').toLowerCase() === email);
  return {
    classroom: studentView(classroom),
    membership: membershipView(member),
    quizzes: quizzes.map((quiz) => {
      const paper = papers.find((entry) => entry.testCode === quiz.code);
      return {
        code: quiz.code,
        title: quiz.title,
        state: quizState(quiz),
        opensAt: quiz.startMode === 'scheduled' ? iso(quiz.opensAt) : null,
        endsAt: quiz.endMode !== 'each' && !quiz.untimed ? iso(quiz.endsAt) : null,
        durationMinutes: quiz.durationMinutes ?? null,
        startedAt: iso(quiz.startedAt),
        closedAt: iso(quiz.closedAt),
        mine: paper ? { status: paper.status, attempt: paper.attempt?.status || null } : null
      };
    }),
    attendance: {
      ...attendanceShare(sessions, email),
      sessions: sessions.map((session) => {
        const mark = markOf(session);
        const open = sessionIsOpen(session);
        const marked = mark && mark.status !== 'rejected';
        return {
          code: session.code,
          title: session.title,
          createdAt: iso(session.createdAt),
          isOpen: open,
          // Still open and not marked: not absent yet.
          status: marked ? mark.status : open ? 'open' : 'absent'
        };
      })
    }
  };
}

/* -------------------------------------------------------------- material */

const MATERIAL_TITLE = { min: 2, max: 160 };
const readTopic = (value) => oneLine(value || '').trim().slice(0, 60);
const readTitle = (value) => cleanText(oneLine(value || '').trim(), 'Title', MATERIAL_TITLE.min, MATERIAL_TITLE.max);
const readNote = (value) => {
  const text = tidyLines(value || '');
  if (!text) throw new PublicTestError(400, 'Write the note.');
  if (text.length > 20000) throw new PublicTestError(400, 'A note can be at most 20000 characters. Share a longer one as a file.');
  return text;
};
const readDetails = (value) => {
  const text = tidyLines(value || '');
  if (text.length > 2000) throw new PublicTestError(400, 'The description can be at most 2000 characters.');
  return text;
};

function materialView(material) {
  const type = material.file ? MATERIAL_TYPES[material.file.contentType] : null;
  return {
    id: material.id,
    kind: material.kind,
    title: material.title,
    topic: material.topic || '',
    body: material.body || '',
    url: material.url || null,
    file: material.file ? {
      name: material.file.name, bytes: material.file.bytes, contentType: material.file.contentType,
      label: type?.label || 'File', inline: Boolean(type?.inline)
    } : null,
    pinned: Boolean(material.pinned),
    createdAt: iso(material.createdAt),
    updatedAt: iso(material.updatedAt || material.createdAt)
  };
}

/**
 * Everything shared with the class, pinned first, then newest first. Its
 * teacher, or someone in it - unless the teacher has hidden the materials
 * (Materials ⚙): then a student gets none, and is told so.
 */
export async function listMaterials(req, code) {
  const { classroom, teacher } = await requireClassAccess(req, code);
  if (!teacher && !settingsOf(classroom).materialsOpen) return { materials: [], teacher, hidden: true };
  const list = await classMaterials().find({ classCode: classroom.code }).sort({ pinned: -1, createdAt: -1 }).toArray();
  return { materials: list.map(materialView), teacher, hidden: false };
}

async function roomForMore(classCode) {
  if (await classMaterials().countDocuments({ classCode }) >= MAX_MATERIALS) {
    throw new PublicTestError(409, `A classroom holds at most ${MAX_MATERIALS} items. Remove some old ones first.`);
  }
}

/** A note written here, or a link to something elsewhere. Files come through uploadMaterial. */
export async function createMaterial(req, code, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  if (!['note', 'link'].includes(raw.kind)) throw new PublicTestError(400, 'Choose a note or a link.');
  await roomForMore(classroom.code);
  const at = now();
  const doc = {
    classCode: classroom.code,
    id: randomId(12),
    kind: raw.kind,
    title: readTitle(raw.title),
    topic: readTopic(raw.topic),
    body: raw.kind === 'note' ? readNote(raw.body) : readDetails(raw.body),
    pinned: raw.pinned === true,
    ownerEmail: classroom.ownerEmail,
    createdAt: at,
    updatedAt: at
  };
  if (raw.kind === 'link') {
    doc.url = cleanLink(raw.url);
    if (!doc.url) throw new PublicTestError(400, 'Give a web address that starts with http:// or https://.');
  }
  await classMaterials().insertOne(doc);
  return { material: materialView(doc) };
}

const storeFile = (name, data, metadata) => new Promise((resolve, reject) => {
  const upload = classFiles().openUploadStream(name, { metadata });
  upload.once('finish', () => resolve(upload.id));
  upload.once('error', reject);
  upload.end(data);
});

async function removeStoredFile(id) {
  try {
    await classFiles().delete(new ObjectId(String(id)));
  } catch (error) {
    // Already gone is what was wanted.
    if (!/FileNotFound|not found/i.test(String(error?.message || ''))) throw error;
  }
}

const SHAREABLE = 'Share a PDF, Word, PowerPoint or Excel file, a picture, a text file or a ZIP.';

/**
 * A file for the class: its bytes as the body, its name, title and topic in
 * the address. Refused unless it really is one of the kinds a class shares
 * (domain/classroom.js MATERIAL_TYPES) and within MAX_MATERIAL_BYTES.
 */
export async function uploadMaterial(req, code, body, raw = {}) {
  const classroom = await requireOwnedClassroom(req, code);
  const data = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
  if (!data.length) throw new PublicTestError(400, 'The file was empty.');
  if (data.length > MAX_MATERIAL_BYTES) throw new PublicTestError(413, `A file can be at most ${Math.round(MAX_MATERIAL_BYTES / 1024 / 1024)} MB.`);
  const name = cleanFileName(raw.name);
  const contentType = materialTypeOf(req.headers['content-type'], name, data);
  if (!contentType) throw new PublicTestError(415, `This kind of file cannot be shared here. ${SHAREABLE}`);
  await roomForMore(classroom.code);
  // Without a title of its own, the file's name without its ending ("Unit_2.pdf" is "Unit 2").
  const stem = name.replace(/\.[^.]{1,10}$/, '').replace(/_+/g, ' ').trim();
  const title = readTitle(raw.title || (stem.length >= MATERIAL_TITLE.min ? stem : name));
  const fileId = await storeFile(name, data, { classCode: classroom.code, ownerEmail: classroom.ownerEmail, contentType });
  const at = now();
  const doc = {
    classCode: classroom.code,
    id: randomId(12),
    kind: 'file',
    title,
    topic: readTopic(raw.topic),
    body: '',
    file: { id: String(fileId), name, contentType, bytes: data.length },
    pinned: false,
    ownerEmail: classroom.ownerEmail,
    createdAt: at,
    updatedAt: at
  };
  try {
    await classMaterials().insertOne(doc);
  } catch (error) {
    await removeStoredFile(fileId);
    throw error;
  }
  return { material: materialView(doc) };
}

async function requireOwnedMaterial(req, code, id) {
  const classroom = await requireOwnedClassroom(req, code);
  const material = await classMaterials().findOne({ classCode: classroom.code, id: String(id || '') });
  if (!material) throw new PublicTestError(404, 'This item is no longer in the classroom.');
  return { classroom, material };
}

/** Title, topic, pinned; a note's text, a link's address, a description. A file itself is replaced by adding it again. */
export async function updateMaterial(req, code, id, raw = {}) {
  const { classroom, material } = await requireOwnedMaterial(req, code, id);
  const set = { updatedAt: now() };
  if (raw.title !== undefined) set.title = readTitle(raw.title);
  if (raw.topic !== undefined) set.topic = readTopic(raw.topic);
  if (raw.pinned !== undefined) set.pinned = raw.pinned === true;
  if (raw.body !== undefined) set.body = material.kind === 'note' ? readNote(raw.body) : readDetails(raw.body);
  if (raw.url !== undefined && material.kind === 'link') {
    set.url = cleanLink(raw.url);
    if (!set.url) throw new PublicTestError(400, 'Give a web address that starts with http:// or https://.');
  }
  await classMaterials().updateOne({ classCode: classroom.code, id: material.id }, { $set: set });
  return { material: materialView({ ...material, ...set }) };
}

export async function deleteMaterial(req, code, id) {
  const { classroom, material } = await requireOwnedMaterial(req, code, id);
  await classMaterials().deleteOne({ classCode: classroom.code, id: material.id });
  if (material.file?.id) await removeStoredFile(material.file.id);
  return { deleted: material.id };
}

/** A shared file, to send: its details and a stream of its bytes. Its teacher, or someone in the class. */
export async function materialFile(req, code, id) {
  const { classroom, teacher } = await requireClassAccess(req, code);
  if (!teacher && !settingsOf(classroom).materialsOpen) throw new PublicTestError(403, 'Your teacher has hidden the materials for now.');
  const material = await classMaterials().findOne({ classCode: classroom.code, id: String(id || ''), kind: 'file' });
  if (!material?.file?.id) throw new PublicTestError(404, 'This file is no longer in the classroom.');
  return { file: material.file, stream: classFiles().openDownloadStream(new ObjectId(material.file.id)) };
}
