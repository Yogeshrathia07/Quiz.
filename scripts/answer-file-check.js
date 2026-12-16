/**
 * End-to-end check of file-upload questions against a real MongoDB: a test
 * with one, drawn as a short answer in the question mix; a student adds
 * files (checked for kind and size, a retry never a second copy, two at once
 * never past the limit), takes one out, and a file begun before the time ran
 * out still lands - marked late - while one begun after does not. The
 * teacher sees the files to mark; a restarted paper and a deleted test take
 * their files with them.
 *
 *   npm run test:answer-files
 *
 * It never touches the real data: it runs on a database of its own, next to
 * the one in MONGODB_URI, and drops it at the end.
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { MongoClient } from 'mongodb';

const real = new URL(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/campus_quiz');
real.pathname = `/answer_file_check_${Date.now()}`;
process.env.MONGODB_URI = real.toString();

const { config } = await import('../src/config.js');
const { bucketFiles, closeDatabase, initializeDatabase, registrations, tests } = await import('../src/db/index.js');
const { testDocByCode } = await import('../src/data/test-repository.js');
const { PublicTestError } = await import('../src/lib/errors.js');
const { createTest } = await import('../src/services/test-service.js');
const { registerForTest } = await import('../src/services/registration-service.js');
const { addAnswerFile, answerFileForTeacher, getAttempt, removeAnswerFile, saveAnswer, startAttempt, submitAttemptForStudent } = await import('../src/services/attempt-service.js');
const { decideRegistration, deleteTest, manualReview, restartAttempt, startTest } = await import('../src/services/admin-service.js');
const { testForEditing } = await import('../src/services/paper-service.js');

config.redis.testCacheMs = 0;
const id = `${Date.now()}`;
const admin = { portalUser: { email: `files-admin-${id}@ddn.${config.allowedDomain}`, displayName: 'Files Admin', role: 'admin' } };
const student = { portalUser: { email: `files-${id}@${config.studentDomain}`, displayName: 'Files Student', role: 'student' } };

async function refused(action, status, pattern) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof PublicTestError, `expected a refusal, got ${error?.stack || error}`);
    assert.equal(error.status, status, error.message);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

let n = 0;
const nextId = () => `file-${id}-${(n += 1)}`;
/** A file as the paper sends it: its bytes as the body, name and type in headers, when it was picked. */
const sending = (request, bytes, { name = 'working.pdf', type = 'application/pdf', madeAt = Date.now() } = {}) => Object.assign(Readable.from([bytes]), {
  ...request,
  headers: { 'x-file-name': encodeURIComponent(name), 'x-file-type': type, 'x-made-at': String(madeAt), 'content-length': String(bytes.length) }
});
const pdf = (text) => Buffer.from(`%PDF-1.7\n${text}\ntrailer<<>>\n%%EOF`);
const storedFor = (code) => bucketFiles('answerFiles').countDocuments({ 'metadata.testCode': code });

await initializeDatabase();
try {
  const created = await createTest(admin, {
    title: `Files ${id}`,
    instructions: 'Show your working.',
    opensAt: new Date().toISOString(),
    // The file question is drawn as a short answer.
    questionMix: { mcq: 1, msq: 0, short: 1 },
    fullscreenExitLimit: 3,
    fullscreenAbsenceLimitSeconds: 0,
    shuffleQuestions: false,
    locationRequired: false,
    resultReleaseMode: 'admin',
    questions: [
      { prompt: 'Which structure is FIFO?', type: 'mcq', options: ['Stack', 'Queue'], correctOptions: ['1'] },
      { prompt: 'Photograph your working for the proof.', type: 'file', upload: { accept: ['pdf', 'pictures'], maxFiles: 2, maxMB: 1 } }
    ]
  });
  const code = created.test.code;
  const editing = await testForEditing(admin, code);
  const fileQuestion = editing.questions.find((question) => question.upload);
  assert.equal(fileQuestion.type, 'short', 'kept as a short answer with its rules, as the editor keeps it');
  assert.deepEqual(fileQuestion.upload, { accept: ['pdf', 'pictures'], maxFiles: 2, maxMB: 1, camera: 'allowed' }, 'the editor gets it back as a file question');

  const response = { cookies: new Map(), cookie(name, value) { this.cookies.set(name, value); } };
  await registerForTest(student, response, code, { sapId: String(700_000_000 + (Number(id) % 99_999_999)) });
  const registration = (await testDocByCode(code)).registrations[0];
  await decideRegistration(admin, code, registration.id, 'approve');
  await startTest(admin, code);
  const seated = { ...student, signedCookies: { [`test_access_${code}`]: response.cookies.get(`test_access_${code}`) } };
  const attempt = await startAttempt(seated, code);
  const onPaper = attempt.questions.find((question) => question.type === 'file');
  assert.ok(onPaper, 'the file question is on the paper');
  assert.deepEqual(onPaper.files, []);
  assert.equal(onPaper.upload.maxFiles, 2);
  const qid = onPaper.id;

  await refused(() => saveAnswer(seated, attempt.id, { questionId: qid, answerText: 'typed instead' }), 400, /answered with a file/);
  const sameId = nextId();
  const first = await addAnswerFile(sending(seated, pdf('page 1')), attempt.id, qid, sameId);
  assert.equal(first.files.length, 1);
  assert.equal(first.duplicate, false);
  assert.equal((await addAnswerFile(sending(seated, pdf('page 1')), attempt.id, qid, sameId)).duplicate, true, 'sent again: the same file');
  await refused(() => addAnswerFile(sending(seated, Buffer.from('PK\x03\x04'), { name: 'a.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), attempt.id, qid, nextId()), 415, /not taken here/);
  await refused(() => addAnswerFile(sending(seated, Buffer.concat([pdf('big'), Buffer.alloc(1.5 * 1024 * 1024)])), attempt.id, qid, nextId()), 413);
  assert.equal(await storedFor(code), 1, 'refused files are not kept');

  // One place left, two at once: one gets in.
  const race = await Promise.allSettled([
    addAnswerFile(sending(seated, pdf('page 2')), attempt.id, qid, nextId()),
    addAnswerFile(sending(seated, pdf('page 3')), attempt.id, qid, nextId())
  ]);
  assert.equal(race.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(race.find((entry) => entry.status === 'rejected').reason.status, 409);
  assert.equal(await storedFor(code), 2);

  const paper = await getAttempt(seated, code);
  const shown = paper.questions.find((question) => question.id === qid);
  assert.equal(shown.files.length, 2);
  assert.equal(shown.answered, true);
  const removed = await removeAnswerFile(seated, attempt.id, qid, shown.files[1].id);
  assert.equal(removed.files.length, 1);
  assert.equal(await storedFor(code), 1, 'a file taken out is gone from storage');

  // The time ran out - past the 90 s every answer in flight gets - with one upload on its way (the server
  // saw it begin before the end) and another begun after.
  const inFlight = nextId();
  await registrations().updateOne({ testCode: code, id: registration.id }, { $push: { 'attempt.fileIntents': { uploadId: inFlight, questionId: qid, at: new Date(Date.now() - 130_000) } } });
  await tests().updateOne({ code }, { $set: { endsAt: new Date(Date.now() - 120_000) } });
  const late = await addAnswerFile(sending(seated, pdf('page 2, slow phone')), attempt.id, qid, inFlight);
  assert.equal(late.late, true, 'begun in time: taken, marked late');
  assert.ok(late.file.late, 'with when it began and when it came');
  await refused(() => addAnswerFile(sending(seated, pdf('after')), attempt.id, qid, nextId()), 409);

  await submitAttemptForStudent(seated, attempt.id);
  const review = await manualReview(admin, code, registration.id);
  const toMark = review.answers.find((answer) => answer.questionId === qid);
  assert.equal(toMark.files.length, 2, 'the teacher sees the files to mark');
  assert.equal(toMark.marks, null, 'and marks them by hand');
  const opened = await answerFileForTeacher(admin, code, registration.id, toMark.files[0].id);
  const bytes = await new Promise((resolve, reject) => {
    const parts = [];
    opened.stream.on('data', (part) => parts.push(part)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject);
  });
  assert.equal(bytes.toString(), pdf('page 1').toString(), 'the file is the one handed in');

  // A restarted paper starts blank: its old files go.
  await tests().updateOne({ code }, { $set: { endsAt: new Date(Date.now() + 3_600_000) } });
  await restartAttempt(admin, code, registration.id);
  assert.equal(await storedFor(code), 0);
  await deleteTest(admin, code);
  assert.equal(await storedFor(code), 0);
  console.log('Answer file check passed.');
} finally {
  await closeDatabase();
  const client = new MongoClient(config.mongoUri);
  await client.connect();
  await client.db().dropDatabase();
  await client.close();
}
