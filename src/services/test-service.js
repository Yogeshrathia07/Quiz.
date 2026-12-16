import QRCode from 'qrcode';
import { registrations, tests } from '../db/index.js';
import { PublicTestError } from '../lib/errors.js';
import { hash, randomId } from '../lib/crypto.js';
import { now } from '../lib/time.js';
import { ADMISSION_SWITCHES } from '../domain/admission.js';
import { buildTest, timeMs } from '../domain/test-builder.js';
import { endModeOf, startModeOf } from '../domain/attempt-rules.js';
import { publicTest } from '../domain/presenters.js';
import { activeQuestions } from '../domain/question-bank.js';
import { hasQuestionTimers } from '../domain/strict-timing.js';
import { qrSvg } from '../domain/qr-art.js';
import { requireImages } from './question-image-service.js';
import {
  GUEST_SEATS, STUDENT_SEATS, adminEmail, invalidateTestCache, publicCode, requireOwnedTest, requireTest, testDocByCode, updateRegistrationsWhere, updateTest
} from '../data/test-repository.js';

/** Where each active question sits in the stored bank array. */
const activeQuestionPositions = (test) => (test.questions || [])
  .map((question, position) => (question.retired ? null : position))
  .filter((position) => position !== null);

/** A start or end time the admin has just typed must still be ahead of us. */
export function refusePastTimes(input, raw) {
  const nowMs = Date.now() - 60_000;
  if (input.endMode === 'at' && raw.endsAt !== undefined && input.endsAt && input.endsAt.getTime() <= nowMs) {
    throw new PublicTestError(400, 'The end time has already passed. Choose a later end time.');
  }
}

export async function createTest(req, raw) {
  const input = buildTest(raw);
  refusePastTimes(input, raw);
  await requireImages(input.questions);
  let code = publicCode();
  while (await testDocByCode(code, { withStudents: false })) code = publicCode();

  const doc = {
    code,
    title: input.title,
    instructions: input.instructions,
    startMode: input.startMode,
    opensAt: input.opensAt,
    endMode: input.endMode,
    untimed: input.untimed,
    endsAt: input.endsAt,
    durationMinutes: input.durationMinutes,
    windowSeconds: input.windowSeconds,
    questionCount: input.questionCount,
    questionMix: input.questionMix,
    estimatedSeconds: input.estimatedSeconds,
    // Retained for compatibility with existing local databases; admin access is
    // decided by `ownerEmail` and the signed-in session, never by this token.
    organizerTokenHash: hash(randomId()),
    ownerEmail: adminEmail(req),
    isStarted: false,
    startedAt: null,
    isClosed: false,
    closedAt: null,
    fullscreenExitLimit: input.fullscreenExitLimit,
    fullscreenAbsenceLimitSeconds: input.fullscreenAbsenceLimitSeconds,
    warningsBeforeLock: input.warningsBeforeLock,
    violationAction: input.violationAction,
    shuffleQuestions: input.shuffleQuestions,
    allowGuests: input.allowGuests,
    requirePrivateWindow: input.requirePrivateWindow,
    devices: input.devices,
    questionLayout: input.questionLayout,
    strictTiming: input.strictTiming,
    strictNext: input.strictNext,
    strictPrevious: input.strictPrevious,
    typeSeconds: input.typeSeconds,
    typeMarks: input.typeMarks,
    questionDraw: input.questionDraw,
    // Under the spread draw, the next student to begin takes this block.
    paperSlots: 0,
    locationRequired: input.locationRequired,
    locationLatitude: input.locationLatitude,
    locationLongitude: input.locationLongitude,
    locationRadiusMeters: input.locationRadiusMeters,
    resultReleaseMode: input.resultReleaseMode,
    resultsReleasedAt: null,
    // Sections, if the test has them (domain/sections.js); [] for none.
    sections: input.sections,
    sectionsInOrder: input.sectionsInOrder,
    sectionFlow: input.sectionFlow,
    createdAt: now(),
    // Short-answer questions are stored as `msq` with `manualGrading: true`.
    questions: input.questions.map((question, index) => ({
      id: index + 1,
      prompt: question.prompt,
      type: question.type === 'short' ? 'msq' : question.type,
      options: question.options,
      correctOptions: question.correctOptions,
      manualGrading: question.type === 'short',
      timeSeconds: question.timeSeconds,
      // Its own marks; null follows its type's (domain/marks.js).
      marks: question.marks ?? null,
      image: question.image ?? null,
      // Answered with files (domain/answer-files.js); null for every other question.
      upload: question.upload ?? null,
      // Its section; null on a test without sections.
      sectionId: question.sectionId ?? null
    }))
  };
  await tests().insertOne(doc);
  await invalidateTestCache(doc.code);
  return { test: publicTest(doc) };
}

/**
 * Fields that decide which questions a student's paper is drawn from, or how
 * its clock runs. Once the test starts, papers exist: changing these would
 * leave the cohort sitting different tests, and a restarted student would get
 * a paper unlike everyone else's. Everything not listed here is safe to change
 * while the test runs - Next among them, and going back, which can be turned
 * on (never off again: see navigationProblem).
 */
export const LOCKED_ONCE_STARTED = [
  'questionMix', 'questionCount', 'shuffleQuestions', 'opensAt', 'startMode', 'durationMinutes', 'strictTiming', 'typeSeconds', 'questionTimes',
  'questionDraw', 'sections', 'sectionsInOrder', 'sectionFlow'
];

const LOCKED_LABELS = {
  questionMix: 'questions per student',
  questionCount: 'questions per student',
  shuffleQuestions: 'question shuffling',
  opensAt: 'the start time',
  startMode: 'the start time',
  durationMinutes: 'the duration (use Extend time instead)',
  strictTiming: 'strict timing',
  typeSeconds: 'the question times',
  questionTimes: 'the question times',
  questionDraw: 'how questions are picked',
  sections: 'the sections',
  sectionsInOrder: 'the sections',
  sectionFlow: 'moving through the sections'
};

/**
 * What moving between questions may change to on `test` as it stands, or
 * why not. Next can go on and off at any time. Going back can be turned on
 * while the test runs - students only gain by it - but once on with papers
 * out, never off: questions students have already gone back to, and read,
 * cannot be taken away fairly.
 */
export function navigationProblem(test, wanted) {
  if (wanted.previous === false && test.strictPrevious === true && (test.isStarted || test.isClosed)) {
    return 'Going back cannot be turned off once the test has started: students may already have used it.';
  }
  return null;
}

/**
 * Rewrites a test's setup. The payload is re-validated through `buildTest` with
 * the stored questions, so the end time is always recomputed from whatever
 * question mix is in force - including a mix changed right here.
 *
 * Once the test has started, only the fields that cannot change a paper stay
 * editable: title, instructions, end time, integrity limits, guests, venue and
 * marks visibility.
 */
export async function updateTestSettings(req, code, raw = {}) {
  const test = await requireOwnedTest(req, code, { withStudents: false });
  if (test.isClosed) throw new PublicTestError(409, 'This test is complete. Reset it before changing its setup.');
  if (test.isStarted) {
    const blocked = [...new Set(LOCKED_ONCE_STARTED
      .filter((field) => raw[field] !== undefined)
      .map((field) => LOCKED_LABELS[field]))];
    if (blocked.length) {
      throw new PublicTestError(409, `Students have already started, so ${blocked.join(' and ')} cannot change. Reset the test if you need to.`);
    }
  }
  const navigation = navigationProblem(test, { previous: raw.strictPrevious });
  if (navigation) throw new PublicTestError(409, navigation);

  // Once started, the start is history: keep it as it was.
  const startMode = test.isStarted ? startModeOf(test) : raw.startMode ?? startModeOf(test);
  const opensAt = test.isStarted ? test.opensAt : raw.opensAt !== undefined ? raw.opensAt : test.opensAt;
  const endMode = raw.endMode ?? (raw.untimed !== undefined ? (raw.untimed ? 'manual' : 'at') : endModeOf(test));
  // Papers already running keep the clock they began with: each student's own
  // time cannot become a shared end, or the other way round, mid-test.
  if (test.isStarted && (endMode === 'each') !== (endModeOf(test) === 'each')) {
    throw new PublicTestError(409, 'Students have already started, so whether each student gets their own time cannot change. Reset the test if you need to.');
  }
  // Carry the stored end time forward, unless the start has just been moved
  // past it and no new end time came with the edit - then let `buildTest` fall
  // back to start + estimate rather than failing on an impossible window. An
  // untimed test has no stored end; switching it to a set end time without
  // one falls back the same way.
  const storedEnd = test.endsAt ?? test.closesAt;
  const keepsStoredEnd = Boolean(storedEnd)
    && (!opensAt || timeMs(storedEnd, 'test end time') > timeMs(opensAt, 'test start time'));

  const source = {
    title: raw.title ?? test.title,
    instructions: raw.instructions ?? test.instructions,
    startMode,
    opensAt,
    endMode,
    durationMinutes: raw.durationMinutes ?? test.durationMinutes,
    endsAt: raw.endsAt ?? (keepsStoredEnd ? storedEnd : undefined),
    fullscreenExitLimit: raw.fullscreenExitLimit ?? test.fullscreenExitLimit,
    fullscreenAbsenceLimitSeconds: raw.fullscreenAbsenceLimitSeconds ?? test.fullscreenAbsenceLimitSeconds,
    warningsBeforeLock: raw.warningsBeforeLock ?? test.warningsBeforeLock,
    violationAction: raw.violationAction ?? test.violationAction,
    shuffleQuestions: raw.shuffleQuestions ?? test.shuffleQuestions,
    allowGuests: raw.allowGuests ?? test.allowGuests,
    // Tests made before this setting existed keep behaving as they did.
    requirePrivateWindow: raw.requirePrivateWindow ?? test.requirePrivateWindow ?? false,
    devices: raw.devices ?? test.devices,
    questionLayout: raw.questionLayout ?? test.questionLayout,
    strictTiming: raw.strictTiming ?? test.strictTiming === true,
    strictNext: raw.strictNext ?? test.strictNext !== false,
    strictPrevious: raw.strictPrevious ?? test.strictPrevious === true,
    typeSeconds: raw.typeSeconds ?? test.typeSeconds,
    // Marks are set with the questions (Edit test), not here: kept as they are.
    typeMarks: test.typeMarks,
    questionDraw: raw.questionDraw ?? test.questionDraw,
    locationRequired: raw.locationRequired ?? test.locationRequired,
    locationRadiusMeters: raw.locationRadiusMeters ?? test.locationRadiusMeters,
    locationLatitude: raw.locationLatitude ?? test.locationLatitude,
    locationLongitude: raw.locationLongitude ?? test.locationLongitude,
    resultReleaseMode: raw.resultReleaseMode ?? test.resultReleaseMode,
    // Sections are set with the questions (Edit test), not here: kept as they are.
    sections: test.sections || [],
    sectionsInOrder: test.sectionsInOrder === true,
    sectionFlow: test.sectionFlow || 'free',
    // `questionTimes` sets questions' own times by id: { "3": 90, "5": null }.
    questions: activeQuestions(test).map((question) => ({
      prompt: question.prompt,
      type: question.manualGrading ? 'short' : question.type,
      options: question.options,
      correctOptions: question.correctOptions,
      marks: question.marks ?? null,
      sectionId: question.sectionId ?? null,
      timeSeconds: raw.questionTimes && Object.hasOwn(raw.questionTimes, String(question.id))
        ? raw.questionTimes[String(question.id)]
        : question.timeSeconds ?? null
    }))
  };
  // With sections, the mix is theirs (buildSections adds it up).
  if (Array.isArray(source.sections) && source.sections.length) source.questionMix = test.questionMix;
  else if (raw.questionMix !== undefined) source.questionMix = raw.questionMix;
  else if (raw.questionCount !== undefined) source.questionCount = raw.questionCount;
  else if (test.questionMix) source.questionMix = test.questionMix;
  else source.questionCount = test.questionCount;

  // Going back already on in a running test stays on, whatever the paper's timers.
  const input = buildTest(source, { keepPrevious: test.isStarted && test.strictPrevious === true, checkSectionEnds: !test.isStarted });
  refusePastTimes(input, raw);
  // A running duration test already has its real end time (and any extension):
  // it stays unless the admin changed how the test ends.
  let { endsAt } = input;
  if (test.isStarted && input.endMode === 'duration') endsAt = storedEnd ?? endsAt;
  await updateTest(test.code, {
    $set: {
      title: input.title,
      instructions: input.instructions,
      updatedAt: now(),
      startMode: input.startMode,
      opensAt: input.opensAt,
      endMode: input.endMode,
      untimed: input.untimed,
      endsAt,
      durationMinutes: input.durationMinutes,
      windowSeconds: input.windowSeconds,
      estimatedSeconds: input.estimatedSeconds,
      questionCount: input.questionCount,
      questionMix: input.questionMix,
      fullscreenExitLimit: input.fullscreenExitLimit,
      fullscreenAbsenceLimitSeconds: input.fullscreenAbsenceLimitSeconds,
      warningsBeforeLock: input.warningsBeforeLock,
      violationAction: input.violationAction,
      shuffleQuestions: input.shuffleQuestions,
      allowGuests: input.allowGuests,
      requirePrivateWindow: input.requirePrivateWindow,
      devices: input.devices,
      questionLayout: input.questionLayout,
      strictTiming: input.strictTiming,
      strictNext: input.strictNext,
      strictPrevious: input.strictPrevious,
      typeSeconds: input.typeSeconds,
      questionDraw: input.questionDraw,
      // Each active question's own time, written at its real place in the bank
      // (retired versions sit in the same array).
      ...Object.fromEntries(activeQuestionPositions(test).map((position, index) => [`questions.${position}.timeSeconds`, input.questions[index].timeSeconds])),
      locationRequired: input.locationRequired,
      locationRadiusMeters: input.locationRadiusMeters,
      locationLatitude: input.locationLatitude,
      locationLongitude: input.locationLongitude,
      resultReleaseMode: input.resultReleaseMode
    }
  });
  // The settings dialog only needs the settings it just saved. Rebuilding the
  // whole registration dashboard here made a one-field time extension wait
  // behind every student's row and answer history.
  const updated = await requireOwnedTest(req, code, { withStudents: false });
  return { ok: true, code: updated.code, test: publicTest(updated) };
}

/**
 * The dashboard's switches for a one-at-a-time paper on the clock, which
 * work while it runs: `next` turns Next on or off - leaving a question before
 * its time is up - and `previous: true` lets students go back to questions
 * they have seen, on a paper with no question timers (a timed one goes
 * forward only). Every open paper hears of it at once
 * (the route signals the class) and follows on its next move.
 */
export async function setNavigation(req, code, raw = {}) {
  const test = await requireOwnedTest(req, code, { withStudents: false });
  if (test.isClosed) throw new PublicTestError(409, 'This test is complete. Reset it before changing its setup.');
  if (test.strictTiming !== true) throw new PublicTestError(409, 'Students already move freely between the questions of this test.');
  const set = {};
  if (typeof raw.next === 'boolean') set.strictNext = raw.next;
  if (typeof raw.previous === 'boolean') set.strictPrevious = raw.previous;
  if (!Object.keys(set).length) throw new PublicTestError(400, 'Say whether Next or going back should change.');
  const problem = navigationProblem(test, { previous: set.strictPrevious });
  if (problem) throw new PublicTestError(409, problem);
  if (set.strictPrevious === true && test.strictPrevious !== true && hasQuestionTimers(test)) {
    throw new PublicTestError(409, 'Going back is not available when each question has a timer: a timed question closes once it is left.');
  }
  await updateTest(test.code, { $set: { ...set, updatedAt: now() } });
  const updated = await requireOwnedTest(req, code, { withStudents: false });
  return { ok: true, code: updated.code, test: publicTest(updated) };
}

/**
 * The dashboard's switches for letting students in (domain/admission.js),
 * which work before and during the test: approve college accounts, approve
 * guests. Turning one on also lets in everyone of that kind still waiting -
 * that is what the teacher means by it. Returns their ids, so their pages
 * hear of it.
 */
export async function setAdmission(req, code, raw = {}) {
  const test = await requireOwnedTest(req, code, { withStudents: false });
  if (test.isClosed) throw new PublicTestError(409, 'This test is complete. Resume it before changing who gets in.');
  const set = Object.fromEntries(ADMISSION_SWITCHES.filter((name) => typeof raw[name] === 'boolean').map((name) => [name, raw[name]]));
  if (!Object.keys(set).length) throw new PublicTestError(400, 'Say which admission switch should change.');
  await updateTest(test.code, { $set: { ...set, updatedAt: now() } });

  const kinds = [set.autoApproveStudents === true && STUDENT_SEATS, set.autoApproveGuests === true && GUEST_SEATS].filter(Boolean);
  const waiting = kinds.length
    ? await registrations().find(
      { testCode: test.code, status: 'pending', ...(kinds.length === 1 ? kinds[0] : {}) },
      { projection: { _id: 0, id: 1 } }
    ).toArray()
    : [];
  const approvedIds = waiting.map((entry) => entry.id);
  if (approvedIds.length) {
    const decidedAt = now();
    // Only while still pending: a request the teacher decided meanwhile stays decided.
    await updateRegistrationsWhere(test.code, { id: { $in: approvedIds }, status: 'pending' }, { $set: { status: 'approved', decidedAt, autoApproved: true } });
  }
  const updated = await requireOwnedTest(req, code, { withStudents: false });
  return { ok: true, code: updated.code, test: publicTest(updated), approvedIds, affectedCount: approvedIds.length };
}

export async function testQrSvg(code, joinUrl) {
  await requireTest(code, { withStudents: false });
  return qrSvg(QRCode.create(joinUrl, { errorCorrectionLevel: 'M' }).modules, 320);
}
