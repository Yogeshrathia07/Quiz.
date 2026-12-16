import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTest } from '../src/domain/test-builder.js';
import { selectedAttemptQuestions } from '../src/domain/question-bank.js';
import {
  answerLimitProblem, firstSectionState, resolveSections, sectionAnswerDeadline, sectionEndMs, sectionFlowOf, sectionPaper, sectionRecord, takesAnswerInSection
} from '../src/domain/sections.js';
import { attemptView, publicTest } from '../src/domain/presenters.js';
import { lateAnswerDeadline } from '../src/domain/late-answers.js';
import { activityLog } from '../src/domain/activity.js';

const mcq = (prompt, sectionId) => ({ prompt, type: 'mcq', options: ['A', 'B'], correctOptions: ['0'], sectionId });
const MIN = 60_000;

/** A test as stored: questions with ids, as createTest stores them. */
function storedTest(raw) {
  const built = buildTest(raw);
  return {
    code: 'ABC123',
    ...built,
    questions: built.questions.map((question, index) => ({ ...question, id: index + 1, manualGrading: question.type === 'short' })),
    isStarted: true
  };
}

const twoSections = (extra = {}) => ({
  title: 'Sectioned quiz',
  endMode: 'manual',
  shuffleQuestions: false,
  questions: [mcq('Question one', 1), mcq('Question two', 1), mcq('Question three', 1), mcq('Question four', 2), mcq('Question five', 2)],
  sections: [
    { id: 1, name: 'Part A', mix: { mcq: 2, msq: 0, short: 0 }, answerLimit: 1 },
    { id: 2, name: 'Part B', mix: { mcq: 2, msq: 0, short: 0 } }
  ],
  ...extra
});

test('a test without sections builds as it always did', () => {
  const built = buildTest({ title: 'Plain quiz', endMode: 'manual', questions: [mcq('Question one'), mcq('Question two')], questionMix: { mcq: 2, msq: 0, short: 0 } });
  assert.deepEqual(built.sections, []);
  assert.equal(built.sectionsInOrder, false);
  assert.equal(built.questions[0].sectionId, null);
});

test('sections: the mix is theirs added up, answer any N kept, strict timing off', () => {
  const built = buildTest(twoSections({ strictTiming: true }));
  assert.deepEqual(built.questionMix, { mcq: 4, msq: 0, short: 0 });
  assert.equal(built.questionCount, 4);
  assert.equal(built.sections[0].answerLimit, 1);
  assert.equal(built.sections[1].answerLimit, null);
  assert.equal(built.strictTiming, false, 'per-question timers do not combine with sections');
  assert.equal(built.sections[0].timeMode, 'none', 'no times while students move freely');
});

test('sections: every question must be in one, and every section must have questions', () => {
  assert.throws(() => buildTest(twoSections({ questions: [mcq('Question one', 1), mcq('Question two', 9)] })), /Question 2 is not in a section/);
  assert.throws(() => buildTest(twoSections({ questions: [mcq('Question one', 1), mcq('Question two', 1)] })), /Part B has no questions/);
  assert.throws(() => buildTest(twoSections({ sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 }, answerLimit: 5 }, { id: 2, name: 'Part B' }] })), /answer any/);
});

test('sections in order: times are kept, and clock windows must follow one another', () => {
  const at = Date.parse('2030-01-01T10:00:00Z');
  const built = buildTest(twoSections({
    sectionsInOrder: true,
    sections: [
      { id: 1, name: 'Part A', mix: { mcq: 2 }, timeMode: 'minutes', minutes: 20 },
      { id: 2, name: 'Part B', mix: { mcq: 2 }, timeMode: 'clock', startsAt: new Date(at + 30 * MIN).toISOString(), endsAt: new Date(at + 60 * MIN).toISOString() }
    ]
  }));
  assert.equal(built.sections[0].minutes, 20);
  assert.equal(built.estimatedSeconds, 20 * 60 + 30 * 60);
  assert.throws(() => buildTest(twoSections({
    sectionsInOrder: true,
    sections: [
      { id: 1, name: 'Part A', mix: { mcq: 2 }, timeMode: 'clock', endsAt: new Date(at + 40 * MIN).toISOString() },
      { id: 2, name: 'Part B', mix: { mcq: 2 }, timeMode: 'clock', startsAt: new Date(at + 30 * MIN).toISOString(), endsAt: new Date(at + 60 * MIN).toISOString() }
    ]
  })), /Part B must start after Part A ends/);
});

test('each section draws its own questions, and the paper is the sections in order', () => {
  const doc = storedTest(twoSections({ shuffleQuestions: true }));
  const picked = selectedAttemptQuestions(doc, 'seed-1');
  assert.deepEqual(picked.map((question) => question.sectionId), [1, 1, 2, 2]);
  assert.deepEqual(selectedAttemptQuestions(doc, 'seed-1').map((question) => question.id), picked.map((question) => question.id), 'the same seed, the same paper');
});

function paperFor(doc, extra = {}) {
  const picked = selectedAttemptQuestions(doc, 'seed-1');
  const startedAt = new Date(Date.parse('2030-01-01T10:00:00Z'));
  return {
    id: 'attempt-1',
    status: 'in_progress',
    startedAt,
    questions: picked.map((question, index) => ({ questionIndex: index, questionId: question.id, optionOrder: ['0', '1'] })),
    answers: picked.map((question) => ({ questionId: question.id, selectedOptions: [], answerText: '', answeredAt: null, isCorrect: null })),
    sections: firstSectionState(doc, startedAt),
    ...extra
  };
}

test('answer any N: a second answer in a section of one is refused, changing the first is not', () => {
  const doc = storedTest(twoSections());
  const attempt = paperFor(doc);
  const [first, second] = sectionPaper(doc, attempt)[0].questionIds;
  assert.equal(answerLimitProblem(doc, attempt, first, true), null);
  attempt.answers.find((answer) => answer.questionId === first).answeredAt = new Date();
  assert.match(answerLimitProblem(doc, attempt, second, true), /Part A: answer any 1/);
  assert.equal(answerLimitProblem(doc, attempt, first, true), null, 'changing an answer already given');
  assert.equal(answerLimitProblem(doc, attempt, second, false), null, 'clearing never goes over');
});

test('one at a time: a minutes section closes when its time is up, and the next one opens', () => {
  const doc = storedTest(twoSections({
    sectionsInOrder: true,
    sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 }, timeMode: 'minutes', minutes: 10 }, { id: 2, name: 'Part B', mix: { mcq: 2 }, timeMode: 'minutes', minutes: 5 }]
  }));
  const attempt = paperFor(doc);
  const start = attempt.startedAt.getTime();
  assert.equal(sectionEndMs(doc, attempt, start), start + 10 * MIN);
  const aQuestion = sectionPaper(doc, attempt)[0].questionIds[0];
  const bQuestion = sectionPaper(doc, attempt)[1].questionIds[0];
  assert.equal(takesAnswerInSection(doc, attempt, aQuestion, start + MIN), true);
  assert.equal(takesAnswerInSection(doc, attempt, bQuestion, start + MIN), false, 'nothing ahead is open');

  assert.equal(resolveSections(doc, attempt, start + 9 * MIN).changed, false);
  const later = resolveSections(doc, attempt, start + 12 * MIN);
  assert.equal(later.index, 1);
  assert.equal(later.closed[0].how, 'time');
  assert.equal(later.closed[0].closedAt.getTime(), start + 10 * MIN);
  assert.equal(later.enteredAt.getTime(), start + 12 * MIN, 'the next one opens when it is first reached, not before');

  const allOver = resolveSections(doc, attempt, start + 60 * MIN);
  assert.equal(allOver.index, 1, 'the second section opens when reached and has its own time');
});

test('one at a time: time given back during a section moves its end', () => {
  const doc = storedTest(twoSections({
    sectionsInOrder: true,
    sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 }, timeMode: 'minutes', minutes: 10 }, { id: 2, name: 'Part B', mix: { mcq: 2 } }]
  }));
  const attempt = paperFor(doc, { extraMs: 3 * MIN });
  const start = attempt.startedAt.getTime();
  assert.equal(sectionEndMs(doc, attempt, start), start + 13 * MIN);
});

test('one at a time: an early finisher waits for a clock start, and a window missed is skipped', () => {
  const start = Date.parse('2030-01-01T10:00:00Z');
  const doc = storedTest(twoSections({
    sectionsInOrder: true,
    sections: [
      { id: 1, name: 'Part A', mix: { mcq: 2 }, timeMode: 'clock', endsAt: new Date(start + 30 * MIN).toISOString() },
      { id: 2, name: 'Part B', mix: { mcq: 2 }, timeMode: 'clock', startsAt: new Date(start + 30 * MIN).toISOString(), endsAt: new Date(start + 60 * MIN).toISOString() }
    ]
  }));
  const attempt = paperFor(doc);
  // Moved on at 10:20: Part B waits for 10:30.
  attempt.sections = { index: 1, enteredAt: null, extraAt: null, log: [{ sectionId: 1, enteredAt: attempt.startedAt, closedAt: new Date(start + 20 * MIN), how: 'student' }] };
  const waiting = resolveSections(doc, attempt, start + 25 * MIN);
  assert.equal(waiting.waiting, true);
  assert.equal(waiting.changed, false);
  const view = attemptView(doc, attempt, start + 25 * MIN);
  assert.equal(view.section.waiting, true);
  assert.equal(view.section.opensAt, new Date(start + 30 * MIN).toISOString());
  assert.deepEqual(view.questions, [], 'nothing of Part B before it opens');
  const opened = resolveSections(doc, attempt, start + 30 * MIN + 1000);
  assert.equal(opened.waiting, false);
  assert.equal(opened.index, 1);

  // Began at 11:05, after both windows: both are missed and the paper is done.
  const late = paperFor(doc, { startedAt: new Date(start + 65 * MIN) });
  late.sections = firstSectionState(doc, late.startedAt);
  const missed = resolveSections(doc, late, start + 65 * MIN);
  assert.equal(missed.done, true);
  assert.deepEqual(missed.closed.map((entry) => entry.how), ['time', 'missed']);
});

test('one at a time: the page gets only the open section, numbered as on the paper', () => {
  const doc = storedTest(twoSections({ sectionsInOrder: true, sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 } }, { id: 2, name: 'Part B', mix: { mcq: 2 } }] }));
  const attempt = paperFor(doc, { sections: { index: 1, enteredAt: new Date(), extraAt: 0, log: [{ sectionId: 1, enteredAt: new Date(), closedAt: new Date(), how: 'student' }] } });
  const view = attemptView(doc, attempt);
  assert.equal(view.section.name, 'Part B');
  assert.equal(view.section.last, true);
  assert.deepEqual(view.questions.map((question) => question.number), [3, 4]);
  assert.deepEqual(view.questions.map((question) => question.index), [0, 1]);
  assert.deepEqual(view.sections.map((section) => section.status), ['done', 'open']);
  assert.equal(publicTest(doc).sections.length, 2);
});

test('a late answer is bounded by its section: a section left on purpose takes none', () => {
  const doc = storedTest(twoSections({
    sectionsInOrder: true,
    sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 }, timeMode: 'minutes', minutes: 10 }, { id: 2, name: 'Part B', mix: { mcq: 2 } }]
  }));
  const attempt = paperFor(doc);
  const start = attempt.startedAt.getTime();
  const aQuestion = sectionPaper(doc, attempt)[0].questionIds[0];
  attempt.sections = { index: 1, enteredAt: new Date(start + 10 * MIN), extraAt: 0, log: [{ sectionId: 1, enteredAt: attempt.startedAt, closedAt: new Date(start + 10 * MIN), how: 'time' }] };
  assert.equal(sectionAnswerDeadline(doc, attempt, aQuestion, start + 11 * MIN), start + 10 * MIN + 3_000);
  assert.equal(lateAnswerDeadline(doc, attempt, aQuestion, start + 11 * MIN, 10 * MIN), start + 10 * MIN + 3_000);
  attempt.sections.log[0].how = 'student';
  assert.equal(lateAnswerDeadline(doc, attempt, aQuestion, start + 11 * MIN, 10 * MIN), null);
});

test('the record: marks per section and how each one ended', () => {
  const doc = storedTest(twoSections({ sectionsInOrder: true, sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 } }, { id: 2, name: 'Part B', mix: { mcq: 2 } }] }));
  const attempt = paperFor(doc, { status: 'submitted', submittedAt: new Date() });
  attempt.answers[0] = { ...attempt.answers[0], answeredAt: new Date(), isCorrect: 1 };
  attempt.sections = { index: 1, enteredAt: new Date(), extraAt: 0, log: [{ sectionId: 1, enteredAt: attempt.startedAt, closedAt: new Date(), how: 'student' }] };
  const record = sectionRecord(doc, attempt, (_id, answer) => ({ earned: answer?.isCorrect ?? null, max: 1, answered: Boolean(answer?.answeredAt) }));
  assert.deepEqual(record.map((section) => [section.name, section.score, section.totalMarks, section.how]), [['Part A', 1, 2, 'student'], ['Part B', 0, 2, 'submitted']]);
});

test('the activity log: each section entered and left, and how', () => {
  const doc = storedTest(twoSections({ sectionsInOrder: true, sections: [{ id: 1, name: 'Part A', mix: { mcq: 2 } }, { id: 2, name: 'Part B', mix: { mcq: 2 } }] }));
  const attempt = paperFor(doc);
  const start = attempt.startedAt.getTime();
  attempt.sections = { index: 1, enteredAt: new Date(start + 12 * MIN), extraAt: 0, log: [{ sectionId: 1, enteredAt: attempt.startedAt, closedAt: new Date(start + 12 * MIN), how: 'time' }] };
  const labels = activityLog(doc, { attempt }).map((entry) => entry.label);
  assert.ok(labels.includes('Entered Part A'));
  assert.ok(labels.includes('Time ran out in Part A'));
  assert.ok(labels.includes('Entered Part B'));
});

const forwardQuiz = (extra = {}) => storedTest(twoSections({
  sectionsInOrder: true,
  sectionFlow: 'forward',
  sections: [{ id: 1, name: 'Part A', mix: { mcq: 3 } }, { id: 2, name: 'Part B', mix: { mcq: 2 }, flow: 'free' }],
  ...extra
}));

test('moving through the sections: the quiz says forward only, a section may say otherwise, and only one at a time', () => {
  const doc = forwardQuiz();
  assert.equal(doc.sectionFlow, 'forward');
  assert.deepEqual(doc.sections.map((section) => section.flow), [null, 'free'], 'null follows the quiz');
  assert.deepEqual(doc.sections.map((section) => sectionFlowOf(doc, section)), ['forward', 'free']);
  assert.equal(sectionFlowOf({ ...doc, sectionsInOrder: false }, doc.sections[0]), 'free', 'sections moved between freely have no forward only');
  assert.equal(buildTest(twoSections({ sectionsInOrder: true, sectionFlow: 'sideways' })).sectionFlow, 'free', 'anything else is free');
  assert.deepEqual(publicTest(doc).sections.map((section) => section.flow), [null, 'free']);
  assert.equal(publicTest(doc).sectionFlow, 'forward');
});

test('forward only: the page gets the open question alone, and only it takes an answer', () => {
  const doc = forwardQuiz();
  const attempt = paperFor(doc);
  const ids = sectionPaper(doc, attempt)[0].questionIds;
  const view = attemptView(doc, attempt);
  assert.deepEqual(view.questions.map((question) => [question.id, question.number, question.index]), [[ids[0], 1, 0]]);
  assert.deepEqual([view.section.forward, view.section.at, view.section.count, view.section.lastQuestion], [true, 0, 3, false]);
  assert.deepEqual(view.section.track.map((entry) => entry.number), [1, 2, 3]);
  assert.equal(takesAnswerInSection(doc, attempt, ids[0]), true);
  assert.equal(takesAnswerInSection(doc, attempt, ids[1]), false, 'not reached yet');
  // Moved on to the second: the first is final, its answer counted in the track.
  attempt.answers.find((answer) => answer.questionId === ids[0]).answeredAt = new Date();
  attempt.sections = { ...attempt.sections, at: 1, moves: [{ sectionId: 1, questionId: ids[0], at: new Date() }] };
  const moved = attemptView(doc, attempt);
  assert.deepEqual(moved.questions.map((question) => question.number), [2]);
  assert.deepEqual(moved.section.track.map((entry) => entry.answered), [true, false, false]);
  assert.equal(moved.section.answeredBefore, 1);
  assert.equal(takesAnswerInSection(doc, attempt, ids[0]), false, 'left behind');
  assert.equal(takesAnswerInSection(doc, attempt, ids[1]), true);
  assert.equal(sectionAnswerDeadline(doc, attempt, ids[0], Date.now()), null, 'no late answer to a question left');
  assert.ok(activityLog(doc, { attempt }).some((entry) => entry.label === 'Moved on from Q1'));
});

test('forward only: a section reached starts at its first question; one that says free sends them all', () => {
  const doc = forwardQuiz();
  const attempt = paperFor(doc);
  const start = attempt.startedAt.getTime();
  attempt.sections = { index: 0, enteredAt: attempt.startedAt, extraAt: 0, log: [], at: 2, moves: [] };
  assert.equal(resolveSections(doc, attempt, start + MIN).at, 2, 'kept while the section stays open');
  attempt.sections = { index: 1, enteredAt: new Date(start + MIN), extraAt: 0, log: [{ sectionId: 1, enteredAt: attempt.startedAt, closedAt: new Date(start + MIN), how: 'student' }], at: 0, moves: [] };
  const view = attemptView(doc, attempt);
  assert.equal(view.section.forward, false);
  assert.deepEqual(view.questions.map((question) => question.number), [4, 5]);
  assert.equal(view.section.track, undefined);
});
