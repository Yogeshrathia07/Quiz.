import { GridFSBucket, MongoClient } from 'mongodb';
import { config } from '../config.js';
import { addImageEndings } from './add-image-endings.js';
import { moveRegistrationsOut } from './move-registrations.js';
import { repairAttendanceNames } from './repair-attendance-names.js';

const client = new MongoClient(config.mongoUri, {
  maxPoolSize: config.mongoMaxPoolSize,
  maxConnecting: config.mongoMaxConnecting,
  // Never wait forever: a stuck call fails, its request answers, the device retries (config.js).
  socketTimeoutMS: config.mongoSocketTimeoutMs,
  waitQueueTimeoutMS: config.mongoWaitQueueTimeoutMs,
  serverSelectionTimeoutMS: config.mongoServerSelectionTimeoutMs
});
let database = null;

// This app runs against a standalone mongod (no replica set), so multi-document
// transactions are not available. Every write is a single atomic update on one
// document: a test's own settings and questions live in its "tests" document,
// and each student's registration - with their paper, answers and log - is its
// own document in "registrations". A whole class writing at once then touches
// a thousand small documents side by side instead of queueing on one huge one.
export async function initializeDatabase() {
  await client.connect();
  database = client.db();
  await database.collection('tests').createIndexes([
    { key: { code: 1 }, unique: true },
    { key: { ownerEmail: 1, createdAt: -1 } },
    // A classroom's quizzes, for its students' page (services/classroom-service.js).
    { key: { classCode: 1 }, partialFilterExpression: { classCode: { $type: 'string' } }, name: 'quizzes_by_classroom' }
  ]);
  await database.collection('registrations').createIndexes([
    // One registration id per test, and one seat per email per test - held by
    // the database itself, so no race can ever make a second.
    { key: { testCode: 1, id: 1 }, unique: true },
    { key: { testCode: 1, collegeEmail: 1 }, unique: true },
    { key: { 'attempt.id': 1 }, sparse: true },
    { key: { collegeEmail: 1 } },
    { key: { testCode: 1, sapId: 1 } },
    // Dashboard pages first narrow to one test and then commonly filter by
    // registration/attempt state. These keep the 25–100 row browser pages
    // from walking an entire large class before aggregation applies its page.
    // (The second also serves { testCode, attempt.status } alone, as its prefix,
    // so an index on just those two is retired below.)
    { key: { testCode: 1, status: 1, requestedAt: 1 } },
    { key: { testCode: 1, 'attempt.status': 1, requestedAt: 1 } },
    { key: { testCode: 1, requestedAt: 1 } },
    // The scheduler's sweep for requests nobody approved in time: only the
    // pending ones are indexed, so it stays small however many students there are.
    { key: { requestedAt: 1 }, partialFilterExpression: { status: 'pending' }, name: 'pending_requests_by_age' }
  ]);
  // Retired: { testCode, attempt.status } on its own. The compound index above
  // starts with the same two fields and serves every query it did; keeping both
  // only made each answer saved update one index more.
  const registrationIndexes = await database.collection('registrations').indexes().catch(() => []);
  if (registrationIndexes.some((index) => index.name === 'testCode_1_attempt.status_1')) {
    await database.collection('registrations').dropIndex('testCode_1_attempt.status_1');
  }
  // Tests from before each student had a document of their own are moved over
  // once, here, before a single request is served (see move-registrations.js).
  await moveRegistrationsOut(database);
  // Their old per-student indexes on the tests collection have nothing left to index.
  const testIndexes = await database.collection('tests').indexes().catch(() => []);
  for (const index of testIndexes.filter((entry) => Object.keys(entry.key).some((key) => key.startsWith('registrations.')))) {
    await database.collection('tests').dropIndex(index.name);
  }
  await database.collection('portalSessions').createIndexes([
    { key: { tokenHash: 1 }, unique: true },
    { key: { email: 1 } },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0 }
  ]);
  // Accounts are permanent (email + password). They once deleted themselves
  // 24 hours after sign-up: drop that expiry so existing accounts stay.
  const accountIndexes = await database.collection('accounts').indexes().catch(() => []);
  if (accountIndexes.some((index) => index.name === 'expiresAt_1')) await database.collection('accounts').dropIndex('expiresAt_1');
  await database.collection('accounts').updateMany({ expiresAt: { $exists: true } }, { $unset: { expiresAt: '' } });
  // Early sign-ups were saved without a creation time; the first login is the
  // closest thing to it.
  await database.collection('accounts').updateMany(
    { createdAt: { $exists: false } },
    [{ $set: { createdAt: { $ifNull: ['$lastSignInAt', '$$NOW'] } } }]
  );
  await database.collection('accounts').createIndex({ createdAt: -1 });
  // Blocks are kept apart from accounts, so deleting an account never lifts
  // a block and a blocked person cannot sign up again and walk back in.
  await database.collection('blockedEmails').createIndex({ blockedAt: -1 });
  await database.collection('portalOauthStates').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await database.collection('otpCodes').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await database.collection('otpSends').createIndexes([
    { key: { createdAt: 1 }, expireAfterSeconds: 24 * 60 * 60 },
    { key: { email: 1, createdAt: -1 } },
    { key: { ip: 1, createdAt: -1 } }
  ]);
  // One entry per results email sent, kept a day: what today's allowance has used.
  await database.collection('resultMailSends').createIndex({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });
  // Results emails waiting to go, or going (result-mail-service.js).
  await database.collection('registrations').createIndex({ 'resultMail.status': 1, 'resultMail.queuedAt': 1 }, { sparse: true });
  // One document per attendance session, its marks embedded, so marking and
  // closing are single atomic writes like everything else here.
  await database.collection('attendanceSessions').createIndexes([
    { key: { code: 1 }, unique: true },
    { key: { ownerEmail: 1, createdAt: -1 } },
    { key: { classCode: 1, createdAt: -1 }, partialFilterExpression: { classCode: { $type: 'string' } }, name: 'sessions_by_classroom' }
  ]);
  // Classrooms (services/classroom-service.js): the class, one document for
  // each person in it, and one for each piece of material shared with it.
  await database.collection('classrooms').createIndexes([
    { key: { code: 1 }, unique: true },
    { key: { joinCode: 1 }, unique: true },
    { key: { ownerEmail: 1, createdAt: -1 } },
    // The scheduler's pass for classes whose expiry has come (services/scheduler.js).
    { key: { expiresAt: 1 }, partialFilterExpression: { expiresAt: { $type: 'date' } }, name: 'classrooms_by_expiry' }
  ]);
  await database.collection('classMembers').createIndexes([
    // One place per person per class, held by the database itself.
    { key: { classCode: 1, email: 1 }, unique: true },
    { key: { classCode: 1, status: 1 } },
    { key: { email: 1, status: 1 } }
  ]);
  await database.collection('classMaterials').createIndexes([
    { key: { classCode: 1, id: 1 }, unique: true },
    { key: { classCode: 1, createdAt: -1 } }
  ]);
  // Assignments (services/assignment-service.js): the assignment, who may hand
  // in to one outside a classroom, one hand-in per student (or group), and the
  // groups with one document per member - so "one group each" is held by the
  // database itself, like one place per person in a class.
  await database.collection('assignments').createIndexes([
    { key: { code: 1 }, unique: true },
    { key: { ownerEmail: 1, createdAt: -1 } },
    { key: { classCode: 1, dueAt: -1 }, partialFilterExpression: { classCode: { $type: 'string' } }, name: 'assignments_by_classroom' },
    // The scheduler's pass for assignments that stopped taking hand-ins (services/assignment-service.js handInWhenClosed).
    { key: { sweptAt: 1, closesAt: 1 } }
  ]);
  await database.collection('assignmentPeople').createIndexes([
    { key: { assignmentCode: 1, email: 1 }, unique: true },
    { key: { assignmentCode: 1, status: 1 } },
    { key: { email: 1, status: 1 } }
  ]);
  await database.collection('submissions').createIndexes([
    // One hand-in per student, or per group ('g:' + its id).
    { key: { assignmentCode: 1, ownerKey: 1 }, unique: true },
    { key: { id: 1 }, unique: true },
    { key: { assignmentCode: 1, status: 1 } },
    { key: { studentEmail: 1 }, partialFilterExpression: { studentEmail: { $type: 'string' } }, name: 'submissions_by_student' }
  ]);
  // Groups had a join code once; without one, its unique index would refuse every group after the first.
  await database.collection('assignmentGroups').dropIndex('assignmentCode_1_joinCode_1').catch((error) => {
    if (!['IndexNotFound', 'NamespaceNotFound'].includes(error?.codeName)) throw error;
  });
  await database.collection('assignmentGroups').createIndexes([
    { key: { id: 1 }, unique: true },
    { key: { assignmentCode: 1, status: 1 } }
  ]);
  // A student's request to join a group: one at a time per assignment, enforced by the database.
  await database.collection('groupRequests').createIndexes([
    { key: { assignmentCode: 1, email: 1 }, unique: true },
    { key: { groupId: 1, status: 1 } }
  ]);
  await database.collection('groupMembers').createIndexes([
    { key: { assignmentCode: 1, email: 1 }, unique: true },
    { key: { groupId: 1 } },
    { key: { email: 1 } }
  ]);
  // Files handed in, and those added to a file-upload question: the clean-up
  // pass looks for ones never attached to anything (an upload cut off between
  // storing and saving), and a deleted assignment or test finds its own.
  for (const bucket of ['submissionFiles', 'answerFiles']) {
    await database.collection(`${bucket}.files`).createIndexes([
      { key: { 'metadata.attached': 1, uploadDate: 1 } },
      { key: { [bucket === 'submissionFiles' ? 'metadata.assignmentCode' : 'metadata.testCode']: 1 } }
    ]);
  }
  await database.collection('studentProfiles').createIndexes([
    { key: { email: 1 }, unique: true },
    { key: { sapId: 1 }, unique: true }
  ]);
  await repairAttendanceNames(database);
  await addImageEndings(database);
}

export const tests = () => database.collection('tests');
// One document per student per test: { testCode, id, fullName, collegeEmail, sapId, status, attempt, ... }.
export const registrations = () => database.collection('registrations');
export const portalSessions = () => database.collection('portalSessions');
export const accounts = () => database.collection('accounts');
export const blockedEmails = () => database.collection('blockedEmails');
export const portalOauthStates = () => database.collection('portalOauthStates');
export const otpCodes = () => database.collection('otpCodes');
export const otpSends = () => database.collection('otpSends');
export const studentProfiles = () => database.collection('studentProfiles');
export const attendanceSessions = () => database.collection('attendanceSessions');
// Pictures on questions, one document each: { _id, ownerEmail, contentType, bytes, width, height, data } (services/question-image-service.js).
export const questionImages = () => database.collection('questionImages');
// One document: the server's heartbeat, so a restart can tell how long it was down.
export const serverState = () => database.collection('serverState');
// A test being written on the Create page and not created yet, one per teacher: { _id: their email, json, bytes, savedAt } (services/draft-service.js).
export const creatorDrafts = () => database.collection('creatorDrafts');
export const resultMailSends = () => database.collection('resultMailSends');
// A teacher's classes: { code, title, description, ownerEmail, ownerName, joinCode, joinOpen, autoApprove, archivedAt, createdAt }.
export const classrooms = () => database.collection('classrooms');
// One document per person per class: { classCode, email, name, sapId, status, requestedAt, joinedAt, ... }.
export const classMembers = () => database.collection('classMembers');
// One document per note, file or link shared with a class: { classCode, id, kind, title, topic, body, url, file, ... }.
export const classMaterials = () => database.collection('classMaterials');
// The files themselves, in chunks (a lecture's slides are far past one document's 16 MB).
export const classFiles = () => new GridFSBucket(database, { bucketName: 'classFiles' });
// An assignment: { code, ownerEmail, classCode, title, instructions, attachments, opensAt, dueAt, lateMode, lateUntil, closesAt, accept, maxFiles, maxMB, marks, classWork, mode, groups, ... }.
export const assignments = () => database.collection('assignments');
// Who may hand in to an assignment outside a classroom: { assignmentCode, email, name, sapId, status, addedBy, requestedAt, decidedAt }.
export const assignmentPeople = () => database.collection('assignmentPeople');
// One hand-in per student or group: { id, assignmentCode, ownerKey, studentEmail | groupId, status, files, done, submittedAt, late, marks, ... }.
export const submissions = () => database.collection('submissions');
// A group for one assignment: { id, assignmentCode, name, description, leaderEmail (its admin), status, size, entryOpen, membersVisible, frozenAt, ... }; its people in groupMembers.
export const assignmentGroups = () => database.collection('assignmentGroups');
// A request to join a group: { assignmentCode, email, groupId, name, sapId, status: 'pending' | 'declined', requestedAt }.
export const groupRequests = () => database.collection('groupRequests');
export const groupMembers = () => database.collection('groupMembers');
// Files students hand in, the teacher's own files on an assignment, and files added to a test's file-upload question.
export const submissionFiles = () => new GridFSBucket(database, { bucketName: 'submissionFiles' });
export const assignmentFiles = () => new GridFSBucket(database, { bucketName: 'assignmentFiles' });
export const answerFiles = () => new GridFSBucket(database, { bucketName: 'answerFiles' });
/** The files collection behind a bucket, for marking a stored file attached (or finding ones that never were). */
export const bucketFiles = (bucketName) => database.collection(`${bucketName}.files`);

/** Whether the database answers, for the health check. */
export async function pingDatabase() {
  if (!database) return false;
  try {
    await database.command({ ping: 1 }, { timeoutMS: 2_000 });
    return true;
  } catch {
    return false;
  }
}

export async function closeDatabase() {
  await client.close();
  database = null;
}
