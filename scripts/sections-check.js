/**
 * End-to-end check of quiz sections against a real MongoDB (domain/sections.js):
 * one at a time (answer any N, the open section only, moving on, a section's
 * time running out, waiting for a clock start, the record and the Excel
 * Sections sheet), moved between freely, editing a running test, and a copy.
 * Run it with `npm run test:sections`, against a throwaway database
 * (MONGODB_URI=mongodb://127.0.0.1:27017/<throwaway>). It removes what it made.
 */
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { closeDatabase, initializeDatabase, registrations, studentProfiles, tests } from '../src/db/index.js';
import { invalidateTestCache, testDocByCode } from '../src/data/test-repository.js';
import { PublicTestError } from '../src/lib/errors.js';
import { createTest } from '../src/services/test-service.js';
import { registerForTest } from '../src/services/registration-service.js';
import { getAttempt, nextQuestionInSection, nextSection, saveAnswer, startAttempt, submitAttemptForStudent } from '../src/services/attempt-service.js';
import { adminExportData, decideRegistration, duplicateTest, registrationAnalysis, startTest } from '../src/services/admin-service.js';
import { saveTestPaper, testForEditing } from '../src/services/paper-service.js';
import { buildTestSpreadsheet } from '../src/export/spreadsheet.js';
import { config } from '../src/config.js';

config.brevo.apiKey = '';
config.redis.testCacheMs = 0;
// No answer is taken late here: a refused answer stays refused.
config.lateAnswerMinutes = 0;

const identifier = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
const studentEmail = `sections-${identifier}@${config.studentDomain}`;
const adminReq = { portalUser: { email: `sections-admin-${identifier}@${config.allowedDomain}`, displayName: 'Sections Admin', role: 'admin' } };
const studentReq = { portalUser: { email: studentEmail, displayName: 'Sections Student', role: 'student' } };
const sapId = String(100_000_000 + (Date.now() % 890_000_000));
const createdCodes = [];
const MIN = 60_000;

const mcq = (prompt, sectionId) => ({ prompt, type: 'mcq', options: ['Right', 'Wrong'], correctOptions: ['0'], sectionId });

async function expectCode(action, status, code) {
  await assert.rejects(action, (error) => error instanceof PublicTestError && error.status === status && (!code || error.code === code), `expected ${status} ${code || ''}`);
}

async function seat(code) {
  const cookies = new Map();
  await registerForTest(studentReq, { cookie: (name, value) => cookies.set(name, value) }, code, { sapId });
  const doc = await testDocByCode(code);
  const registration = doc.registrations.find((entry) => entry.collegeEmail === studentEmail);
  await decideRegistration(adminReq, code, registration.id, 'approve');
  return { ...studentReq, signedCookies: { [`test_access_${code}`]: cookies.get(`test_access_${code}`) } };
}

/** Moves one section's clock times on the stored test, as the clock moving on would. */
async function setSectionTimes(code, index, fields) {
  const set = Object.fromEntries(Object.entries(fields).map(([key, value]) => [`sections.${index}.${key}`, value]));
  await tests().updateOne({ code }, { $set: set });
  await invalidateTestCache(code);
}

async function make(payload) {
  const created = await createTest(adminReq, payload);
  createdCodes.push(created.test.code);
  return created.test.code;
}

await initializeDatabase();
try {
  /* ------------------------------------------------------ one at a time */
  const now = Date.now();
  const code = await make({
    title: `Sections ${identifier}`,
    endMode: 'manual',
    shuffleQuestions: false,
    sectionsInOrder: true,
    questions: [mcq('Part A one', 1), mcq('Part A two', 1), mcq('Part B one', 2), mcq('Part C one', 3)],
    sections: [
      { id: 1, name: 'Part A', mix: { mcq: 2 }, answerLimit: 1, timeMode: 'minutes', minutes: 10 },
      { id: 2, name: 'Part B', mix: { mcq: 1 }, timeMode: 'clock', startsAt: new Date(now - MIN).toISOString(), endsAt: new Date(now + 30 * MIN).toISOString() },
      { id: 3, name: 'Part C', mix: { mcq: 1 } }
    ]
  });
  const stored = await testDocByCode(code);
  assert.equal(stored.questionCount, 4);
  assert.equal(stored.strictTiming, false);
  assert.deepEqual(stored.sections.map((section) => section.timeMode), ['minutes', 'clock', 'none']);

  const student = await seat(code);
  await startTest(adminReq, code);
  let attempt = await startAttempt(student, code);
  assert.equal(attempt.section.name, 'Part A');
  assert.equal(attempt.section.endsSection, true, 'Part A ends before the paper does');
  assert.deepEqual(attempt.questions.map((question) => question.number), [1, 2], 'only Part A is sent');
  const [aOne, aTwo] = attempt.questions.map((question) => question.id);
  const bOne = stored.questions.find((question) => question.prompt === 'Part B one').id;

  attempt = await saveAnswer(student, attempt.id, { questionId: aOne, selectedOptions: ['0'] });
  await expectCode(() => saveAnswer(student, attempt.id, { questionId: aTwo, selectedOptions: ['0'] }), 409, 'ANSWER_LIMIT');
  await expectCode(() => saveAnswer(student, attempt.id, { questionId: bOne, selectedOptions: ['0'] }), 409, 'SECTION_CLOSED');
  // Changing the answer given, or clearing it, is never held back.
  attempt = await saveAnswer(student, attempt.id, { questionId: aOne, selectedOptions: ['1'] });
  attempt = await saveAnswer(student, attempt.id, { questionId: aOne, selectedOptions: ['0'] });
  // Its time is not up: the device cannot move it on "because time ran out".
  await expectCode(() => nextSection(student, attempt.id, { sectionId: 1, auto: true }), 409, 'SECTION_OPEN');

  attempt = await nextSection(student, attempt.id, { sectionId: 1 });
  assert.equal(attempt.section.name, 'Part B');
  assert.deepEqual(attempt.questions.map((question) => question.id), [bOne]);
  // A repeated move for Part A changes nothing.
  attempt = await nextSection(student, attempt.id, { sectionId: 1 });
  assert.equal(attempt.section.name, 'Part B');
  await expectCode(() => saveAnswer(student, attempt.id, { questionId: aTwo, selectedOptions: ['0'] }), 409, 'SECTION_CLOSED');
  attempt = await saveAnswer(student, attempt.id, { questionId: bOne, selectedOptions: ['0'] });

  // Part B's clock end passes: the next look closes it by time and opens Part C.
  await setSectionTimes(code, 1, { startsAt: new Date(Date.now() - 20 * MIN), endsAt: new Date(Date.now() - 10_000) });
  attempt = await getAttempt(student, code);
  assert.equal(attempt.section.name, 'Part C');
  assert.equal(attempt.section.last, true);
  // Part C has no time of its own: a "time ran out" from the device is refused.
  await expectCode(() => nextSection(student, attempt.id, { sectionId: 3, auto: true }), 409, 'SECTION_OPEN');
  attempt = await submitAttemptForStudent(student, attempt.id);
  assert.equal(attempt.status, 'submitted');

  const doc = await testDocByCode(code);
  const registration = doc.registrations.find((entry) => entry.collegeEmail === studentEmail);
  const analysis = await registrationAnalysis(adminReq, code, registration.id);
  assert.deepEqual(analysis.sections.map((section) => [section.name, section.how]), [['Part A', 'student'], ['Part B', 'time'], ['Part C', 'submitted']]);
  assert.deepEqual(analysis.sections.map((section) => section.score), [1, 1, 0]);
  assert.equal(analysis.answers[0].section, 'Part A');

  const exported = await adminExportData(adminReq, code);
  assert.equal(exported.sectionRows.length, 3);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await buildTestSpreadsheet(exported));
  const sheet = workbook.getWorksheet('Sections');
  assert.ok(sheet, 'the export has a Sections sheet');
  assert.equal(sheet.getRow(5).getCell(4).value, 'Part A');
  assert.equal(sheet.getRow(6).getCell(13).value, 'Time ran out');

  /* --------------------------------------------- waiting for a clock start */
  const later = Date.now();
  const waitCode = await make({
    title: `Sections wait ${identifier}`,
    endMode: 'manual',
    sectionsInOrder: true,
    questions: [mcq('First part', 1), mcq('Second part', 2)],
    sections: [
      { id: 1, name: 'First', mix: { mcq: 1 }, timeMode: 'clock', startsAt: new Date(later - MIN).toISOString(), endsAt: new Date(later + 20 * MIN).toISOString() },
      { id: 2, name: 'Second', mix: { mcq: 1 }, timeMode: 'clock', startsAt: new Date(later + 20 * MIN).toISOString(), endsAt: new Date(later + 40 * MIN).toISOString() }
    ]
  });
  const waiter = await seat(waitCode);
  await startTest(adminReq, waitCode);
  let waiting = await startAttempt(waiter, waitCode);
  waiting = await nextSection(waiter, waiting.id, { sectionId: 1 });
  assert.equal(waiting.section.waiting, true, 'finished early: waits for its clock start');
  assert.equal(waiting.section.name, 'Second');
  assert.deepEqual(waiting.questions, [], 'nothing of it before it opens');
  await setSectionTimes(waitCode, 1, { startsAt: new Date(Date.now() - 1000) });
  waiting = await getAttempt(waiter, waitCode);
  assert.equal(waiting.section.waiting, false);
  assert.equal(waiting.questions.length, 1);
  // Its time runs out on the device: the last section's end hands the paper in.
  await setSectionTimes(waitCode, 1, { endsAt: new Date(Date.now() - 2_000) });
  waiting = await nextSection(waiter, waiting.id, { sectionId: 2, auto: true });
  assert.equal(waiting.status, 'submitted');
  assert.equal(waiting.submittedBy, 'time');

  /* ------------------------------------------------ moved between freely */
  const freeCode = await make({
    title: `Sections free ${identifier}`,
    endMode: 'manual',
    shuffleQuestions: false,
    questions: [mcq('Free one', 1), mcq('Free two', 1), mcq('Free three', 2)],
    sections: [{ id: 1, name: 'One', mix: { mcq: 2 }, answerLimit: 1, timeMode: 'minutes', minutes: 5 }, { id: 2, name: 'Two', mix: { mcq: 1 } }]
  });
  const freeDoc = await testDocByCode(freeCode);
  assert.equal(freeDoc.sections[0].timeMode, 'none', 'no section times while students move freely');
  const free = await seat(freeCode);
  await startTest(adminReq, freeCode);
  let paper = await startAttempt(free, freeCode);
  assert.equal(paper.section, null);
  assert.equal(paper.questions.length, 3, 'the whole paper');
  assert.deepEqual(paper.questions.map((question) => question.sectionId), [1, 1, 2]);
  paper = await saveAnswer(free, paper.id, { questionId: paper.questions[2].id, selectedOptions: ['0'] });
  paper = await saveAnswer(free, paper.id, { questionId: paper.questions[0].id, selectedOptions: ['0'] });
  await expectCode(() => saveAnswer(free, paper.id, { questionId: paper.questions[1].id, selectedOptions: ['0'] }), 409, 'ANSWER_LIMIT');
  await expectCode(() => nextSection(free, paper.id, { sectionId: 1 }), 409, 'NOT_IN_ORDER');

  /* ----------------------------------- editing: sections fixed once started */
  const editing = await testForEditing(adminReq, freeCode);
  assert.deepEqual(editing.questions.map((question) => question.sectionId), [1, 1, 2]);
  await saveTestPaper(adminReq, freeCode, {
    applyTo: 'everyone',
    sections: [{ id: 1, name: 'Changed', mix: { mcq: 1 } }],
    sectionsInOrder: true,
    // A question moved to another section is kept where it was.
    questions: editing.questions.map((question, index) => ({ ...question, sectionId: index === 0 ? 2 : question.sectionId }))
  });
  const edited = await testDocByCode(freeCode);
  assert.deepEqual(edited.sections.map((section) => section.name), ['One', 'Two']);
  assert.equal(edited.sectionsInOrder, false);
  assert.deepEqual(edited.questions.filter((question) => !question.retired).map((question) => question.sectionId), [1, 1, 2]);

  /* ------------------------------- a file question keeps its rules on save */
  const fileCode = await make({
    title: `Sections files ${identifier}`,
    endMode: 'manual',
    questions: [mcq('Choice', 1), { prompt: 'Upload your working', type: 'short', sectionId: 2, upload: { accept: ['pictures'], maxFiles: 1, maxMB: 5, camera: 'allowed' } }],
    sections: [{ id: 1, name: 'Choices', mix: { mcq: 1 } }, { id: 2, name: 'Working', mix: { short: 1 } }]
  });
  const fileEditing = await testForEditing(adminReq, fileCode);
  await saveTestPaper(adminReq, fileCode, { title: `Sections files ${identifier}`, questions: fileEditing.questions, sections: fileEditing.test.sections });
  const fileDoc = await testDocByCode(fileCode);
  assert.ok(fileDoc.questions.find((question) => question.prompt === 'Upload your working').upload, 'its upload rules survive an edit');

  /* ------------------------------------- forward only inside a section */
  // One test at a time: the free paper is handed in first.
  await submitAttemptForStudent(free, paper.id);
  const forwardCode = await make({
    title: `Sections forward ${identifier}`,
    endMode: 'manual',
    shuffleQuestions: false,
    sectionsInOrder: true,
    sectionFlow: 'forward',
    questions: [mcq('Forward one', 1), mcq('Forward two', 1), mcq('Forward three', 1), mcq('Back one', 2), mcq('Back two', 2)],
    sections: [{ id: 1, name: 'Forward', mix: { mcq: 3 }, answerLimit: 1 }, { id: 2, name: 'Back and forth', mix: { mcq: 2 }, flow: 'free' }]
  });
  const forwardDoc = await testDocByCode(forwardCode);
  assert.equal(forwardDoc.sectionFlow, 'forward');
  assert.deepEqual(forwardDoc.sections.map((section) => section.flow), [null, 'free']);
  const ids = (prompt) => forwardDoc.questions.find((question) => question.prompt === prompt).id;
  const forwarder = await seat(forwardCode);
  await startTest(adminReq, forwardCode);
  let onward = await startAttempt(forwarder, forwardCode);
  assert.equal(onward.section.forward, true);
  assert.deepEqual(onward.questions.map((question) => question.id), [ids('Forward one')], 'the open question alone');
  await expectCode(() => saveAnswer(forwarder, onward.id, { questionId: ids('Forward two'), selectedOptions: ['0'] }), 409, 'QUESTION_AHEAD');
  onward = await saveAnswer(forwarder, onward.id, { questionId: ids('Forward one'), selectedOptions: ['0'] });
  // A move meant for another question changes nothing.
  onward = await nextQuestionInSection(forwarder, onward.id, { sectionId: 1, at: 1 });
  assert.equal(onward.section.at, 0);
  onward = await nextQuestionInSection(forwarder, onward.id, { sectionId: 1, at: 0 });
  assert.deepEqual([onward.section.at, onward.questions.map((question) => question.id)], [1, [ids('Forward two')]]);
  assert.deepEqual(onward.section.track.map((entry) => entry.answered), [true, false, false]);
  // A double tap does not skip a question.
  onward = await nextQuestionInSection(forwarder, onward.id, { sectionId: 1, at: 0 });
  assert.equal(onward.section.at, 1);
  await expectCode(() => saveAnswer(forwarder, onward.id, { questionId: ids('Forward one'), selectedOptions: ['1'] }), 409, 'QUESTION_LEFT');
  // Answer any 1: the answer left behind still counts.
  await expectCode(() => saveAnswer(forwarder, onward.id, { questionId: ids('Forward two'), selectedOptions: ['0'] }), 409, 'ANSWER_LIMIT');
  onward = await nextQuestionInSection(forwarder, onward.id, { sectionId: 1, at: 1 });
  assert.equal(onward.section.lastQuestion, true);
  await expectCode(() => nextQuestionInSection(forwarder, onward.id, { sectionId: 1, at: 2 }), 409, 'LAST_QUESTION');
  onward = await nextSection(forwarder, onward.id, { sectionId: 1 });
  assert.equal(onward.section.name, 'Back and forth');
  assert.equal(onward.section.forward, false, 'this section says free');
  assert.equal(onward.questions.length, 2);
  await expectCode(() => nextQuestionInSection(forwarder, onward.id, { sectionId: 2, at: 0 }), 409, 'NOT_FORWARD');
  onward = await submitAttemptForStudent(forwarder, onward.id);
  const forwardStored = await testDocByCode(forwardCode);
  const forwardSeat = forwardStored.registrations.find((entry) => entry.collegeEmail === studentEmail);
  assert.deepEqual(forwardSeat.attempt.sections.moves.map((move) => move.questionId), [ids('Forward one'), ids('Forward two')]);
  const forwardAnalysis = await registrationAnalysis(adminReq, forwardCode, forwardSeat.id);
  assert.ok(forwardAnalysis.activity.some((entry) => entry.label === 'Moved on from Q1'));
  assert.ok(forwardAnalysis.activity.some((entry) => entry.label === 'Moved on from Q2' && /not answered/.test(entry.detail)));
  // Fixed once the test runs, like the sections themselves.
  const forwardEditing = await testForEditing(adminReq, forwardCode);
  await saveTestPaper(adminReq, forwardCode, { applyTo: 'everyone', sectionFlow: 'free', sections: forwardEditing.test.sections, sectionsInOrder: true, questions: forwardEditing.questions });
  assert.equal((await testDocByCode(forwardCode)).sectionFlow, 'forward');

  /* -------------------------------------------- a copy runs clock as minutes */
  const copy = await duplicateTest(adminReq, waitCode);
  createdCodes.push(copy.test.code);
  // The first window was 21 minutes; the second's was moved above to end before it began, so it gets the 30-minute fallback.
  assert.deepEqual(copy.test.sections.map((section) => [section.timeMode, section.minutes, section.startsAt]), [['minutes', 21, null], ['minutes', 30, null]]);

  console.log('Sections check passed: one at a time (answer any N, the open section only, moving on, a section closed by its clock, waiting for a clock start, the last section handing the paper in), the record and the Excel Sections sheet, sections moved between freely, forward only inside a section (the open question only, a double tap, answers left behind final, the last question, a section that says free, the Log), sections fixed once a test runs, file questions keeping their rules on save, and copies.');
} finally {
  if (createdCodes.length) {
    await tests().deleteMany({ code: { $in: createdCodes } });
    await registrations().deleteMany({ testCode: { $in: createdCodes } });
  }
  await studentProfiles().deleteMany({ email: studentEmail });
  await closeDatabase();
}
