/**
 * End-to-end check of classrooms against a real MongoDB: a teacher makes a
 * class, students join it (by themselves, waiting for the teacher, or added
 * from a pasted list), material is shared and read only by those in it, a
 * quiz given to the class lets its students in on arrival, and the class's
 * attendance register is everyone in it. Run it with `npm run test:regression`.
 */
import assert from 'node:assert/strict';
import { attendanceSessions, classFiles, classMaterials, classMembers, classrooms, closeDatabase, initializeDatabase, registrations, studentProfiles, tests } from '../src/db/index.js';
import { PublicTestError } from '../src/lib/errors.js';
import { createTest } from '../src/services/test-service.js';
import { registerForTest } from '../src/services/registration-service.js';
import { adminTests } from '../src/services/admin-service.js';
import { attendanceRoster, createAttendance, listAttendance } from '../src/services/attendance-service.js';
import { expireClassrooms } from '../src/services/scheduler.js';
import {
  addMembers, classroomForStudent, classroomForTeacher, createClassroom, createMaterial, decideMembers, deleteClassroom, deleteMaterial,
  joinClassroom, joinPreview, leaveClassroom, linkQuizzes, listClassrooms, listMaterials, materialFile, membersForTeacher, myClassrooms,
  newJoinCode, unlinkQuiz, updateClassroom, updateMaterial, uploadMaterial
} from '../src/services/classroom-service.js';

const id = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
const sap = (n) => String(500_000_000 + ((Date.now() + n * 7_919) % 400_000_000));
const teacher = { portalUser: { email: `classroom-teacher-${id}@ddn.upes.ac.in`, displayName: 'Classroom Teacher', role: 'admin' } };
const otherTeacher = { portalUser: { email: `classroom-other-${id}@ddn.upes.ac.in`, displayName: 'Other Teacher', role: 'admin' } };
const student = (n) => ({ portalUser: { email: `classroom-${n}-${id}@stu.upes.ac.in`, displayName: `Student ${n}`, role: 'student' } });
const [asha, rohan, meera, kabir, outsider] = [1, 2, 3, 4, 5].map(student);
const sapIds = { asha: sap(1), rohan: sap(2), meera: sap(3), kabir: sap(4) };
const created = { classes: [], quizzes: [], sessions: [] };

async function refused(action, status) {
  await assert.rejects(action, (error) => error instanceof PublicTestError && error.status === status);
}
const cookieResponse = () => ({ cookie() {} });
const upload = (req, type) => ({ ...req, headers: { 'content-type': type } });
const readAll = (stream) => new Promise((resolve, reject) => {
  const parts = [];
  stream.on('data', (part) => parts.push(part));
  stream.on('end', () => resolve(Buffer.concat(parts)));
  stream.on('error', reject);
});

await initializeDatabase();
try {
  // Students with a SAP ID on their profile, as after their first test.
  await studentProfiles().insertMany(Object.entries(sapIds).map(([name, sapId]) => ({ email: student(['asha', 'rohan', 'meera', 'kabir'].indexOf(name) + 1).portalUser.email, sapId })));

  /* A class, and joining it */
  const { classroom } = await createClassroom(teacher, { title: 'DBMS · CSE-B', description: 'Unit notes and quizzes.' });
  created.classes.push(classroom.code);
  assert.match(classroom.code, /^CLS-/);
  assert.equal(classroom.autoApprove, false, 'a new class waits for its teacher to let each student in');
  assert.equal(classroom.expiresAt, null, 'and has no expiry unless one is chosen');
  await refused(() => classroomForTeacher(otherTeacher, classroom.code), 404);
  await updateClassroom(teacher, classroom.code, { autoApprove: true });

  const preview = await joinPreview({}, classroom.joinCode.toLowerCase());
  assert.equal(preview.classroom.title, 'DBMS · CSE-B', 'a join link names the class before signing in');
  assert.equal(preview.membership, null);
  await refused(() => joinPreview({}, 'ZZZZZZ'), 404);
  await refused(() => joinClassroom(teacher, classroom.joinCode), 403);

  const joined = await joinClassroom(asha, classroom.joinCode);
  assert.equal(joined.membership.status, 'active');
  assert.equal(joined.classroom.joinCode, undefined, 'students never get the join code back');
  assert.equal((await joinClassroom(asha, classroom.joinCode)).membership.status, 'active', 'joining twice is joining once');

  await updateClassroom(teacher, classroom.code, { autoApprove: false });
  assert.equal((await joinClassroom(rohan, classroom.joinCode)).membership.status, 'pending');
  assert.equal((await classroomForStudent(rohan, classroom.code)).quizzes.length, 0, 'a request still waiting sees nothing of the class');
  await refused(() => listMaterials(rohan, classroom.code), 404);
  await decideMembers(teacher, classroom.code, { action: 'approve', emails: [rohan.portalUser.email] });
  assert.equal((await myClassrooms(rohan)).classrooms[0].membership.status, 'active');

  // From a pasted list: an email, a SAP ID, one nobody has, a teacher's address and some noise.
  const added = await addMembers(teacher, classroom.code, {
    text: `${meera.portalUser.email}\n${sapIds.kabir}, 123456789 ${otherTeacher.portalUser.email} hello`
  });
  assert.equal(added.added, 2);
  assert.deepEqual(added.notFound, ['123456789']);
  assert.deepEqual(added.notStudents, [otherTeacher.portalUser.email]);
  assert.deepEqual(added.unreadable, ['hello']);
  assert.equal(added.members.find((member) => member.email === kabir.portalUser.email).sapId, sapIds.kabir);
  assert.equal((await addMembers(teacher, classroom.code, { text: meera.portalUser.email })).already, 1);

  // Taken out by the teacher: back only with the teacher's say-so, even with students let in by themselves.
  await updateClassroom(teacher, classroom.code, { autoApprove: true });
  await decideMembers(teacher, classroom.code, { action: 'remove', emails: [kabir.portalUser.email] });
  await refused(() => listMaterials(kabir, classroom.code), 404);
  assert.equal((await joinClassroom(kabir, classroom.joinCode)).membership.status, 'pending');
  await decideMembers(teacher, classroom.code, { action: 'reject', emails: [kabir.portalUser.email] });

  // A new code: the old one stops working at once.
  const renewed = (await newJoinCode(teacher, classroom.code)).classroom;
  assert.notEqual(renewed.joinCode, classroom.joinCode);
  await refused(() => joinPreview({}, classroom.joinCode), 404);
  await updateClassroom(teacher, classroom.code, { joinOpen: false });
  await refused(() => joinClassroom(outsider, renewed.joinCode), 403);
  await updateClassroom(teacher, classroom.code, { joinOpen: true });

  /* Material */
  const note = (await createMaterial(teacher, classroom.code, { kind: 'note', title: 'Unit 1 summary', topic: 'Unit 1', body: '**Keys**\n- primary\n- foreign' })).material;
  const link = (await createMaterial(teacher, classroom.code, { kind: 'link', title: 'SQL reference', url: 'www.postgresql.org/docs/' })).material;
  assert.equal(link.url, 'https://www.postgresql.org/docs/');
  await refused(() => createMaterial(teacher, classroom.code, { kind: 'link', title: 'Bad', url: 'javascript:alert(1)' }), 400);
  await refused(() => createMaterial(asha, classroom.code, { kind: 'note', title: 'Mine', body: 'x' }), 404);
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
  const file = (await uploadMaterial(upload(teacher, 'application/pdf'), classroom.code, pdfBytes, { name: 'Unit_2_Normal_forms.pdf', topic: 'Unit 2' })).material;
  assert.equal(file.title, 'Unit 2 Normal forms');
  assert.deepEqual([file.file.label, file.file.inline, file.file.bytes], ['PDF', true, pdfBytes.length]);
  await refused(() => uploadMaterial(upload(teacher, 'text/html'), classroom.code, Buffer.from('<script>alert(1)</script>'), { name: 'x.html' }), 415);
  await refused(() => uploadMaterial(upload(teacher, 'application/pdf'), classroom.code, Buffer.from('not a pdf'), { name: 'x.pdf' }), 415);

  await updateMaterial(teacher, classroom.code, note.id, { pinned: true });
  const shelf = await listMaterials(asha, classroom.code);
  assert.equal(shelf.teacher, false);
  assert.deepEqual(shelf.materials.map((item) => item.title), ['Unit 1 summary', 'Unit 2 Normal forms', 'SQL reference'], 'pinned first, then newest');
  const sent = await materialFile(asha, classroom.code, file.id);
  assert.deepEqual(await readAll(sent.stream), pdfBytes, 'a student in the class reads the file as it was given');
  await refused(() => materialFile(outsider, classroom.code, file.id), 404);
  await refused(() => listMaterials(otherTeacher, classroom.code), 404);

  /* A quiz given to the class */
  const quiz = (await createTest(teacher, {
    title: `Classroom quiz ${id}`, instructions: 'Check.', startMode: 'manual', endMode: 'duration', durationMinutes: 10,
    questionMix: { mcq: 1, msq: 0, short: 0 }, fullscreenExitLimit: 3, fullscreenAbsenceLimitSeconds: 20, resultReleaseMode: 'instant',
    questions: [{ prompt: 'Which key identifies a row?', type: 'mcq', options: ['Primary', 'Foreign'], correctOptions: ['0'] }]
  })).test;
  created.quizzes.push(quiz.code);
  await linkQuizzes(teacher, classroom.code, { codes: [quiz.code] });
  assert.equal((await adminTests(teacher)).find((entry) => entry.code === quiz.code).classCode, classroom.code);
  const inClass = await registerForTest(asha, cookieResponse(), quiz.code, { sapId: sapIds.asha });
  assert.equal(inClass.registration.status, 'approved', 'a student in the class is let in on arrival');
  const notInClass = await registerForTest(outsider, cookieResponse(), quiz.code, { sapId: sap(5) });
  assert.equal(notInClass.registration.status, 'pending', 'anyone else waits for the teacher, as before');
  const studentPage = await classroomForStudent(asha, classroom.code);
  assert.deepEqual(studentPage.quizzes.map((entry) => [entry.code, entry.state, entry.mine?.status]), [[quiz.code, 'upcoming', 'approved']]);

  // Quizzes ⚙: the class can stop letting its students in on arrival - then they wait, as anyone else.
  await updateClassroom(teacher, classroom.code, { quizAutoApprove: false });
  assert.equal((await registerForTest(rohan, cookieResponse(), quiz.code, { sapId: sapIds.rohan })).registration.status, 'pending');
  await updateClassroom(teacher, classroom.code, { quizAutoApprove: true });
  // Materials ⚙: hidden from students - the list and the files - while the teacher still has them.
  await updateClassroom(teacher, classroom.code, { materialsOpen: false });
  assert.deepEqual([(await listMaterials(asha, classroom.code)).materials.length, (await listMaterials(asha, classroom.code)).hidden], [0, true]);
  await refused(() => materialFile(asha, classroom.code, file.id), 403);
  assert.equal((await listMaterials(teacher, classroom.code)).materials.length, 3);
  assert.equal((await myClassrooms(asha)).classrooms.find((entry) => entry.code === classroom.code).counts.materials, 0);
  await updateClassroom(teacher, classroom.code, { materialsOpen: true });
  // Attendance ⚙: where short attendance starts - 50 to 100.
  assert.equal((await updateClassroom(teacher, classroom.code, { shortPercent: 80 })).classroom.shortPercent, 80);
  assert.equal((await classroomForStudent(asha, classroom.code)).classroom.shortPercent, 80);
  await refused(() => updateClassroom(teacher, classroom.code, { shortPercent: 30 }), 400);

  /* Attendance for the class */
  const { session } = await createAttendance(teacher, { title: 'DBMS lecture 1', classCode: classroom.code, locationRequired: false });
  created.sessions.push(session.code);
  assert.equal(session.classCode, classroom.code);
  await refused(() => createAttendance(otherTeacher, { title: 'Not theirs', classCode: classroom.code, locationRequired: false }), 404);
  const roster = await attendanceRoster(teacher, session.code);
  assert.deepEqual(roster.people.map((person) => person.email).sort(), [asha, rohan, meera].map((req) => req.portalUser.email).sort(),
    'everyone in the class is on the register before anyone has ever marked');
  assert.equal((await listAttendance(teacher)).sessions.find((entry) => entry.code === session.code).classCode, classroom.code);
  const mine = await classroomForStudent(asha, classroom.code);
  assert.deepEqual([mine.attendance.total, mine.attendance.present, mine.attendance.sessions[0].status], [0, 0, 'open'], 'not absent while the session is open');

  /* The teacher's views */
  const people = await membersForTeacher(teacher, classroom.code);
  assert.deepEqual(people.totals, { sessions: 1, openSessions: 1, quizzes: 1 });
  assert.deepEqual(people.members.map((member) => member.status).sort(), ['active', 'active', 'active', 'removed']);
  const listed = (await listClassrooms(teacher)).classrooms.find((entry) => entry.code === classroom.code);
  assert.deepEqual(listed.counts, { active: 3, pending: 0, materials: 3, quizzes: 1, sessions: 1 });

  /* Leaving, unlinking, deleting */
  await leaveClassroom(meera, classroom.code);
  await refused(() => listMaterials(meera, classroom.code), 404);
  assert.equal((await joinClassroom(meera, renewed.joinCode)).membership.status, 'active', 'someone who left may join again by themselves');
  await deleteMaterial(teacher, classroom.code, file.id);
  assert.equal((await classFiles().find({ 'metadata.classCode': classroom.code }).toArray()).length, 0, 'a removed file is gone from storage');
  await unlinkQuiz(teacher, classroom.code, quiz.code);
  assert.equal((await tests().findOne({ code: quiz.code })).classCode, undefined);
  await linkQuizzes(teacher, classroom.code, { codes: [quiz.code] });
  await uploadMaterial(upload(teacher, 'text/plain'), classroom.code, Buffer.from('Lab 1 steps'), { name: 'lab1.txt' });
  await deleteClassroom(teacher, classroom.code);
  assert.equal(await classrooms().countDocuments({ code: classroom.code }), 0);
  assert.equal(await classMembers().countDocuments({ classCode: classroom.code }), 0);
  assert.equal(await classMaterials().countDocuments({ classCode: classroom.code }), 0);
  assert.equal((await classFiles().find({ 'metadata.classCode': classroom.code }).toArray()).length, 0);
  assert.equal((await tests().findOne({ code: quiz.code })).classCode, undefined, 'its quizzes stay, out of the class');
  assert.equal((await attendanceSessions().findOne({ code: session.code })).classCode, undefined, 'and its sessions');
  created.classes.length = 0;

  /* Expiry: archived when it comes, deleted only by the teacher */
  const day = 86_400_000;
  await refused(() => createClassroom(teacher, { title: 'Past', expiresAt: new Date(Date.now() - day).toISOString() }), 400);
  await refused(() => createClassroom(teacher, { title: 'Far', expiresAt: new Date(Date.now() + 12 * 365 * day).toISOString() }), 400);
  const term = (await createClassroom(teacher, { title: 'OS · CSE-A', expiresAt: new Date(Date.now() + 30 * day).toISOString() })).classroom;
  created.classes.push(term.code);
  assert.ok(term.expiresAt && !term.expired && !term.archivedAt);
  // Its day comes (moved back, so the pass runs at the real time and touches no one else's class).
  const dayComes = () => classrooms().updateOne({ code: term.code }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await expireClassrooms();
  assert.equal((await classroomForTeacher(teacher, term.code)).classroom.expired, false, 'not before its day');
  await dayComes();
  await expireClassrooms();
  let expired = (await classroomForTeacher(teacher, term.code)).classroom;
  assert.ok(expired.expired && expired.archivedAt, 'its day come, the class is archived and waits for its teacher');
  assert.equal(await classrooms().countDocuments({ code: term.code }), 1, 'and nothing is deleted by itself');
  const stamped = (await classrooms().findOne({ code: term.code })).expiredAt.getTime();
  await expireClassrooms();
  assert.equal((await classrooms().findOne({ code: term.code })).expiredAt.getTime(), stamped, 'it is asked about once');
  // Kept: out of the archive, the past expiry gone, so it does not expire again at once.
  expired = (await updateClassroom(teacher, term.code, { archived: false })).classroom;
  assert.deepEqual([expired.expired, expired.archivedAt, expired.expiresAt], [false, null, null]);
  // Archived by the teacher first, then expired: a new expiry keeps it archived.
  await updateClassroom(teacher, term.code, { archived: true, expiresAt: new Date(Date.now() + 2 * day).toISOString() });
  await dayComes();
  await expireClassrooms();
  const renewedTerm = (await updateClassroom(teacher, term.code, { expiresAt: new Date(Date.now() + 60 * day).toISOString() })).classroom;
  assert.ok(!renewedTerm.expired && renewedTerm.archivedAt, 'a class its teacher archived stays archived when kept');
  assert.equal((await updateClassroom(teacher, term.code, { expiresAt: null })).classroom.expiresAt, null, 'an expiry can be taken away');
  await deleteClassroom(teacher, term.code);
  created.classes.length = 0;

  console.log('Classroom check passed: making a class, joining by code (waiting for the teacher, or at once once they allow it), adding students from a pasted list, taking out and bringing back, a new join code, closing joins; notes, links and files (only real PDFs, Office files, pictures, text and ZIPs), read only by those in the class; a quiz given to the class letting its students in on arrival; the class\'s attendance register; leaving, and deleting a class while its quizzes and sessions stay; an expiry archiving a class and waiting for its teacher to delete or keep it.');
} finally {
  for (const code of created.classes) {
    const files = await classFiles().find({ 'metadata.classCode': code }).toArray();
    await Promise.all(files.map((entry) => classFiles().delete(entry._id)));
    await Promise.all([classrooms().deleteMany({ code }), classMembers().deleteMany({ classCode: code }), classMaterials().deleteMany({ classCode: code })]);
  }
  if (created.quizzes.length) {
    await tests().deleteMany({ code: { $in: created.quizzes } });
    await registrations().deleteMany({ testCode: { $in: created.quizzes } });
  }
  if (created.sessions.length) await attendanceSessions().deleteMany({ code: { $in: created.sessions } });
  await studentProfiles().deleteMany({ email: { $in: [asha, rohan, meera, kabir, outsider].map((req) => req.portalUser.email) } });
  await closeDatabase();
}
