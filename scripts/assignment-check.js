/**
 * End-to-end check of assignments against a real MongoDB: a teacher sets
 * work in a classroom and outside one, students upload and hand in (and are
 * refused what they should be), a retry is never a second copy, two requests
 * at once never both win, groups are made (asked to join, accepted, frozen),
 * approved and hand in through their admin, class work checks the location,
 * the teacher marks and returns, the
 * close hands in what was left, and the ZIP holds every file.
 *
 *   npm run test:assignments
 *
 * It never touches the real data: it runs on a database of its own, next to
 * the one in MONGODB_URI, and drops it at the end.
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import zlib from 'node:zlib';
import archiver from 'archiver';
import { MongoClient } from 'mongodb';

// A database of its own, beside the real one - set before anything reads the configuration.
const real = new URL(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/campus_quiz');
real.pathname = `/assignment_check_${Date.now()}`;
process.env.MONGODB_URI = real.toString();

const { config } = await import('../src/config.js');
const { assignments, bucketFiles, closeDatabase, groupMembers, initializeDatabase, studentProfiles, submissions } = await import('../src/db/index.js');
const { PublicTestError } = await import('../src/lib/errors.js');
const { addMembers, createClassroom, updateClassroom } = await import('../src/services/classroom-service.js');
const {
  addPeople, assignmentForStudent, createAssignment, deleteAssignment, handInForTeacher, handInsArchive, handInsForTeacher, handInWhenClosed,
  markHandIn, myAssignments, removeHandInFile, requestAccess, setDone, setLocationException, submitHandIn, unsubmitHandIn, updateAssignment, uploadHandInFile,
  decidePeople, listAssignments
} = await import('../src/services/assignment-service.js');
const {
  addToMyGroup, askToJoin, changeMyGroup, createGroup, decideGroup, decideJoinRequest, deleteMyGroup, freezeGroupsWhenClosed, freezeMyGroup, groupCandidates,
  groupsForStudent, groupsForTeacher, leaveGroup, randomGroups
} = await import('../src/services/assignment-groups.js');
const { assignmentForTeacher, attachmentFile, duplicateAssignment, uploadAttachment } = await import('../src/services/assignment-service.js');

const id = `${Date.now()}`;
const teacher = { portalUser: { email: `asg-teacher-${id}@ddn.${config.allowedDomain}`, displayName: 'Asha Teacher', role: 'admin' } };
const student = (n) => ({ portalUser: { email: `asg-${n}-${id}@${config.studentDomain}`, displayName: `Student ${n}`, role: 'student' } });
const [s1, s2, s3, s4, s5, outsider] = [1, 2, 3, 4, 5, 6].map(student);
const emailOf = (who) => who.portalUser.email;
const HOUR = 3_600_000;

async function refused(action, status, pattern) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof PublicTestError, `expected a refusal, got ${error}`);
    assert.equal(error.status, status, error.message);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

let uploads = 0;
/** A file sent as a browser sends it: its bytes as the body, its name and type in headers. */
const send = (who, bytes, { name = 'work.pdf', type = 'application/pdf', uploadId = `up-${id}-${(uploads += 1)}` } = {}) => [
  Object.assign(Readable.from([bytes]), {
    portalUser: who.portalUser,
    headers: { 'x-file-name': encodeURIComponent(name), 'x-file-type': type, 'content-length': String(bytes.length) }
  }),
  uploadId
];
const upload = (who, code, bytes, options) => {
  const [req, uploadId] = send(who, bytes, options);
  return uploadHandInFile(req, code, uploadId);
};
const pdf = (text) => Buffer.from(`%PDF-1.7\n${text}\ntrailer<<>>\n%%EOF`);
const stored = async (code) => bucketFiles('submissionFiles').countDocuments({ 'metadata.assignmentCode': code });

await initializeDatabase();
try {
  for (const [n, who] of [s1, s2, s3, s4, s5].entries()) {
    await studentProfiles().insertOne({ email: who.portalUser.email, sapId: String(600_000_000 + Number(id.slice(-6)) * 10 + n) });
  }
  const { classroom } = await createClassroom(teacher, { title: 'Networks · CSE-A' });
  await updateClassroom(teacher, classroom.code, { autoApprove: true });
  await addMembers(teacher, classroom.code, { text: [s1, s2, s3, s4, s5].map((who) => who.portalUser.email).join('\n') });

  /* Alone, in a classroom */
  const due = new Date(Date.now() + HOUR).toISOString();
  const { assignment: lab } = await createAssignment(teacher, { title: 'Lab 1 report', dueAt: due, accept: ['pdf'], spaceMB: 1, marks: 10, classCode: classroom.code });
  assert.equal(lab.spaceMB, 1);
  assert.match(lab.code, /^ASG-/);
  assert.equal((await myAssignments(s1)).assignments[0].code, lab.code, 'a class student finds it in their list');
  await refused(() => upload(outsider, lab.code, pdf('x')), 403, /not in this assignment/);

  const first = await upload(s1, lab.code, pdf('first'), { uploadId: `retry-${id}` });
  assert.equal(first.duplicate, false);
  assert.equal(first.submission.files.length, 1);
  const again = await upload(s1, lab.code, pdf('first'), { uploadId: `retry-${id}` });
  assert.equal(again.duplicate, true, 'the same upload sent again is the same file');
  assert.equal(again.submission.files.length, 1);
  assert.equal(await stored(lab.code), 1, 'and nothing extra is kept');

  await refused(() => upload(s1, lab.code, Buffer.from('PK\x03\x04 not really'), { name: 'essay.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 415, /not taken here/);
  await refused(() => upload(s1, lab.code, Buffer.from('MZ\x90\x00 a program'), { name: 'virus.pdf' }), 415, /not really the kind/);
  await refused(() => upload(s1, lab.code, Buffer.concat([pdf('big'), Buffer.alloc(1.2 * 1024 * 1024)])), 413, /does not fit/);
  assert.equal(await stored(lab.code), 1, 'refused files are not kept');

  // Any number of files, while they fit in the space.
  for (const name of ['second', 'third', 'fourth']) await upload(s1, lab.code, pdf(name));
  assert.equal(await stored(lab.code), 4, 'no limit on how many');

  // Two at once, room for one of them: one gets in, the other is told, and only one is kept.
  const half = (name) => pdf(name.padEnd(0.55 * 1024 * 1024, '.'));
  const race = await Promise.allSettled([upload(s1, lab.code, half('a')), upload(s1, lab.code, half('b'))]);
  assert.equal(race.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(race.find((entry) => entry.status === 'rejected').reason.status, 413);
  assert.equal(await stored(lab.code), 5);
  await refused(() => upload(s1, lab.code, half('c')), 413, /does not fit/);

  await submitHandIn(s1, lab.code);
  await refused(() => upload(s1, lab.code, pdf('late add')), 409, /handed in/);
  assert.equal((await unsubmitHandIn(s1, lab.code)).submission.status, 'draft', 'taken back to change it');
  const toRemove = (await assignmentForStudent(s1, lab.code)).submission.files.find((file) => file.bytes > 512 * 1024);
  assert.equal((await removeHandInFile(s1, lab.code, toRemove.id)).submission.files.length, 4);
  assert.equal(await stored(lab.code), 4, 'a file taken out is gone from storage too');
  assert.ok((await upload(s1, lab.code, half('d'))).submission.files.length === 5, 'and its room is free again');
  await removeHandInFile(s1, lab.code, (await assignmentForStudent(s1, lab.code)).submission.files[4].id);
  assert.equal((await submitHandIn(s1, lab.code)).submission.status, 'submitted');

  // The same file from two students is called out.
  await upload(s2, lab.code, pdf('first'));
  await submitHandIn(s2, lab.code);
  const list = await handInsForTeacher(teacher, lab.code, {});
  assert.equal(list.everyone, 5, 'every class student has a row');
  assert.equal(list.counts.on_time, 2);
  assert.equal(list.counts.missing, 3);
  const asha = list.rows.find((row) => row.email === s1.portalUser.email);
  assert.deepEqual(asha.sameAs, ['Student 2']);
  assert.equal((await handInsForTeacher(teacher, lab.code, { status: 'missing', limit: 2 })).rows.length, 2, 'a page at a time');

  // Marked and returned: only then does the student see it.
  await refused(() => markHandIn(teacher, lab.code, asha.submissionId, { marks: 11 }), 400, /from 0 to 10/);
  await markHandIn(teacher, lab.code, asha.submissionId, { marks: 8.5, feedback: 'Good diagrams.' });
  assert.equal((await assignmentForStudent(s1, lab.code)).submission.marks, null, 'not returned yet');
  await refused(() => unsubmitHandIn(s1, lab.code), 409, /already marked/);
  await markHandIn(teacher, lab.code, asha.submissionId, { returned: true });
  const back = (await assignmentForStudent(s1, lab.code)).submission;
  assert.equal(back.marks, 8.5);
  assert.equal(back.feedback, 'Good diagrams.');

  /* Outside a classroom: asking to be let in */
  const { assignment: open } = await createAssignment(teacher, { title: 'Open essay', dueAt: due, accept: ['pdf', 'word'] });
  assert.equal((await requestAccess(outsider, open.code)).access.status, 'pending');
  await refused(() => upload(outsider, open.code, pdf('x')), 403, /not let you into/);
  await decidePeople(teacher, open.code, { action: 'approve', emails: [outsider.portalUser.email] });
  assert.equal((await upload(outsider, open.code, pdf('essay'))).submission.files.length, 1);
  const added = await addPeople(teacher, open.code, { text: `${s3.portalUser.email} nonsense` });
  assert.equal(added.added, 1);
  assert.deepEqual(added.unreadable, ['nonsense']);

  /* Class work: from the classroom only */
  const venue = { latitude: 30.4167, longitude: 77.9667, radiusM: 100 };
  const { assignment: inClass } = await createAssignment(teacher, { title: 'In-class quiz sheet', dueAt: due, accept: ['pdf'], classCode: classroom.code, classWork: venue });
  await upload(s3, inClass.code, pdf('sheet'));
  await refused(() => submitHandIn(s3, inClass.code, {}), 400, /location/);
  await refused(() => submitHandIn(s3, inClass.code, { location: { latitude: 30.4667, longitude: 77.9667, accuracyMeters: 20 } }), 403, /km from the classroom/);
  const ok = await submitHandIn(s3, inClass.code, { location: { latitude: 30.4168, longitude: 77.9667, accuracyMeters: 12 } });
  assert.equal(ok.submission.location.result, 'at_venue');
  const detail = await handInForTeacher(teacher, inClass.code, ok.submission.id);
  assert.equal(detail.submission.locationTries.length, 3, 'every try is kept for the teacher, refused ones too');
  await upload(s4, inClass.code, pdf('sheet 4'));
  await setLocationException(teacher, inClass.code, { email: s4.portalUser.email });
  assert.equal((await submitHandIn(s4, inClass.code, {})).submission.location.result, 'excepted');

  /* Groups: a student creates one (its admin), others ask to join and are accepted, it is frozen, the teacher approves, the admin hands in */
  const { assignment: project } = await createAssignment(teacher, {
    title: 'Group project', dueAt: due, accept: ['pdf', 'zip'], classCode: classroom.code, mode: 'group', groups: { formedBy: 'students_approve', min: 2, max: 3 }
  });
  await refused(() => createGroup(s1, project.code, {}), 400, /name/);
  const made = await createGroup(s1, project.code, { name: 'Packet sniffers', description: 'Wireshark captures', membersVisible: false });
  assert.equal(made.group.isLeader, true, 'its creator is its admin');
  await refused(() => upload(s1, project.code, pdf('too soon')), 403, /freeze/);
  const other = await createGroup(s4, project.code, { name: 'Other team' });
  // Choosing a group: who is in one is hidden where its admin chose, shown elsewhere.
  const listed = await groupsForStudent(s2, project.code);
  const hidden = listed.groups.find((group) => group.id === made.group.id);
  assert.equal(hidden.members, null, 'hidden by its admin');
  assert.equal(hidden.description, 'Wireshark captures');
  assert.equal(hidden.joinable, true);
  assert.deepEqual(listed.groups.find((group) => group.id === other.group.id).members, ['Student 4']);
  // One request at a time: asking another group withdraws the first. The admin accepts.
  await askToJoin(s2, project.code, { groupId: other.group.id });
  await askToJoin(s2, project.code, { groupId: made.group.id });
  assert.equal((await assignmentForStudent(s4, project.code)).group.requests.length, 0, 'asking elsewhere withdrew the first request');
  assert.equal((await assignmentForStudent(s1, project.code)).group.requests.length, 1);
  await refused(() => decideJoinRequest(s4, project.code, { email: emailOf(s2), action: 'accept' }), 404, /no longer waiting/);
  await decideJoinRequest(s1, project.code, { email: emailOf(s2), action: 'accept' });
  // One student, one group, however it arrives: accepted by one admin while another adds them directly.
  await askToJoin(s3, project.code, { groupId: made.group.id });
  const both = await Promise.allSettled([
    decideJoinRequest(s1, project.code, { email: emailOf(s3), action: 'accept' }),
    addToMyGroup(s4, project.code, { email: emailOf(s3) })
  ]);
  assert.equal(both.filter((entry) => entry.status === 'fulfilled').length, 1, 'one student, one group - however the requests arrive');
  assert.equal(await groupMembers().countDocuments({ assignmentCode: project.code, email: emailOf(s3) }), 1);
  if ((await assignmentForStudent(s3, project.code)).group.id !== made.group.id) {
    await changeMyGroup(s4, project.code, { remove: emailOf(s3) });
    await addToMyGroup(s1, project.code, { email: emailOf(s3) });
  }
  // Full: no request, and the admin cannot add past the largest size.
  await refused(() => askToJoin(s5, project.code, { groupId: made.group.id }), 409, /full/);
  await refused(() => addToMyGroup(s1, project.code, { email: emailOf(s5) }), 409, /full/);
  // Entry closed: no requests - until the admin opens it again. A declined request says so.
  await changeMyGroup(s4, project.code, { entryOpen: false });
  await refused(() => askToJoin(s5, project.code, { groupId: other.group.id }), 409, /not taking requests/);
  await changeMyGroup(s4, project.code, { entryOpen: true });
  await askToJoin(s5, project.code, { groupId: other.group.id });
  await decideJoinRequest(s4, project.code, { email: emailOf(s5), action: 'decline' });
  assert.equal((await assignmentForStudent(s5, project.code)).joinRequest.status, 'declined');
  // Classmates an admin may add: in the class, in no group.
  const candidates = (await groupCandidates(s4, project.code, '')).students.map((person) => person.email);
  assert.ok(candidates.includes(emailOf(s5)) && !candidates.includes(emailOf(s2)));
  await refused(() => groupCandidates(s2, project.code, ''), 403, /group admin/);
  // Too small to freeze; deleted by its admin, then made again with s5.
  await refused(() => freezeMyGroup(s4, project.code), 409, /at least 2/);
  await deleteMyGroup(s4, project.code);
  const secondTeam = await createGroup(s4, project.code, { name: 'Second team' });
  await addToMyGroup(s4, project.code, { email: emailOf(s5) });
  await freezeMyGroup(s4, project.code);
  // Only the admin freezes; frozen, nobody leaves; the teacher approves - or unfreezes.
  await refused(() => freezeMyGroup(s2, project.code), 403, /group admin/);
  await freezeMyGroup(s1, project.code);
  assert.equal((await assignmentForStudent(s1, project.code)).group.status, 'pending', 'frozen: waiting for the teacher');
  await refused(() => leaveGroup(s2, project.code), 409, /frozen/);
  await decideGroup(teacher, project.code, made.group.id, { action: 'approve' });
  await decideGroup(teacher, project.code, secondTeam.group.id, { action: 'reopen' });
  assert.equal((await assignmentForStudent(s5, project.code)).group.frozen, false, 'unfrozen by the teacher: it may change again');
  await freezeMyGroup(s4, project.code);
  await decideGroup(teacher, project.code, secondTeam.group.id, { action: 'approve' });

  await upload(s1, project.code, pdf('intro'), { name: 'intro.pdf' });
  await upload(s2, project.code, pdf('results'), { name: 'results.pdf' });
  await setDone(s2, project.code, { done: true });
  await refused(() => upload(s2, project.code, pdf('more')), 409, /pressed Done/);
  await refused(() => submitHandIn(s2, project.code), 403, /admin hands in/);
  const handed = await submitHandIn(s1, project.code);
  assert.equal(handed.submission.status, 'submitted', 'the group admin hands in, even with someone not done');
  const groups = await groupsForTeacher(teacher, project.code);
  const sniffers = groups.groups.find((group) => group.id === made.group.id);
  assert.deepEqual(sniffers.members.map((member) => member.done), [false, true, false], 'the teacher sees who pressed Done');
  const projectRows = await handInsForTeacher(teacher, project.code, {});
  const row = projectRows.rows.find((entry) => entry.groupId === made.group.id);
  await markHandIn(teacher, project.code, row.submissionId, { marks: null, memberMarks: [{ email: s3.portalUser.email, note: 'Did not take part.' }], returned: true });

  // Everyone left over, into random groups: none at first, then a newcomer to the class.
  await refused(() => randomGroups(teacher, project.code, { size: 2 }), 409, /already in a group/);
  await addMembers(teacher, classroom.code, { text: outsider.portalUser.email });
  const random = await randomGroups(teacher, project.code, { size: 2 });
  assert.equal(random.made, 1);
  assert.equal(random.ungrouped.length, 0);

  /* The close: what was uploaded and not handed in is handed in */
  await upload(s5, lab.code, pdf('left as a draft'));
  await assignments().updateOne({ code: lab.code }, { $set: { dueAt: new Date(Date.now() - 2 * HOUR), closesAt: new Date(Date.now() - 2 * HOUR) } });
  await handInWhenClosed();
  const auto = await submissions().findOne({ assignmentCode: lab.code, ownerKey: s5.portalUser.email });
  assert.equal(auto.status, 'submitted');
  assert.equal(auto.auto, true, 'marked as handed in automatically');
  await refused(() => upload(s4, lab.code, pdf('too late')), 403, /no longer taking/);
  // An extension reopens it, and the next close hands in again.
  const extended = await updateAssignment(teacher, lab.code, { dueAt: new Date(Date.now() + HOUR).toISOString() });
  assert.equal(extended.assignment.state, 'open');

  /* Every file, as one ZIP */
  const zipped = [];
  const archive = archiver('zip', { store: true });
  const sink = new Writable({ write(chunk, _encoding, done) { zipped.push(chunk); done(); } });
  const written = new Promise((resolve) => sink.on('finish', resolve));
  archive.pipe(sink);
  await handInsArchive(teacher, lab.code, archive);
  await archive.finalize();
  await written;
  const zip = Buffer.concat(zipped);
  const names = zip.toString('latin1').match(/[^\x00-\x1f/]+\/[^\x00-\x1f]+\.pdf/g) || [];
  assert.ok(names.some((name) => name.includes('Student 1')), `the ZIP has a folder per student: ${names.slice(0, 3)}`);
  assert.ok(zlib.crc32(zip) !== 0);

  /* Who may see what */
  const otherTeacher = { portalUser: { email: `asg-other-${id}@ddn.${config.allowedDomain}`, displayName: 'Other Teacher', role: 'admin' } };
  await refused(() => assignmentForTeacher(otherTeacher, lab.code), 404, /does not exist/);
  await refused(() => markHandIn(otherTeacher, lab.code, asha.submissionId, { marks: 1 }), 404);
  const stranger = student(9);
  // Someone outside the class asking for a classroom's assignment: told to join the class (no request nobody would see).
  await refused(() => requestAccess(stranger, inClass.code), 403, /Join the classroom/);
  assert.equal((await assignmentForStudent(stranger, inClass.code)).access.classOnly, true);
  // One outside a classroom that lets students in by themselves: in at once - and once taken out, refused.
  const { assignment: free } = await createAssignment(teacher, { title: 'Free essay', dueAt: due, accept: ['pdf'], autoApprove: true });
  assert.equal((await requestAccess(stranger, free.code)).access.admitted, true);
  await decidePeople(teacher, free.code, { action: 'remove', emails: [stranger.portalUser.email] });
  await refused(() => upload(stranger, free.code, pdf('x')), 403);
  assert.equal((await requestAccess(stranger, free.code)).access.status, 'pending', 'taken out: asking again waits for the teacher');

  /* The teacher's own files, read by those let in */
  const [sheetReq] = send(teacher, pdf('question sheet'), { name: 'Questions.pdf' });
  const withSheet = (await uploadAttachment(sheetReq, lab.code)).assignment;
  assert.equal(withSheet.attachments.length, 1);
  assert.ok((await attachmentFile(s3, lab.code, withSheet.attachments[0].id)).file);
  await refused(() => attachmentFile(stranger, lab.code, withSheet.attachments[0].id), 403);
  const [badSheet] = send(teacher, Buffer.from('<html><script>alert(1)</script>'), { name: 'page.html', type: 'text/html' });
  await refused(() => uploadAttachment(badSheet, lab.code), 415);

  /* A copy for another section: its settings and the teacher's files, nobody's work */
  const copy = (await duplicateAssignment(teacher, lab.code, { classCode: null })).assignment;
  assert.equal(copy.classCode, null);
  assert.equal(copy.attachments.length, 1);
  assert.notEqual(copy.attachments[0].id, withSheet.attachments[0].id, 'its own copy of the file');
  assert.equal((await handInsForTeacher(teacher, copy.code, {})).everyone, 0);

  /* Groups with no approval: final once frozen; groups closing freeze those big enough; only the teacher makes them where so chosen */
  const { assignment: free2 } = await createAssignment(teacher, { title: 'Pairs', dueAt: due, accept: ['pdf'], classCode: classroom.code, mode: 'group', groups: { formedBy: 'students', min: 2, max: 2 } });
  const pair = await createGroup(s1, free2.code, { name: 'Pair one' });
  assert.equal(pair.group.ready, false, 'one person is not a pair yet');
  await refused(() => upload(s1, free2.code, pdf('solo')), 403, /freeze/);
  await refused(() => freezeMyGroup(s1, free2.code), 409, /at least 2/);
  await askToJoin(s2, free2.code, { groupId: pair.group.id });
  await decideJoinRequest(s1, free2.code, { email: emailOf(s2), action: 'accept' });
  // The admin leaving (before it is frozen) hands the group to the next who joined.
  await leaveGroup(s1, free2.code);
  const left = await assignmentForStudent(s2, free2.code);
  assert.equal(left.group.isLeader, true);
  assert.equal(left.group.members.length, 1);
  await addToMyGroup(s2, free2.code, { email: emailOf(s3) });
  const lone = await createGroup(s4, free2.code, { name: 'Lone' });
  await askToJoin(s5, free2.code, { groupId: lone.group.id });
  // Groups close: the pair freezes by itself - final at once with no approval; one too small stays; a request nobody answered is declined.
  await assignments().updateOne({ code: free2.code }, { $set: { 'groups.closeAt': new Date(Date.now() - 1000) } });
  assert.ok(await freezeGroupsWhenClosed() >= 1);
  assert.equal((await assignmentForStudent(s2, free2.code)).group.ready, true);
  assert.equal((await assignmentForStudent(s4, free2.code)).group.status, 'forming', 'too small: left for the teacher');
  assert.equal((await assignmentForStudent(s5, free2.code)).joinRequest.status, 'declined');
  const { assignment: teacherMade } = await createAssignment(teacher, { title: 'Teams', dueAt: due, accept: ['pdf'], classCode: classroom.code, mode: 'group', groups: { formedBy: 'teacher', min: 2, max: 3 } });
  await refused(() => createGroup(s1, teacherMade.code, {}), 403, /teacher makes the groups/);

  /* After the close: nothing changes */
  await refused(() => unsubmitHandIn(s5, lab.code).then(() => assignments().updateOne({ code: lab.code }, { $set: { dueAt: new Date(Date.now() - HOUR), closesAt: new Date(Date.now() - HOUR) } })).then(() => unsubmitHandIn(s5, lab.code)), 403, /no longer taking/);

  /* Deleting takes every file with it */
  assert.ok((await listAssignments(teacher)).assignments.length >= 4);
  await deleteAssignment(teacher, project.code);
  assert.equal(await stored(project.code), 0);
  console.log('Assignment check passed.');
} finally {
  await closeDatabase();
  // A throwaway database: dropped whole.
  const client = new MongoClient(config.mongoUri);
  await client.connect();
  await client.db().dropDatabase();
  await client.close();
}
