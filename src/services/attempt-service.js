import { ObjectId } from 'mongodb';
import { config } from '../config.js';
import { paperHasImages, questionHasImage, shownGraceMs } from '../domain/question-image.js';
import { answerFiles, bucketFiles, registrations, tests } from '../db/index.js';
import { receiveIntoBucket, removeFromBucket } from '../lib/upload-stream.js';
import { cleanFileName } from '../domain/classroom.js';
import { fileTypeOf, refusalOf } from '../domain/file-types.js';
import { answerFileView } from '../domain/answer-files.js';
import { PublicTestError } from '../lib/errors.js';
import { asInteger, hash, hmac, randomId, stableSort } from '../lib/crypto.js';
import { currentMs, dateMs, now } from '../lib/time.js';
import { activeQuestions, questionType, selectedAttemptQuestions } from '../domain/question-bank.js';
import { attemptView, paperQuestion } from '../domain/presenters.js';
import { AHEAD_COUNT, KEY_EARLY_MS, questionKey, sealQuestion } from '../domain/paper-seal.js';
import { TIME_OVER_MESSAGE, acceptsAttemptAnswers, isAnswered, isAttemptTimeOver, isPerStudent, isTimeOver } from '../domain/attempt-rules.js';
import { MAX_EVENTS, RETIRED_FLAGS, emptyIntegrity, flagReason, leaveReason, locksOnViolation, violationActionOf, warningsBeforeLockOf } from '../domain/integrity.js';
import { ANSWER_LOG_MAX, TYPING_MERGE_MS } from '../domain/activity.js';
import { automaticMarks, earnedMarks, paperMarks, paperScore, pendingMarks, questionMarks } from '../domain/marks.js';
import {
  adminEmail, attemptContext, hasRegistrationCookie, preparedPaperOf, registrationFor, requireOwnedRegistration, requireRegistration, requireTestForStudent,
  serializePaperWrite, updateAttemptWhere, updateRegistration
} from '../data/test-repository.js';
import { ENTRY_LOG_MAX, coordinate, distanceMeters, entryRecord } from '../domain/location-log.js';
import { startIfDue } from './test-lifecycle.js';
import { deviceFromRequest, deviceUpdate, ownsTest, recordDevice } from './device-service.js';
import { deviceRefusal, deviceVerdict } from '../domain/device.js';
import { justWokeUp } from './outage.js';
import {
  EARLY_TIMEOUT_MS, STRICT_GRACE_MS, acknowledgeShown, allowsNext, allowsPrevious, clockStartOnShown, effectiveShownMs, emptyStrictState, extraTimeWrite,
  firstOpen, isStrict, lockedMsToGiveBack, nextOpenAfter, reachedOf, resolveStrict, strictPaper, strictProgress
} from '../domain/strict-timing.js';
import { lateAnswerDeadline, lateAnswerRecord } from '../domain/late-answers.js';
import { resultsFrozen } from '../domain/freeze.js';
import { feedbackView, readFeedback } from '../domain/feedback.js';
import {
  EARLY_SECTION_END_MS, MAX_MOVES, SECTION_GRACE_MS, answerLimitFor, answerLimitProblem, firstSectionState, hasSections, openSection, opensAtMs, resolveSections,
  sectionEndMs, sectionStateOf, sectionsInOrder, sectionsOf, takesAnswerInSection
} from '../domain/sections.js';

// Faculty have no SAP ID, so their paper is seeded from their email instead.
const attemptSeed = (test, registration) => hmac(`${test.code}:${registration.sapId || registration.collegeEmail}`, config.sessionSecret);

/** A student's questions in their order, each with its options' order, and an empty answer for each. */
function paperQuestions(test, registration, seed) {
  const selected = selectedAttemptQuestions(test, seed, registration.paperSlot ?? null);
  return {
    questions: selected.map((question, index) => ({
      questionIndex: index,
      questionId: question.id,
      optionOrder: stableSort(question.options.map((_option, optionIndex) => String(optionIndex)), `${seed}:${question.id}`, (id) => id)
    })),
    answers: selected.map((question) => ({
      questionId: question.id, selectedOptions: [], answerText: '', answeredAt: null, isCorrect: null
    }))
  };
}

/**
 * What a student's paper is made from, as one short string: the questions
 * (each kind and number of options), how many of each kind, the draw and the
 * shuffle, and the student's own seed (their SAP ID, which an admin may
 * correct). A paper made ahead from anything since changed is not used
 * (preparePaper).
 */
export const paperBasis = (test, registration) => hash(JSON.stringify([
  activeQuestions(test).map((question) => (hasSections(test)
    ? [question.id, questionType(question), (question.options || []).length, question.sectionId ?? null]
    : [question.id, questionType(question), (question.options || []).length])),
  test.questionMix || null, test.questionCount ?? null, test.questionDraw || null, Boolean(test.shuffleQuestions),
  attemptSeed(test, registration),
  // Sections draw their own questions (domain/sections.js); a test without them hashes as it always did.
  ...(hasSections(test) ? [sectionsOf(test).map((section) => [section.id, section.mix])] : [])
])).slice(0, 24);

/**
 * A fresh paper for one student. The deadline is not stored here: it is the
 * test's own `endsAt`, shared by everyone, so moving that end time immediately
 * moves every attempt with it. `prepared`: the questions and answers made
 * ahead (preparePaper) - the very ones this would make now.
 */
export function buildAttempt(existingId, test, registration, prepared = null) {
  const startedAt = now();
  const seed = attemptSeed(test, registration);
  const { questions, answers } = prepared || paperQuestions(test, registration, seed);
  return {
    id: existingId || randomId(18),
    status: 'in_progress',
    startedAt,
    submittedAt: null,
    seed,
    questions,
    answers,
    fullscreenExitCount: 0,
    fullscreenTotalAbsenceMs: 0,
    // outsideStreak: readings in a row placing them outside; outsideSince is
    // set once that passes the allowance, and closes the paper until they return.
    // outsideCount/outsideMs: how many times the student left the venue during
    // the test and how long they were away from it in total. submit: where
    // they were when they handed the paper in.
    locationChecks: {
      inRange: 0, outOfRange: 0, inconclusive: 0, last: null,
      outsideStreak: 0, outsideSince: null, outsideCount: 0, outsideMs: 0, submit: null
    },
    isLocked: false,
    lockedAt: null,
    lockReason: null,
    // When the student left and has not yet come back; null while present.
    awaySince: null,
    // The last time this paper was heard from - see checkIn().
    lastSeenAt: startedAt,
    // The lifetime record for the report - see domain/integrity.js.
    integrity: emptyIntegrity(),
    events: [],
    // Every answer saved, for the activity report - see domain/activity.js.
    answerLog: [],
    // Each student's own time: the paper's clock waits for the device to say
    // the paper is on screen (markShown), as strict timing's questions do.
    clockSentAt: isPerStudent(test) ? startedAt : null,
    // Strict timing: which question is open and since when - see domain/strict-timing.js.
    ...(isStrict(test) ? { strict: emptyStrictState(startedAt) } : {}),
    // Sections one at a time: which is open and since when - see domain/sections.js.
    ...(sectionsInOrder(test) ? { sections: firstSectionState(test, startedAt) } : {})
  };
}

const LOCATION_ACCURACY_LIMIT_METERS = 200;
const LOCATION_EDGE_BUFFER_METERS = 75;

/**
 * GPS is an estimate. A reading is only called outside when even the nearest
 * edge of its accuracy circle is beyond the venue plus a small boundary
 * buffer. Poor or boundary-straddling readings are inconclusive.
 */
export function classifyLocationCheck(test, raw) {
  const latitude = Number(raw?.latitude);
  const longitude = Number(raw?.longitude);
  const accuracyMeters = Number(raw?.accuracyMeters);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    || !Number.isFinite(accuracyMeters) || accuracyMeters < 0) {
    return { status: 'inconclusive', distanceMeters: null, accuracyMeters: null };
  }
  const distance = distanceMeters(Number(test.locationLatitude), Number(test.locationLongitude), latitude, longitude);
  if (accuracyMeters > LOCATION_ACCURACY_LIMIT_METERS) {
    return { status: 'inconclusive', distanceMeters: distance, accuracyMeters };
  }
  const edge = Number(test.locationRadiusMeters) + LOCATION_EDGE_BUFFER_METERS;
  if (distance - accuracyMeters > edge) return { status: 'outOfRange', distanceMeters: distance, accuracyMeters };
  if (distance + accuracyMeters <= edge) return { status: 'inRange', distanceMeters: distance, accuracyMeters };
  return { status: 'inconclusive', distanceMeters: distance, accuracyMeters };
}

/** The newest readings kept on a paper (one comes at Begin, each question change and about once a minute). */
const LOCATION_TRAIL_LIMIT = 400;

/**
 * One reading as the teacher's Location tab lists it: where the device said
 * it was while the paper was open, how sure it was, and what the check made
 * of it. A check with no reading (permission refused, no fix) is kept too,
 * without coordinates.
 */
export function locationReading(raw, check, at, trigger) {
  const latitude = coordinate(raw?.latitude, 90);
  const longitude = coordinate(raw?.longitude, 180);
  const known = latitude !== null && longitude !== null;
  const accuracy = Number(raw?.accuracyMeters);
  return {
    at,
    trigger,
    status: check.status,
    latitude: known ? latitude : null,
    longitude: known ? longitude : null,
    accuracyMeters: known && Number.isFinite(accuracy) && accuracy >= 0 ? Math.round(accuracy) : null,
    distanceMeters: Number.isFinite(check.distanceMeters) ? Math.round(check.distanceMeters) : null
  };
}

/**
 * Why a student's page could not get their location at Begin, as the page
 * found it (client/src/lib/geo.js) - kept on the registration so the teacher's
 * row says why, beside the location exception that lets them in. Each try at
 * Begin is kept as well, refused or not, with where the device said it was
 * (keepEntry): the teacher sees from where they tried to get in.
 */
const LOCATION_PROBLEMS = ['denied', 'unanswered', 'inapp', 'unavailable', 'timeout', 'insecure', 'unsupported', 'imprecise'];
const locationProblemOf = (raw) => ({
  reason: LOCATION_PROBLEMS.includes(raw?.locationProblem?.reason) ? raw.locationProblem.reason : 'unknown',
  // Whether the browser showed the question at all (false: refused at once).
  asked: typeof raw?.locationProblem?.asked === 'boolean' ? raw.locationProblem.asked : null,
  at: now()
});

/**
 * One try at Begin, kept with the student's newest tries (domain/location-log.js
 * locationHistory) in the same write as whatever else the try changes.
 */
const keepEntry = (test, registration, entry, fields = null) => updateRegistration(test.code, registration.id, {
  ...(fields ? { $set: fields } : {}),
  $push: { locationEntries: { $each: [entry], $slice: -ENTRY_LOG_MAX } }
});

async function verifyStartLocation(test, registration, raw) {
  if (!test.locationRequired) return null;
  const latitude = Number(raw?.latitude);
  const longitude = Number(raw?.longitude);
  const at = now();
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    if (registration.locationOverride) {
      await keepEntry(test, registration, entryRecord({ at, result: 'excepted', raw }));
      return classifyLocationCheck(test, raw);
    }
    const problem = locationProblemOf(raw);
    await keepEntry(test, registration, entryRecord({ at, result: problem.reason, raw }), { locationProblem: problem });
    throw new PublicTestError(403, 'Allow location access to verify that you are at the test venue.', 'LOCATION_NEEDED');
  }
  const distance = distanceMeters(Number(test.locationLatitude), Number(test.locationLongitude), latitude, longitude);
  const accuracy = Number(raw?.accuracyMeters);
  const radius = Number(test.locationRadiusMeters);
  const check = classifyLocationCheck(test, raw);
  const tried = (result) => entryRecord({ at, result, raw, distance, status: check.status });
  if (!registration.locationOverride && distance > radius) {
    // Refused only when clearly away: even the near edge of the reading's own
    // margin is past the area and the same buffer the paper's checks allow.
    // It used to refuse any reading whose centre fell outside - and indoors a
    // phone in the room is often put a few dozen metres off, so students at
    // the venue needed an exception for a reading the paper itself would not
    // have counted against them.
    const nearEdge = distance - (Number.isFinite(accuracy) ? accuracy : 0);
    if (nearEdge > radius + LOCATION_EDGE_BUFFER_METERS) {
      await keepEntry(test, registration, tried('outside'), { locationDistanceMeters: distance });
      throw new PublicTestError(403, `You are outside the permitted test area (${Math.round(distance)} m away; limit ${Math.round(radius)} m). Ask the administrator for an exception if this is incorrect.`);
    }
    // Too vague to tell - a phone sharing only its approximate location (a
    // setting on both iPhone and Android) places the student anywhere within
    // a kilometre or more. "You are 1400 m away" would send them looking in
    // the wrong place: say what to change instead.
    if (!Number.isFinite(accuracy) || accuracy > LOCATION_ACCURACY_LIMIT_METERS) {
      await keepEntry(test, registration, tried('imprecise'), {
        locationProblem: { reason: 'imprecise', asked: null, at: now(), accuracyMeters: Number.isFinite(accuracy) ? Math.round(accuracy) : null }
      });
      throw new PublicTestError(403, `Your phone shared only an approximate location (within ${Math.round(accuracy) || 'several hundred'} m), which cannot show you are at the venue. Turn on Precise Location for your browser - on an iPhone: Settings → Privacy & Security → Location Services → Safari Websites (or Chrome) → Precise Location; on Android: Settings → Apps → Chrome → Permissions → Location → Use precise location. Indoors, also turn on Wi-Fi (no need to connect to a network): phones use it to find where they are. Then try again.`, 'LOCATION_IMPRECISE');
    }
    // A good reading just past the edge, its margin reaching into the area:
    // the checks during the paper decide, as they would for this reading.
  }
  // Let in: by the check itself, or past it by the teacher's location exception.
  await keepEntry(test, registration, tried(registration.locationOverride && distance > radius ? 'excepted' : 'allowed'),
    { locationVerifiedAt: now(), locationDistanceMeters: distance, locationProblem: null });
  return check;
}

export const PAUSED_MESSAGE = 'Your teacher has paused your test. Your time is stopped - you carry on from here when they continue it.';

/**
 * Marks a paper's answers: each choice question right or wrong - its marks
 * (domain/marks.js) or 0 - and each short answer as the teacher marked it. A
 * mark the teacher gave a choice answer by hand (`marksOverride`) stands.
 */
export function gradeAnswers(test, attempt) {
  return (attempt.answers || []).map((answer) => {
    const question = (test.questions || []).find((entry) => entry.id === answer.questionId);
    if (!question) return answer;
    const marks = questionMarks(test, question);
    // A mark above what the question is now worth comes down to it.
    const capped = earnedMarks(answer) !== null && earnedMarks(answer) > marks ? { ...answer, isCorrect: marks } : answer;
    if (question.manualGrading) {
      // Left blank: nothing for the admin to mark, so it scores 0 now rather
      // than holding the student's marks back until someone "marks" nothing.
      // The admin can still change it.
      if (!answer.answeredAt && answer.isCorrect === null) return { ...answer, isCorrect: 0 };
      return capped;
    }
    if (answer.marksOverride) return capped;
    return { ...answer, isCorrect: automaticMarks(test, question, answer) };
  });
}

/**
 * Grade and freeze an attempt. Used by the student's Submit, the admin's
 * Close, and the automatic close at the end time. `by` records which:
 * 'student', 'time', 'admin' (the test's Close) or 'teacher' (one paper handed
 * in by the teacher) - a student submitting once the clock has run out is
 * recorded as 'time', since that is what ended their paper.
 *
 * The grade and the status change land in ONE write, and only if the answers
 * are still exactly the ones that were graded. When a whole class submits at
 * once, an answer still in flight could otherwise arrive between the read and
 * the write and be lost, or be saved but left out of the score. If anything
 * moved, re-read and grade again. The same guard makes a double submit (two
 * taps, a retry after a dropped connection, the admin's Close) finalise once.
 */
export async function finalizeAttempt(test, registration, attempt = registration.attempt, { requireUnlocked = false, by = 'student' } = {}) {
  let current = attempt;
  const submittedBy = by === 'student' && isAttemptTimeOver(test, attempt) ? 'time' : by;
  for (let round = 0; round < 5; round += 1) {
    if (!current || current.status === 'submitted') return current;
    if (requireUnlocked && current.isLocked) requireWritableAttempt(current);
    const answers = gradeAnswers(test, current);
    const submittedAt = now();
    const expect = { id: current.id, status: 'in_progress', answers: current.answers || [] };
    if (requireUnlocked) expect.isLocked = { $ne: true };
    const applied = await updateAttemptWhere(test.code, registration.id, expect, {
      $set: { status: 'submitted', submittedAt, submittedBy, answers, awaySince: null, pausedAt: null }
    });
    if (applied) return { ...current, status: 'submitted', submittedAt, submittedBy, answers, awaySince: null, pausedAt: null };
    current = (await attemptContext(current.id))?.attempt;
  }
  throw new PublicTestError(503, 'The server is busy. Your answers are safe - press Submit again in a moment.');
}

async function ownedAttempt(req, attemptId) {
  const context = await attemptContext(attemptId);
  if (!context) throw new PublicTestError(404, 'Test attempt not found.', 'NO_ATTEMPT');
  // Only the attempt's own registration is loaded, so a student holding some
  // other registration on this test simply finds nothing here: that is a 404,
  // exactly as before. No registration cookie at all still means "register".
  if (!registrationFor(req, context.test)) {
    if (!hasRegistrationCookie(req, context.test.code)) requireRegistration(req, context.test, true);
    throw new PublicTestError(404, 'Test attempt not found.');
  }
  requireRegistration(req, context.test, true);
  return context;
}

// Coded, so the paper keeps an answer queued through a lock rather than
// taking it as refused for good: it goes once the paper is revived.
function requireWritableAttempt(attempt) {
  if (attempt.isLocked) throw new PublicTestError(423, 'This test attempt is locked. It unlocks automatically after a short wait.', 'LOCKED');
  return attempt;
}

/**
 * Strict timing: closes the open question if its time ran out since the last
 * look, starts the clock on the question now being shown, and writes that
 * back - only if nobody else moved the paper meanwhile. Finishing the last
 * question submits the paper. Returns the attempt as it now stands.
 */
async function syncStrict(test, registration, attempt, atMs = Date.now()) {
  if (!isStrict(test) || !attempt || attempt.status !== 'in_progress' || attempt.isLocked) return attempt;
  const state = resolveStrict(test, attempt, atMs);
  if (!state.changed) return attempt;
  const storedIndex = attempt.strict?.index ?? 0;
  const applied = await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', 'strict.index': storedIndex }, {
    $set: {
      'strict.index': state.index, 'strict.shownAt': state.shownAt, 'strict.sentAt': state.sentAt, 'strict.pausedSince': state.pausedSince,
      'strict.reached': state.reached
    },
    ...(state.closed.length ? { $push: { 'strict.log': { $each: state.closed } } } : {})
  });
  const fresh = (await attemptContext(attempt.id))?.attempt || attempt;
  if (applied && state.done) return finalizeAttempt(test, registration, fresh, { by: 'time' });
  return fresh;
}

/**
 * Sections one at a time: closes the open section if its time ran out since
 * the last look, opens the next one - or the one whose clock start has come -
 * and writes that back, only if nobody else moved the paper meanwhile. The
 * last section closing hands the paper in. Returns the attempt as it stands.
 */
async function syncSections(test, registration, attempt, atMs = Date.now()) {
  if (!sectionsInOrder(test) || !attempt || attempt.status !== 'in_progress' || attempt.isLocked) return attempt;
  const state = resolveSections(test, attempt, atMs);
  if (!state.changed) return attempt;
  const stored = sectionStateOf(attempt);
  const log = [...(stored.log || []), ...state.closed];
  // The whole (small) state at once, over the state that was read: index and entry together say where the paper was.
  const expect = attempt.sections
    ? { id: attempt.id, status: 'in_progress', 'sections.index': stored.index, 'sections.enteredAt': stored.enteredAt ?? null }
    : { id: attempt.id, status: 'in_progress', sections: null };
  // A forward-only section's place and moves: kept; a section newly reached starts at its first question.
  const sections = { index: state.index, enteredAt: state.enteredAt, extraAt: state.extraAt, log, at: state.at, moves: stored.moves || [] };
  const applied = await updateAttemptWhere(test.code, registration.id, expect, { $set: { sections } });
  const fresh = applied ? { ...attempt, sections } : (await attemptContext(attempt.id))?.attempt || attempt;
  if (applied && state.done) return finalizeAttempt(test, registration, fresh, { by: 'time' });
  return fresh;
}

/** A forward-only section's place, as a write expects it: 0 matches a paper begun before places were kept. */
const placeExpect = (at) => ((Number(at) || 0) === 0 ? { $in: [0, null] } : Number(at));

/**
 * Sections one at a time: what a write must still find to land - the same
 * section open and, in a forward-only one, the same question open.
 */
function sectionGuard(test, attempt) {
  const state = sectionStateOf(attempt);
  return { 'sections.index': state.index, ...(openSection(test, attempt)?.forward ? { 'sections.at': placeExpect(state.at) } : {}) };
}

/**
 * A forward-only section: why a question in it other than the open one takes
 * no answer - left behind (final), or not reached yet. Null for any other.
 */
function forwardRefusal(test, attempt, questionId) {
  const open = openSection(test, attempt);
  const position = open?.forward ? open.questionIds.indexOf(questionId) : -1;
  if (position === -1 || position === open.at) return null;
  return position < open.at
    ? new PublicTestError(409, 'You moved on from that question, so its answer is final.', 'QUESTION_LEFT')
    : new PublicTestError(409, 'That question is not open yet.', 'QUESTION_AHEAD');
}

/** The paper as this student sees it, including where the venue check stands. */
async function studentView(test, registration, attempt) {
  const current = await syncSections(test, registration, await syncStrict(test, registration, attempt));
  return attemptView(test, current, currentMs(), { venue: venueClosed(test, registration, current) });
}

/** private: detected; mobile: a phone browser (no extensions); declared: the student said so; unknown: no signal. */
const WINDOW_CHECKS = ['private', 'mobile', 'declared', 'unknown'];
/** Private-window tests bind everyone who sits them except the test's own creator. */
const mustUsePrivateWindow = (req, test) => Boolean(test.requirePrivateWindow) && test.ownerEmail !== adminEmail(req);

/**
 * Spread draw: this student's place in the order papers are made - while they
 * wait (preparePaper), or at Begin - taken once and kept, so a reload or an
 * admin's restart gives them the same block.
 */
async function paperSlotFor(test, registration) {
  if (test.questionDraw !== 'spread') return null;
  if (Number.isInteger(registration.paperSlot)) return registration.paperSlot;
  // One atomic increment: no queue needed, even with the whole class pressing Begin at once.
  const before = await tests().findOneAndUpdate(
    { code: test.code },
    { $inc: { paperSlots: 1 } },
    { returnDocument: 'before', projection: { paperSlots: 1 } }
  );
  return Number(before?.paperSlots) || 0;
}

/**
 * One test at a time per account: a paper cannot be started while the same
 * email still has an unsubmitted paper on another test that is not closed.
 * Submitting that one - or the admin closing it - frees them.
 */
async function refuseIfSittingAnotherTest(test, registration) {
  const open = await registrations().find(
    { collegeEmail: registration.collegeEmail, 'attempt.status': 'in_progress', testCode: { $ne: test.code } },
    { projection: { testCode: 1 } }
  ).toArray();
  const other = open.length
    ? await tests().findOne({ code: { $in: open.map((entry) => entry.testCode) }, isClosed: { $ne: true } }, { projection: { code: 1, title: 1 } })
    : null;
  if (other) {
    throw new PublicTestError(409, `You are still sitting "${other.title}" (${other.code}). Submit that test before starting another one.`, 'OTHER_TEST_IN_PROGRESS');
  }
}

/**
 * Made while the student waits for the test to start (their waiting page asks
 * for the test every few seconds - getTest), so that Begin - when the whole
 * class presses it at once - has less to do: their place in the question draw
 * is taken now, one student at a time, rather than by everyone in the same
 * instant, and their questions and option order are put in order now. The very
 * paper Begin would make (the same seed and place), kept on the server and
 * never sent: nothing of it reaches the page before they begin. Made again if
 * the paper changes before Start (paperBasis); never once the test has started.
 */
export async function preparePaper(test, registration) {
  if (!registration || registration.status !== 'approved' || registration.attempt || test.isStarted || test.isClosed) return;
  const basis = paperBasis(test, registration);
  if (registration.preparedBasis === basis || preparing >= PREPARING_AT_ONCE) return;
  preparing += 1;
  try {
    await makePaperAhead(test, registration, basis);
  } finally {
    preparing -= 1;
  }
}

/**
 * Papers made ahead at the same moment, at most. A whole class polling in the
 * same second - just after a bulk approval, say - is answered as before, and
 * the rest of their papers are made on a later poll (or at Begin): the
 * waiting page never queues behind this work.
 */
const PREPARING_AT_ONCE = 8;
let preparing = 0;

async function makePaperAhead(test, registration, basis) {
  const paperSlot = await paperSlotFor(test, registration);
  const slot = Number.isInteger(paperSlot) && paperSlot !== registration.paperSlot ? { paperSlot } : {};
  const keep = (fields) => (Object.keys(fields).length
    ? registrations().updateOne({ testCode: test.code, id: registration.id, attempt: null }, { $set: fields })
    : null);
  let preparedPaper;
  try {
    preparedPaper = { ...paperQuestions(test, { ...registration, paperSlot }, attemptSeed(test, registration)), preparedAt: now() };
  } catch (error) {
    // Not ready (a question bank still being written): the place in the draw
    // is kept all the same, so the next poll does not take another.
    await keep(slot);
    throw error;
  }
  await keep({ preparedPaper, preparedBasis: basis, ...slot });
  registration.preparedBasis = basis;
}

export async function startAttempt(req, code, raw = {}) {
  let test = await requireTestForStudent(req, code);
  // Pressing Begin the second the countdown ends may beat the scheduler.
  if (await startIfDue(test)) test = await requireTestForStudent(req, code);
  const registration = requireRegistration(req, test, true);
  if (test.isClosed) throw new PublicTestError(403, 'This test has been completed.');
  if (!test.isStarted) throw new PublicTestError(403, 'The administrator has not started this test yet.');
  if (registration.attempt) return studentView(test, registration, registration.attempt);

  // Nobody may pick up a fresh paper once time is up. The admin extends the
  // end time to let a latecomer in.
  if (isTimeOver(test)) {
    throw new PublicTestError(403, 'The test time is over, so a new attempt cannot be started. Ask your administrator to extend the time.');
  }

  // The paper made while they waited (preparePaper), if it is still this test's paper.
  const [prepared] = await Promise.all([
    registration.preparedBasis === paperBasis(test, registration) ? preparedPaperOf(test.code, registration.id) : null,
    refuseIfSittingAnotherTest(test, registration)
  ]);
  if (mustUsePrivateWindow(req, test) && raw.window === 'normal') {
    throw new PublicTestError(403, 'This test must be taken in an Incognito (private) window. Open the test link in one and sign in there.');
  }
  // Phones only, or laptops only: decided here from what the page and the
  // request say (domain/device.js), whatever the page itself showed. Kept
  // even when Begin is refused, so the teacher sees a refused device too;
  // otherwise kept by the same write that creates the paper.
  const device = deviceFromRequest(req, raw.device);
  const deviceWrite = deviceUpdate(registration, device, 'begin');
  const keepDevice = () => (deviceWrite ? recordDevice(test, registration, device, 'begin') : null);
  const deviceCheck = deviceVerdict(test, registration, device, { exempt: ownsTest(req, test) });
  if (!deviceCheck.allowed) {
    await keepDevice();
    throw new PublicTestError(403, deviceRefusal(deviceCheck.rule, device), 'DEVICE_NOT_ALLOWED');
  }
  const initialLocation = await verifyStartLocation(test, registration, raw).catch(async (error) => {
    await keepDevice();
    throw error;
  });
  // The administrator's explicit Start action is the gate. Registration times
  // organise the cohort; they are not a second block after Start.
  const paperSlot = await paperSlotFor(test, registration);
  const attempt = buildAttempt(null, test, { ...registration, paperSlot }, prepared && { questions: prepared.questions, answers: prepared.answers });
  // Private-window tests: what the student's browser looked like when they
  // began - see client/src/lib/private-mode.js. Shown on the dashboard.
  if (test.requirePrivateWindow) attempt.windowCheck = WINDOW_CHECKS.includes(raw.window) ? raw.window : 'unknown';
  // What they began on, kept with the paper: the dashboard shows it, and a
  // paper later opened on another kind of device is noted against it.
  attempt.device = { kind: device.kind, label: device.label };
  if (initialLocation) {
    attempt.locationChecks[initialLocation.status] = 1;
    attempt.locationChecks.last = { ...initialLocation, checkedAt: now(), trigger: 'start' };
    attempt.locationTrail = [locationReading(raw, initialLocation, attempt.locationChecks.last.checkedAt, 'start')];
  }
  // When the admin presses Start, every waiting student asks for a paper at
  // once, and a double tap sends two requests. Only the first may create the
  // paper; any other gets the one that won rather than replacing it.
  const created = await registrations().updateOne(
    { testCode: test.code, id: registration.id, attempt: null },
    {
      $set: { attempt, paperSlot, ...deviceWrite?.$set },
      $unset: { preparedPaper: '', preparedBasis: '' },
      ...(deviceWrite?.$push ? { $push: deviceWrite.$push } : {})
    }
  );
  if (created.matchedCount === 1) return studentView(test, registration, attempt);
  const existing = registrationFor(req, await requireTestForStudent(req, code));
  if (!existing?.attempt) throw new PublicTestError(409, 'Your paper could not be created. Try again.');
  return studentView(test, registration, existing.attempt);
}

export async function getAttempt(req, code, windowKind = null) {
  const test = await requireTestForStudent(req, code);
  const registration = requireRegistration(req, test, true);
  if (!registration.attempt) throw new PublicTestError(404, 'No test attempt has started yet.', 'NO_ATTEMPT');
  // Turned on while the paper was open: note which window it is continued in.
  if (test.requirePrivateWindow && !registration.attempt.windowCheck && registration.attempt.status === 'in_progress' && WINDOW_CHECKS.includes(windowKind)) {
    await updateAttemptWhere(test.code, registration.id, { id: registration.attempt.id, windowCheck: null }, { $set: { windowCheck: windowKind } });
    registration.attempt.windowCheck = windowKind;
  }
  const checked = await checkIn(test, registration, registration.attempt);
  const attempt = await enforceAwayLimit(test, registration, checked);
  return studentView(test, registration, attempt);
}

/**
 * Where this reading leaves the student. One stray fix never shuts a paper:
 * it takes `config.locationStrikes` readings in a row outside the venue. A
 * reading inside clears the run at once, and an inconclusive one (poor GPS,
 * or permission refused) leaves it where it was.
 */
export function venueVerdict(checks, status, atMs = Date.now()) {
  const streak = status === 'outOfRange' ? (checks?.outsideStreak || 0) + 1
    : status === 'inRange' ? 0
      : checks?.outsideStreak || 0;
  const wasOutside = Boolean(checks?.outsideSince);
  const outside = status === 'inRange' ? false : wasOutside || streak >= Math.max(1, Number(config.locationStrikes) || 2);
  return {
    outsideStreak: streak,
    outsideSince: outside ? (checks?.outsideSince || new Date(atMs)) : null,
    left: outside && !wasOutside,
    returned: !outside && wasOutside
  };
}

/**
 * True while the student must not be answering: the venue check says they are
 * away from it, or the paper has stopped reporting where it is. An admin's
 * location exception lifts it.
 */
export function venueClosed(test, registration, attempt, atMs = Date.now()) {
  if (!test.locationRequired || registration.locationOverride) return null;
  const checks = attempt?.locationChecks || {};
  if (checks.outsideSince) {
    return { reason: 'outside', since: checks.outsideSince, distanceMeters: checks.last?.distanceMeters ?? null };
  }
  const lastAt = checks.last?.checkedAt ? dateMs(checks.last.checkedAt) : dateMs(attempt?.startedAt);
  const graceMs = (Number(config.locationGraceSeconds) || 180) * 1000;
  if (Number.isFinite(lastAt) && atMs - lastAt > graceMs) {
    return { reason: 'silent', since: new Date(lastAt), distanceMeters: null };
  }
  return null;
}

export async function recordLocationCheck(req, attemptId, raw = {}) {
  const { test, registration, attempt } = await ownedAttempt(req, attemptId);
  if (!test.locationRequired) throw new PublicTestError(409, 'This test does not use venue monitoring.');
  if (attempt.status === 'submitted') throw new PublicTestError(409, 'This test attempt has already been submitted.');
  const trigger = ['question', 'timer', 'manual', 'blocked', 'submit'].includes(raw.trigger) ? raw.trigger : 'timer';
  const check = classifyLocationCheck(test, raw);
  const checkedAt = now();
  const verdict = registration.locationOverride
    ? { outsideStreak: 0, outsideSince: null, left: false, returned: false }
    : venueVerdict(attempt.locationChecks, check.status, checkedAt.getTime());
  const update = {
    $inc: { [`locationChecks.${check.status}`]: 1 },
    $set: {
      'locationChecks.last': { ...check, checkedAt, trigger },
      'locationChecks.outsideStreak': verdict.outsideStreak,
      'locationChecks.outsideSince': verdict.outsideSince
    },
    // Every reading, with where it was, for the teacher's Location tab.
    $push: { locationTrail: { $each: [locationReading(raw, check, checkedAt, trigger)], $slice: -LOCATION_TRAIL_LIMIT } }
  };
  // Leaving the venue and coming back both belong in the student's timeline.
  if (verdict.left || verdict.returned) {
    Object.assign(update.$push, logEvent({
      type: verdict.left ? 'venue_left' : 'venue_returned',
      createdAt: checkedAt,
      durationMs: verdict.returned && attempt.locationChecks?.outsideSince
        ? Math.max(0, checkedAt.getTime() - dateMs(attempt.locationChecks.outsideSince))
        : null,
      detail: check.distanceMeters === null ? null : `${Math.round(check.distanceMeters)} m`
    }));
  }
  // The tally the admin reads: how many times they left, and for how long.
  if (verdict.left) update.$inc['locationChecks.outsideCount'] = 1;
  if (verdict.returned && attempt.locationChecks?.outsideSince) {
    update.$inc['locationChecks.outsideMs'] = Math.max(0, checkedAt.getTime() - dateMs(attempt.locationChecks.outsideSince));
  }
  if (trigger === 'submit') update.$set['locationChecks.submit'] = { ...check, checkedAt };
  await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress' }, update);
  const stored = (await attemptContext(attempt.id))?.attempt || attempt;
  return {
    code: test.code,
    attemptId: attempt.id,
    locationChecks: stored.locationChecks || { inRange: 0, outOfRange: 0, inconclusive: 0, last: null },
    venue: venueClosed(test, registration, stored)
  };
}

function readAnswerPayload(question, assigned, raw) {
  // Answered with files, sent one by one through their own route (addAnswerFile below).
  if (question.upload) throw new PublicTestError(400, 'This question is answered with a file. Add it with the question\'s upload button.');
  if (question.manualGrading) {
    const answerText = String(raw.answerText ?? '').trim();
    if (answerText.length > 4000) throw new PublicTestError(400, 'Short answers must be 4,000 characters or fewer.');
    return { answerText, selectedOptions: [] };
  }
  const selected = Array.isArray(raw.selectedOptions) ? [...new Set(raw.selectedOptions.map(String))] : null;
  const allowed = (assigned.optionOrder || []).map(String);
  if (!selected || !selected.every((item) => allowed.includes(item)) || (question.type === 'mcq' && selected.length > 1)) {
    throw new PublicTestError(400, 'That answer selection is invalid.');
  }
  return { answerText: '', selectedOptions: selected };
}

/**
 * The single write path for a student's answer. Before the deadline any question
 * can be written and rewritten; after it (and a short grace) nothing is taken.
 * Under strict timing only the open question can be written.
 */
export async function saveAnswer(req, attemptId, raw) {
  const { test, registration, attempt } = await ownedAttempt(req, attemptId);
  return studentView(test, registration, await writeAnswer(test, registration, attempt, raw));
}

/**
 * Checks and saves one answer on an attempt already loaded, and returns the
 * attempt as it now stands - handed in, if it was submitted meanwhile. Moving
 * on under strict timing saves the answer on screen with this too, in the same
 * request, without loading the paper twice.
 */
async function writeAnswer(test, registration, owned, raw) {
  // Handed in (by the clock or the test's Close) while this device was
  // offline: only an answer held back by the connection may still come.
  if (owned.status === 'submitted') return (await takeLateAnswer(test, registration, owned, owned, raw)) || owned;
  const closed = venueClosed(test, registration, owned);
  if (closed) {
    throw new PublicTestError(403, closed.reason === 'outside'
      ? 'You are away from the test venue, so answers cannot be saved. Go back to the venue - the paper opens again by itself.'
      : 'Your location could not be checked. Allow location access and stay at the venue to carry on.', 'VENUE_CLOSED');
  }
  // Answers queued while offline arrive here first when the connection comes
  // back: the offline period is noted (never counted as leaving) first.
  const checked = await checkIn(test, registration, owned);
  requireWritableAttempt(checked);
  if (checked.status === 'submitted') return (await takeLateAnswer(test, registration, owned, checked, raw)) || checked;

  const questionId = asInteger(raw?.questionId, 1, Number.MAX_SAFE_INTEGER);
  const assigned = (checked.questions || []).find((entry) => entry.questionId === questionId);
  const question = assigned && (test.questions || []).find((entry) => entry.id === questionId);
  if (!question) throw new PublicTestError(404, 'That question is not on your paper.');

  if (test.isClosed || (!checked.pausedAt && !acceptsAttemptAnswers(test, checked))) {
    const late = await takeLateAnswer(test, registration, owned, checked, raw);
    if (late) return late;
    throw new PublicTestError(409, test.isClosed ? 'This test is closed, so answers can no longer be saved.' : TIME_OVER_MESSAGE, 'TIME_OVER');
  }
  if (checked.pausedAt) throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  // Strict timing: the paper as synced (the open question's clock may just
  // have started), so what is returned carries that too. A question that
  // closed while this device was offline may still take the answer made on it.
  let strictOpen = null;
  if (isStrict(test)) {
    try {
      strictOpen = await refuseUnlessOpenQuestion(test, registration, checked, questionId);
    } catch (error) {
      if (error?.code !== 'QUESTION_CLOSED') throw error;
      const latest = (await attemptContext(checked.id))?.attempt || checked;
      const late = await takeLateAnswer(test, registration, owned, latest, raw);
      if (late) return late;
      throw error;
    }
  }
  const strictIndex = strictOpen ? strictOpen.index : null;
  let attempt = strictOpen ? strictOpen.attempt : checked;
  // Sections one at a time: only the open section's questions, while its time
  // (and a moment's grace) lasts. One closed while this device was offline may
  // still take the answer made in it (late-answers.js).
  let sectionIndex = null;
  let guard = null;
  if (sectionsInOrder(test)) {
    const synced = await syncSections(test, registration, attempt);
    if (synced.status === 'submitted') return (await takeLateAnswer(test, registration, owned, synced, raw)) || synced;
    if (!takesAnswerInSection(test, synced, questionId)) {
      const late = await takeLateAnswer(test, registration, owned, synced, raw);
      if (late) return late;
      // Forward only: a question left behind (or not reached yet) is not this one.
      const refusal = forwardRefusal(test, synced, questionId);
      if (refusal) throw refusal;
      throw new PublicTestError(409, 'That section is closed - the paper has moved on.', 'SECTION_CLOSED');
    }
    sectionIndex = sectionStateOf(synced).index;
    guard = sectionGuard(test, synced);
    attempt = synced;
  }

  const { answerText, selectedOptions } = readAnswerPayload(question, assigned, raw || {});
  const hasContent = question.manualGrading ? answerText.length > 0 : selectedOptions.length > 0;
  // "Answer any N" in its section (domain/sections.js): checked now, and again
  // in the write's turn below, so two answers sent at once cannot both get in.
  const limitProblem = answerLimitProblem(test, attempt, questionId, hasContent);
  if (limitProblem) throw new PublicTestError(409, limitProblem, 'ANSWER_LIMIT');
  const recheckLimit = Boolean(limitProblem === null && hasContent && answerLimitFor(test, questionId))
    && !isAnswered((attempt.answers || []).find((entry) => entry.questionId === questionId));
  // Clearing a selection before the deadline returns the question to "blank",
  // so it stays answerable once the deadline passes.
  const answeredAt = hasContent ? now() : null;

  // The checks above ran on a read that may already be stale: the student may
  // have submitted from another tab, or been locked. Say that in the write
  // itself, so it lands only if it is still allowed.
  const expect = { id: attempt.id, status: 'in_progress', isLocked: { $ne: true } };
  // Strict timing: and only while this question is still the open one.
  if (strictIndex !== null) expect['strict.index'] = strictIndex;
  // Sections one at a time: and only while its section (forward only: its question) is still the open one.
  if (guard) Object.assign(expect, guard);
  // The activity report's entry rides in the same write. A short answer
  // autosaves while it is typed, so saves close together make one entry.
  const lastLogged = (attempt.answerLog || []).at(-1);
  const stillTyping = question.manualGrading && hasContent && lastLogged?.questionId === questionId
    && !lastLogged.cleared && Date.now() - dateMs(lastLogged.at) < TYPING_MERGE_MS;
  const update = { $set: {
    'answers.$[ans].selectedOptions': selectedOptions,
    'answers.$[ans].answerText': answerText,
    'answers.$[ans].answeredAt': answeredAt
  } };
  if (stillTyping) {
    // Same entry, now holding the answer's latest length.
    update.$set[`answerLog.${attempt.answerLog.length - 1}.textLength`] = answerText.length;
  } else {
    update.$push = { answerLog: { $each: [{
      questionId, at: now(), selectedOptions, textLength: answerText.length, cleared: !hasContent
    }], $slice: -ANSWER_LOG_MAX } };
  }
  // Takes its turn with an edit rewriting this paper (see serializePaperWrite).
  const applied = await serializePaperWrite(test.code, registration.id, async () => {
    if (recheckLimit) {
      // The answers as they are now, in this paper's turn: another answer may have landed since they were read.
      const stored = await registrations().findOne({ testCode: test.code, id: registration.id }, { projection: { _id: 0, 'attempt.answers.questionId': 1, 'attempt.answers.answeredAt': 1 } });
      const problem = answerLimitProblem(test, { ...attempt, answers: stored?.attempt?.answers || [] }, questionId, true);
      if (problem) throw new PublicTestError(409, problem, 'ANSWER_LIMIT');
    }
    return updateAttemptWhere(test.code, registration.id, expect, update, { arrayFilters: [{ 'ans.questionId': questionId }] });
  });

  if (!applied) {
    const latest = (await attemptContext(attempt.id))?.attempt;
    if (!latest) throw new PublicTestError(404, 'Test attempt not found.');
    if (latest.status === 'submitted') return latest;
    requireWritableAttempt(latest);
    if (strictIndex !== null && (latest.strict?.index ?? 0) !== strictIndex) {
      throw new PublicTestError(409, 'That question is closed — the paper has moved on to the next one.', 'QUESTION_CLOSED');
    }
    if (sectionIndex !== null && sectionStateOf(latest).index !== sectionIndex) {
      throw new PublicTestError(409, 'That section is closed - the paper has moved on.', 'SECTION_CLOSED');
    }
    const refusal = guard ? forwardRefusal(test, latest, questionId) : null;
    if (refusal) throw refusal;
    throw new PublicTestError(409, 'Your answer could not be saved. Try again.');
  }
  const answers = (attempt.answers || []).map((entry) => entry.questionId === questionId
    ? { ...entry, selectedOptions, answerText, answeredAt }
    : entry);
  return { ...attempt, answers };
}

/**
 * An answer made on the device before its time ran out but held there by a
 * lost connection (domain/late-answers.js): taken now, marked "arrived late"
 * with when the device says it was made and when it came, and on the
 * timeline for the teacher. Null when it may not be taken - the caller then
 * refuses it as before. `owned` is the paper as read before this request
 * checked in, which says when the server last heard from it.
 */
async function takeLateAnswer(test, registration, owned, current, raw) {
  const lateMs = (Number(config.lateAnswerMinutes) || 0) * 60_000;
  const questionId = asInteger(raw?.questionId, 1, Number.MAX_SAFE_INTEGER);
  const madeAtMs = Number(raw?.madeAt);
  if (!lateMs || !questionId || !Number.isFinite(madeAtMs) || !current) return null;
  // Marks made final are not changed by anything, this included.
  if (current.status === 'submitted' && resultsFrozen(test)) return null;
  if (current.status === 'in_progress' && (current.isLocked || current.pausedAt)) return null;
  const atMs = Date.now();
  const deadlineMs = lateAnswerDeadline(test, current, questionId, atMs, lateMs);
  if (deadlineMs === null) return null;
  const record = lateAnswerRecord({
    deadlineMs,
    madeAtMs,
    startedMs: dateMs(current.startedAt),
    lastSeenMs: owned.lastSeenAt ? dateMs(owned.lastSeenAt) : NaN,
    events: current.events || [],
    atMs
  });
  if (!record) return null;
  const assigned = (current.questions || []).find((entry) => entry.questionId === questionId);
  const question = assigned && (test.questions || []).find((entry) => entry.id === questionId);
  if (!question) return null;
  const { answerText, selectedOptions } = readAnswerPayload(question, assigned, raw);
  const stored = (current.answers || []).find((entry) => entry.questionId === questionId) || { questionId };
  // Sent again because the reply to the first send was lost: already taken.
  if (stored.late && stored.answerText === answerText && JSON.stringify(stored.selectedOptions || []) === JSON.stringify(selectedOptions)) return current;

  const hasContent = question.manualGrading ? answerText.length > 0 : selectedOptions.length > 0;
  // Past its section's "answer any N" (domain/sections.js): refused, late or not.
  if (answerLimitProblem(test, current, questionId, hasContent)) return null;
  const late = { madeAt: record.madeAt, arrivedAt: record.arrivedAt };
  const set = {
    'answers.$[ans].selectedOptions': selectedOptions,
    'answers.$[ans].answerText': answerText,
    'answers.$[ans].answeredAt': hasContent ? record.madeAt : null,
    'answers.$[ans].late': late
  };
  if (current.status === 'submitted') {
    // Marked as any handed-in answer is: worked out now, or left for the
    // teacher. A mark given by hand was for the answer this one replaces.
    const [graded] = gradeAnswers(test, { answers: [{ ...stored, selectedOptions, answerText, answeredAt: hasContent ? record.madeAt : null, isCorrect: null, marksOverride: false }] });
    set['answers.$[ans].isCorrect'] = graded.isCorrect;
    set['answers.$[ans].marksOverride'] = false;
  }
  const number = assigned.questionIndex + 1;
  const update = {
    $set: set,
    $inc: { 'integrity.lateAnswers': 1 },
    $push: {
      answerLog: { $each: [{ questionId, at: record.arrivedAt, selectedOptions, textLength: answerText.length, cleared: !hasContent, late }], $slice: -ANSWER_LOG_MAX },
      events: { $each: [{ type: 'late_answer', createdAt: record.arrivedAt, durationMs: null, detail: `Q${number}`, note: `Q${number}: made ${seconds(atMs - madeAtMs)} s before it arrived` }], $slice: -MAX_EVENTS }
    }
  };
  const expect = current.status === 'submitted'
    ? { id: current.id, status: 'submitted' }
    : { id: current.id, status: 'in_progress', isLocked: { $ne: true } };
  const applied = await serializePaperWrite(test.code, registration.id,
    () => updateAttemptWhere(test.code, registration.id, expect, update, { arrayFilters: [{ 'ans.questionId': questionId }] }));
  const latest = (await attemptContext(current.id))?.attempt;
  if (applied) return latest || current;
  // Handed in by the clock in the same moment: judged again on the paper as it now is.
  return latest && latest.status !== current.status ? takeLateAnswer(test, registration, owned, latest, raw) : null;
}

/**
 * Strict timing: only the open question takes answers, and only while its
 * time (plus a moment's grace for an answer already on its way) lasts.
 */
async function refuseUnlessOpenQuestion(test, registration, attempt, questionId) {
  const synced = await syncStrict(test, registration, attempt);
  const index = synced.strict?.index ?? 0;
  const open = strictPaper(test, synced)[index];
  if (synced.status !== 'in_progress' || !open || open.questionId !== questionId) {
    throw new PublicTestError(409, 'That question is closed — the paper has moved on to the next one.', 'QUESTION_CLOSED');
  }
  const shownMs = effectiveShownMs(synced.strict);
  // What it had left when this visit began: its whole time, unless it was opened before.
  if (open.seconds > 0 && shownMs !== null && Date.now() > shownMs + strictProgress(test, synced).leftMs(index) + STRICT_GRACE_MS) {
    throw new PublicTestError(409, 'The time for this question is over.', 'QUESTION_CLOSED');
  }
  return { index, attempt: synced };
}

/**
 * Strict timing: the student is done with the open question - they pressed
 * Next, or its time ran out on their screen. `questionId` says which one
 * they meant, so a repeated or late request can never skip a question they
 * have not seen. Moving on from the last question submits the paper.
 * The answer still on screen may ride along in `answer`, so moving on is one
 * request rather than a save followed by a move.
 */
export async function nextQuestion(req, attemptId, raw = {}) {
  // The paper is loaded once for the whole move: when time runs out, the next
  // question waits on this request, and every read is a trip to the database.
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (!isStrict(test)) throw new PublicTestError(409, 'This test lets you move between questions freely.');
  if (owned.pausedAt && owned.status !== 'submitted') throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  let loaded = owned;
  if (raw.answer && typeof raw.answer === 'object') {
    try {
      loaded = await writeAnswer(test, registration, owned, { ...raw.answer, questionId: raw.questionId });
    } catch (error) {
      // Too late for this answer is not a reason to stay on the question.
      if (error?.code !== 'QUESTION_CLOSED' && error?.code !== 'TIME_OVER') throw error;
      loaded = (await attemptContext(owned.id))?.attempt || owned;
    }
  }
  const checked = await checkIn(test, registration, loaded);
  if (checked.status === 'submitted') return studentView(test, registration, checked);
  requireWritableAttempt(checked);
  const attempt = await syncStrict(test, registration, checked);
  if (attempt.status === 'submitted') return studentView(test, registration, attempt);

  const paper = strictPaper(test, attempt);
  const index = attempt.strict?.index ?? 0;
  const open = paper[index];
  // Already moved on (a double tap, or the clock got there first).
  if (!open || open.questionId !== asInteger(raw.questionId, 1, Number.MAX_SAFE_INTEGER)) return studentView(test, registration, attempt);

  const progress = strictProgress(test, attempt);
  const reached = reachedOf(attempt.strict, paper.length);
  // The furthest question opened: leaving it early is what the Next setting is about.
  const newest = index >= reached - 1;
  const closedAt = now();
  // The question's start as it stands - moved on by any time away from it.
  const shownAt = attempt.strict?.shownAt ? new Date(effectiveShownMs(attempt.strict, closedAt.getTime())) : closedAt;
  // It ends when what it had left at this visit's start runs out.
  const endsMs = shownAt.getTime() + (open.seconds > 0 ? progress.leftMs(index) : 0);
  // Without a Next button, the newest timed question closes only when its time
  // is up (a moment early is the student's clock running ahead, not a skip) -
  // one gone back to may always be left for the next one already seen. Nor
  // does any move the device makes because time ran out on its screen
  // (`auto`) while the server still has time on it - given back for an
  // outage, say: the question opens again there rather than being lost.
  if (((!allowsNext(test) && newest) || raw.auto === true) && open.seconds > 0 && closedAt.getTime() < endsMs - EARLY_TIMEOUT_MS) {
    throw new PublicTestError(409, 'This question stays open until its time runs out.', 'QUESTION_OPEN');
  }
  const how = open.seconds > 0 && closedAt.getTime() >= endsMs - EARLY_TIMEOUT_MS ? 'time' : 'next';
  const closing = { questionId: open.questionId, shownAt, closedAt, how };
  // On to the next question that can open. Its time ran out here with none
  // ahead: back to one that still has time, where the test lets students go
  // back. Pressed with nothing ahead, Next hands the paper in.
  const after = strictProgress(test, attempt, [closing]);
  const target = nextOpenAfter(after, index, reached) ?? (raw.auto === true ? firstOpen(after, reached) : null);
  const done = target === null;
  const nextIndex = done ? paper.length : target;
  const nextReached = done ? reached : Math.max(reached, nextIndex + 1);
  // The device already shows the next question (opened from its sealed copy the
  // moment this one ran out): its clock starts now, without waiting for "on
  // screen". Only ever earlier than waiting would - never more time. Only a
  // question not opened before travels sealed.
  const sentAt = done || (raw.shownEarly === true && sealsAhead(test) && nextIndex >= reached) ? null : closedAt;
  // Moving on while still counted as away (only ever a race): the next
  // question starts with its clock stopped too.
  const pausedSince = !done && attempt.strict?.pausedSince ? closedAt : null;
  const moved = { index: nextIndex, shownAt: done ? null : closedAt, sentAt, pausedSince, reached: nextReached };
  const applied = await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', 'strict.index': index }, {
    $set: {
      'strict.index': moved.index, 'strict.shownAt': moved.shownAt, 'strict.sentAt': moved.sentAt, 'strict.pausedSince': moved.pausedSince,
      'strict.reached': moved.reached
    },
    $push: { 'strict.log': closing }
  });
  // Written only over what was read, so when it lands the paper as it now
  // stands is known without reading it back. Otherwise something else moved
  // it (another tab, the clock): read what that left.
  const fresh = applied
    ? { ...attempt, strict: { ...attempt.strict, ...moved, log: [...(attempt.strict?.log || []), closing] } }
    : (await attemptContext(attempt.id))?.attempt || attempt;
  if (applied && done) {
    return studentView(test, registration, await finalizeAttempt(test, registration, fresh, { by: how === 'time' ? 'time' : 'student' }));
  }
  return studentView(test, registration, fresh);
}

/**
 * Going back (a test with `strictPrevious`): the student leaves the open
 * question - its clock stops, keeping what it has left - for one they have
 * already seen that still has time: Previous, or its number along the top.
 * `questionId` is the question they are leaving, so a late or repeated
 * request never moves a paper that has moved on. The answer on screen may
 * ride along in `answer`, as with Next.
 */
export async function goToQuestion(req, attemptId, raw = {}) {
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (!allowsPrevious(test)) throw new PublicTestError(409, 'This test does not let you go back to a question.', 'NO_GOING_BACK');
  if (owned.pausedAt && owned.status !== 'submitted') throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  let loaded = owned;
  if (raw.answer && typeof raw.answer === 'object') {
    try {
      loaded = await writeAnswer(test, registration, owned, { ...raw.answer, questionId: raw.questionId });
    } catch (error) {
      if (error?.code !== 'QUESTION_CLOSED' && error?.code !== 'TIME_OVER') throw error;
      loaded = (await attemptContext(owned.id))?.attempt || owned;
    }
  }
  const checked = await checkIn(test, registration, loaded);
  if (checked.status === 'submitted') return studentView(test, registration, checked);
  requireWritableAttempt(checked);
  const attempt = await syncStrict(test, registration, checked);
  if (attempt.status === 'submitted') return studentView(test, registration, attempt);

  const paper = strictPaper(test, attempt);
  const index = attempt.strict?.index ?? 0;
  const open = paper[index];
  // Moved on meanwhile (its time ran out, or another tab): the paper as it now stands.
  if (!open || open.questionId !== asInteger(raw.questionId, 1, Number.MAX_SAFE_INTEGER)) return studentView(test, registration, attempt);
  const reached = reachedOf(attempt.strict, paper.length);
  const progress = strictProgress(test, attempt);
  const to = asInteger(raw.to, 0, paper.length - 1);
  if (to === null || to === index || to >= reached || progress.isFinal(to)) {
    throw new PublicTestError(409, 'That question cannot be opened again - its time is over.', 'QUESTION_CLOSED');
  }
  // In the newest question's last moments the next one's key is out (paper-seal.js):
  // going back now would leave that question readable. It opens in a moment.
  if (index === reached - 1 && paper[reached] && attempt.strict?.keyed === paper[reached].questionId) {
    throw new PublicTestError(409, 'This question is just ending. Go back once the next one is open.', 'QUESTION_ENDING');
  }
  const closedAt = now();
  const shownAt = attempt.strict?.shownAt ? new Date(effectiveShownMs(attempt.strict, closedAt.getTime())) : closedAt;
  const endsMs = open.seconds > 0 ? shownAt.getTime() + progress.leftMs(index) : Infinity;
  const how = closedAt.getTime() >= endsMs - EARLY_TIMEOUT_MS ? 'time' : to < index ? 'back' : 'next';
  const closing = { questionId: open.questionId, shownAt, closedAt, how };
  // Opened again now; its clock waits for the device to say it is on screen, as any question's does.
  const moved = { index: to, shownAt: closedAt, sentAt: closedAt, pausedSince: attempt.strict?.pausedSince ? closedAt : null, reached };
  const applied = await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', 'strict.index': index }, {
    $set: {
      'strict.index': moved.index, 'strict.shownAt': moved.shownAt, 'strict.sentAt': moved.sentAt, 'strict.pausedSince': moved.pausedSince,
      'strict.reached': moved.reached
    },
    $push: { 'strict.log': closing }
  });
  const fresh = applied
    ? { ...attempt, strict: { ...attempt.strict, ...moved, log: [...(attempt.strict?.log || []), closing] } }
    : (await attemptContext(attempt.id))?.attempt || attempt;
  return studentView(test, registration, fresh);
}

/**
 * Sections one at a time (domain/sections.js): the student is done with the
 * open section - they pressed Next section and said yes, or its time ran out
 * on their screen (`auto`). `sectionId` says which one they meant, so a
 * repeated or late request never closes a section they have not sat. The
 * next section opens now - or waits for its clock start. Leaving the last
 * section hands the paper in (the page uses Submit for that; this is its
 * time running out). Answers go before the move: the page sends them first.
 */
export async function nextSection(req, attemptId, raw = {}) {
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (!sectionsInOrder(test)) throw new PublicTestError(409, 'This test lets you move between its sections freely.', 'NOT_IN_ORDER');
  if (owned.pausedAt && owned.status !== 'submitted') throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  const checked = await checkIn(test, registration, owned);
  if (checked.status === 'submitted') return studentView(test, registration, checked);
  requireWritableAttempt(checked);
  const attempt = await syncSections(test, registration, await syncStrict(test, registration, checked));
  if (attempt.status === 'submitted') return studentView(test, registration, attempt);

  const list = sectionsOf(test);
  const state = sectionStateOf(attempt);
  const section = list[state.index];
  // Already moved on (a double tap, or the clock got there first), or still waiting for its start.
  if (!section || !state.enteredAt || section.id !== asInteger(raw.sectionId, 1, Number.MAX_SAFE_INTEGER)) return studentView(test, registration, attempt);
  const atMs = Date.now();
  const endMs = sectionEndMs(test, attempt, atMs, state);
  const timeUp = atMs >= endMs - EARLY_SECTION_END_MS;
  // Moved by the device because time ran out on its screen, while the server
  // still has time on it (given back for an outage, say): it carries on there.
  if (raw.auto === true && !timeUp) throw new PublicTestError(409, 'There is still time in this section.', 'SECTION_OPEN');
  const closedAt = new Date(timeUp ? Math.min(atMs, endMs) : atMs);
  const closing = { sectionId: section.id, enteredAt: new Date(state.enteredAt), closedAt, how: timeUp ? 'time' : 'student' };
  const nextIndex = state.index + 1;
  const done = nextIndex >= list.length;
  // The next section opens now - unless its clock start is still to come, when the student waits for it.
  const opensNow = !done && atMs >= opensAtMs(list[nextIndex]);
  const moved = { index: nextIndex, enteredAt: opensNow ? new Date(atMs) : null, extraAt: opensNow ? Number(attempt.extraMs) || 0 : null };
  const applied = await updateAttemptWhere(test.code, registration.id,
    { id: attempt.id, status: 'in_progress', 'sections.index': state.index, 'sections.enteredAt': state.enteredAt }, {
      $set: { 'sections.index': moved.index, 'sections.enteredAt': moved.enteredAt, 'sections.extraAt': moved.extraAt, 'sections.at': 0 },
      $push: { 'sections.log': closing }
    });
  const fresh = applied
    ? { ...attempt, sections: { ...state, ...moved, at: 0, log: [...(state.log || []), closing] } }
    : (await attemptContext(attempt.id))?.attempt || attempt;
  if (applied && done) {
    return studentView(test, registration, await finalizeAttempt(test, registration, fresh, { by: timeUp ? 'time' : 'student' }));
  }
  return studentView(test, registration, fresh);
}

/**
 * A forward-only section (domain/sections.js): the student leaves the open
 * question for the next one in the section. `sectionId` and `at` say which
 * question they meant to leave, so a repeated or late tap never skips one.
 * The question left is final from now on; the move goes in the Log. The
 * section's last question has no next: Next section (or Submit) leaves it.
 * Answers go before the move: the page sends them first.
 */
export async function nextQuestionInSection(req, attemptId, raw = {}) {
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (!sectionsInOrder(test)) throw new PublicTestError(409, 'This test lets you move between its questions freely.', 'NOT_IN_ORDER');
  if (owned.pausedAt && owned.status !== 'submitted') throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  const checked = await checkIn(test, registration, owned);
  if (checked.status === 'submitted') return studentView(test, registration, checked);
  requireWritableAttempt(checked);
  const attempt = await syncSections(test, registration, await syncStrict(test, registration, checked));
  if (attempt.status === 'submitted') return studentView(test, registration, attempt);

  const atMs = Date.now();
  const open = openSection(test, attempt, atMs);
  const leaving = asInteger(raw.at, 0, Number.MAX_SAFE_INTEGER);
  // Moved on already (a double tap, the clock), or not the question they meant: the paper as it is.
  if (!open || open.section.id !== asInteger(raw.sectionId, 1, Number.MAX_SAFE_INTEGER) || leaving !== open.at) return studentView(test, registration, attempt);
  if (!open.forward) throw new PublicTestError(409, 'This section lets you move between its questions freely.', 'NOT_FORWARD');
  if (open.at >= open.questionIds.length - 1) throw new PublicTestError(409, 'This is the last question of the section.', 'LAST_QUESTION');
  // Its time is over: the section closes on the next look, not a move.
  if (atMs >= open.endMs + SECTION_GRACE_MS) return studentView(test, registration, attempt);
  const state = sectionStateOf(attempt);
  const move = { sectionId: open.section.id, questionId: open.current, at: new Date(atMs) };
  const applied = await updateAttemptWhere(test.code, registration.id, {
    id: attempt.id, status: 'in_progress', isLocked: { $ne: true },
    'sections.index': state.index, 'sections.enteredAt': state.enteredAt, 'sections.at': placeExpect(state.at)
  }, {
    $set: { 'sections.at': open.at + 1 },
    $push: { 'sections.moves': { $each: [move], $slice: -MAX_MOVES } }
  });
  const fresh = applied
    ? { ...attempt, sections: { ...state, at: open.at + 1, moves: [...(state.moves || []), move].slice(-MAX_MOVES) } }
    : (await attemptContext(attempt.id))?.attempt || attempt;
  return studentView(test, registration, fresh);
}

/**
 * Whether questions travel ahead sealed (domain/paper-seal.js): a timer on each
 * question, so a change that comes because time ran out comes at a moment the
 * server knows in advance - the end of the open question's time. With Next
 * allowed too: the key still comes only in those last moments, so a student
 * moving on earlier waits for the server as before, and nothing is readable
 * any earlier than on a paper without Next.
 */
const sealsAhead = (test) => isStrict(test);

/**
 * The next few questions of a timed one-way paper, sealed: each encrypted with
 * its own key, unreadable until releaseNextKey gives that key. The device
 * fetches these while the student works, so a question is never waited for.
 * Nothing for any other paper, or one not being written right now.
 */
export async function questionsAhead(req, attemptId, raw = {}) {
  const { test, attempt } = await ownedAttempt(req, attemptId);
  const index = attempt.strict?.index ?? 0;
  if (!sealsAhead(test) || attempt.status !== 'in_progress' || attempt.pausedAt || attempt.isLocked || !attempt.strict) return { index, questions: [] };
  const paper = strictPaper(test, attempt);
  const atMs = currentMs();
  // The questions not opened yet, after the furthest one - where the student
  // is now when they have not gone back. From `from` on: the device asks only
  // for what it does not hold yet.
  const reached = reachedOf(attempt.strict, paper.length);
  const first = Math.max(reached, asInteger(raw.from, 0, paper.length) ?? 0);
  const questions = paper.slice(first, reached + AHEAD_COUNT).map((entry, offset) => {
    const assigned = (attempt.questions || []).find((item) => item.questionId === entry.questionId);
    const view = assigned ? paperQuestion(test, attempt, assigned, atMs) : null;
    if (!view) return null;
    return { questionId: entry.questionId, index: first + offset, seconds: entry.seconds || null, ...sealQuestion(questionKey(config.sessionSecret, attempt.id, entry.questionId), view) };
  }).filter(Boolean);
  return { index, questions };
}

/**
 * The key to the question after the open one - only in the open question's last
 * KEY_EARLY_MS by the server's clock, while it is running (not stopped by an
 * absence, a lock or a pause), on a timed one-way paper. So the next question
 * opens on the device the instant this one ends, and is never readable more
 * than that early. Too early: when to ask again. Not this paper, or nothing
 * next: none, and the device moves on as before.
 */
export async function releaseNextKey(req, attemptId, raw = {}) {
  const { test, registration, attempt } = await ownedAttempt(req, attemptId);
  const none = { ready: false };
  const state = attempt.strict;
  if (!sealsAhead(test) || attempt.status !== 'in_progress' || attempt.pausedAt || attempt.isLocked || attempt.awaySince) return none;
  if (!state?.shownAt || state.pausedSince) return none;
  const paper = strictPaper(test, attempt);
  const index = state.index ?? 0;
  const open = paper[index];
  const next = paper[index + 1];
  if (!open || !next || !open.seconds || open.questionId !== asInteger(raw.questionId, 1, Number.MAX_SAFE_INTEGER)) return none;
  // Only from the furthest question opened, onto one not opened yet: one gone
  // back to has the questions already seen after it, and those are not sealed.
  if (index !== reachedOf(state, paper.length) - 1) return none;
  const atMs = Date.now();
  const leftMs = effectiveShownMs(state, atMs) + strictProgress(test, attempt).leftMs(index) - atMs;
  if (leftMs > KEY_EARLY_MS) return { ready: false, retryInMs: Math.ceil(leftMs - KEY_EARLY_MS) };
  // Noted on the paper, so the next question's clock counts from this one's end
  // even if nothing more is heard from the device (resolveStrict). And this
  // one's end is final from now on: an "on screen" still to come can no longer
  // move it later, while the next question is already readable.
  if (state.keyed !== next.questionId || state.sentAt) {
    const noted = await updateAttemptWhere(test.code, registration.id,
      { id: attempt.id, status: 'in_progress', 'strict.index': index }, { $set: { 'strict.keyed': next.questionId, 'strict.sentAt': null } });
    if (!noted) return none;
  }
  return { ready: true, questionId: next.questionId, key: questionKey(config.sessionSecret, attempt.id, next.questionId).toString('base64') };
}


/**
 * The student's device says what it was sent is now on screen: the paper (on
 * each student's own time, `paper: true`) and, under strict timing, the open
 * question (`questionId`). Each clock still waiting for that starts now, but
 * no later than the shown grace after it was sent (domain/strict-timing.js
 * clockStartOnShown). So the seconds a weak connection spends delivering it
 * are given back, and holding this back gains a tampered page at most the
 * grace. Once per clock: a repeat, or one past the grace, changes nothing.
 */
export async function markShown(req, attemptId, raw = {}) {
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (owned.status !== 'in_progress' || owned.pausedAt) return studentView(test, registration, owned);
  const checked = await checkIn(test, registration, owned);
  if (checked.status !== 'in_progress' || checked.isLocked) return studentView(test, registration, checked);
  const atMs = Date.now();
  const expect = { id: checked.id, status: 'in_progress' };
  const set = {};
  if (raw.paper === true && checked.clockSentAt) {
    const start = clockStartOnShown(dateMs(checked.clockSentAt), dateMs(checked.startedAt), atMs, shownGraceMs(paperHasImages(test, checked)));
    if (start !== null) {
      set.startedAt = new Date(start);
      // The first section opened with the paper: its clock starts with it too.
      const sections = checked.sections;
      if (sections && sections.index === 0 && !(sections.log || []).length && sections.enteredAt && dateMs(sections.enteredAt) === dateMs(checked.startedAt)) {
        set['sections.enteredAt'] = set.startedAt;
      }
    }
    set.clockSentAt = null;
    expect.clockSentAt = checked.clockSentAt;
  }
  const questionId = asInteger(raw.questionId, 1, Number.MAX_SAFE_INTEGER);
  const open = isStrict(test) && checked.strict ? strictPaper(test, checked)[checked.strict.index ?? 0] : null;
  if (open && questionId === open.questionId) {
    const shown = acknowledgeShown(checked.strict, atMs, shownGraceMs(questionHasImage(test, open.questionId)));
    if (shown) {
      set['strict.shownAt'] = shown.shownAt;
      set['strict.sentAt'] = null;
      expect['strict.index'] = checked.strict.index ?? 0;
      expect['strict.sentAt'] = checked.strict.sentAt;
    }
  }
  if (!Object.keys(set).length) return studentView(test, registration, checked);
  // Conditional on what was read, so two of these crossing land once.
  await updateAttemptWhere(test.code, registration.id, expect, { $set: set });
  return studentView(test, registration, (await attemptContext(checked.id))?.attempt || checked);
}

export async function submitAttemptForStudent(req, attemptId, raw = {}) {
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (owned.pausedAt && owned.status !== 'submitted') throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  const attempt = await checkIn(test, registration, owned);
  // Handed in by the device because time ran out on its screen (`auto`): not while the server still has time
  // on the paper - given back for an outage, say. The student pressing Submit is never refused this way.
  if (raw.auto === true && attempt.status === 'in_progress' && !isAttemptTimeOver(test, attempt, Date.now())) {
    throw new PublicTestError(409, 'There is still time on this paper.', 'TIME_LEFT');
  }
  requireWritableAttempt(attempt);
  return studentView(test, registration, await finalizeAttempt(test, registration, attempt, { requireUnlocked: true }));
}

/* ------------------------------------------------ leaving and coming back */

const DAY_MS = 24 * 60 * 60 * 1000;
const seconds = (ms) => Math.ceil(ms / 1000);
const logEvent = (event) => ({ events: { $each: [event], $slice: -MAX_EVENTS } });

/**
 * Strict timing: the open question's clock stops while the student is away
 * from the paper or it is locked - its time counts only while they are on
 * it. The fields to write with the departure or the lock (none if it is
 * already stopped, or no question is open).
 */
function pauseQuestionClock(test, attempt, atDate) {
  return isStrict(test) && attempt?.strict?.shownAt && !attempt.strict.pausedSince ? { 'strict.pausedSince': atDate } : {};
}

/**
 * ...and starts again once they are back on it: no longer away, not locked.
 * The question's start moves on by the time it was stopped. Conditional on
 * the pause as read, so two requests arriving together move it once.
 */
async function resumeQuestionClock(test, registration, attempt) {
  const state = attempt?.strict;
  if (!state?.pausedSince || attempt.status !== 'in_progress' || attempt.isLocked || attempt.awaySince) return attempt;
  const shownAt = state.shownAt ? new Date(effectiveShownMs(state, Date.now())) : null;
  const applied = await updateAttemptWhere(test.code, registration.id,
    { id: attempt.id, status: 'in_progress', 'strict.index': state.index, 'strict.pausedSince': state.pausedSince },
    { $set: { 'strict.shownAt': shownAt, 'strict.pausedSince': null } });
  return applied ? { ...attempt, strict: { ...state, shownAt, pausedSince: null } } : (await attemptContext(attempt.id))?.attempt || attempt;
}

/**
 * Locks the attempt, once. Conditional, so two events crossing the limit at
 * the same moment produce one lock and one "locked" entry, not two.
 */
async function lockAttempt(test, registration, attempt, reason, counted = {}) {
  const lockedAt = now();
  await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', isLocked: { $ne: true } }, {
    $set: { isLocked: true, lockedAt, lockReason: reason, ...counted, ...pauseQuestionClock(test, attempt, lockedAt) },
    $inc: { 'integrity.lockCount': 1 },
    $push: logEvent({ type: 'attempt_locked', createdAt: lockedAt, durationMs: null, detail: reason })
  });
}

/**
 * Which limit, if any, the attempt is past right now: more exits than
 * allowed, or more time away IN TOTAL than allowed - counting an absence
 * still going on, so someone who never comes back cannot escape it.
 */
function limitReached(test, attempt, atMs) {
  const exitLimit = Number(test.fullscreenExitLimit) || 0;
  const awayLimitMs = (Number(test.fullscreenAbsenceLimitSeconds) || 0) * 1000;
  const exits = attempt.fullscreenExitCount || 0;
  if (exitLimit > 0 && exits > exitLimit) return `Left the test ${exits} times (${exitLimit} allowed).`;
  const ongoingMs = attempt.awaySince ? Math.max(0, atMs - dateMs(attempt.awaySince)) : 0;
  const totalMs = (attempt.fullscreenTotalAbsenceMs || 0) + ongoingMs;
  if (awayLimitMs > 0 && totalMs > awayLimitMs) {
    return `Away from the test for ${seconds(totalMs)} seconds in total (limit: ${test.fullscreenAbsenceLimitSeconds} seconds).`;
  }
  return null;
}

/**
 * Judges one absence - `key` names it - against the limits. Being past a
 * limit is a violation, counted once per absence however many events it
 * sends. With Lock on, the first "warnings before lock" violations only warn
 * and the next one locks (0 warnings: the first one locks). Without Lock -
 * or on a server with LOCK_ON_EXIT=false - nothing locks; the count is kept.
 */
async function enforceLimits(test, registration, attempt, key) {
  if (!key || !attempt || attempt.isLocked || attempt.status !== 'in_progress') return attempt;
  // "Record only" has no limits: every exit is already on the record.
  if (attempt.violationKey === key || violationActionOf(test) === 'record') return attempt;
  const reason = limitReached(test, attempt, Date.now());
  if (!reason) return attempt;
  const counted = { violationCount: (attempt.violationCount || 0) + 1, violationKey: key };
  if (locksOnViolation(test, config.lockOnExit) && counted.violationCount > warningsBeforeLockOf(test)) {
    await lockAttempt(test, registration, attempt, reason, counted);
  } else {
    await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', violationKey: attempt.violationKey ?? null }, {
      $set: counted,
      $push: logEvent({ type: 'attempt_warned', createdAt: now(), durationMs: null, detail: reason })
    });
  }
  return (await attemptContext(attempt.id))?.attempt || attempt;
}

/** One absence, however it is reported: when it began. */
const absenceKey = (since) => (since ? new Date(since).toISOString() : null);

/*
 * Leaving while typing an answer. On an iPhone a keyboard's own button - voice
 * typing on Gboard or SwiftKey, its settings - opens that keyboard's app, and
 * the test page is put away exactly as if the student had switched apps. The
 * page cannot tell the two apart, so the server decides on the way back, by
 * its own clock: back within KEYBOARD_GRACE_MS is a note for the teacher, not
 * a departure - at most KEYBOARD_NOTES_MAX times in a paper. Longer, or more
 * often, it counts like any other departure, from when it began.
 */
const KEYBOARD_GRACE_MS = 15_000;
const KEYBOARD_NOTES_MAX = 3;
const KEYBOARD_REASONS = ['tab_switch', 'focus_lost'];
const awayWhileTyping = (attempt) => Boolean(attempt?.awaySince && attempt.awayTyping);

/** The poll's view of a student who left and has not come back. */
const enforceAwayLimit = (test, registration, attempt) => {
  if (!attempt.awaySince) return attempt;
  // Maybe only their keyboard's app, still inside its grace: not judged yet.
  if (awayWhileTyping(attempt) && Date.now() - dateMs(attempt.awaySince) <= KEYBOARD_GRACE_MS) return attempt;
  return enforceLimits(test, registration, attempt, absenceKey(attempt.awaySince));
};

/**
 * Records one departure. A student is either present or away, so a second
 * "exit" while already away - Android fires both a visibility change and a
 * fullscreen exit for one press of Home - is the same departure, not another.
 * One that began while typing is only marked (the student shows as away) and
 * judged on the return - see KEYBOARD_GRACE_MS.
 */
async function recordLeave(test, registration, attempt, raw) {
  const reason = leaveReason(raw.detail);
  const createdAt = now();
  const typing = raw.typing === true && KEYBOARD_REASONS.includes(reason);
  const applied = await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', awaySince: null }, typing
    ? { $set: { awaySince: createdAt, awayTyping: reason, ...pauseQuestionClock(test, attempt, createdAt) } }
    : {
      $set: { awaySince: createdAt, awayTyping: null, ...pauseQuestionClock(test, attempt, createdAt) },
      $inc: { fullscreenExitCount: 1, 'integrity.leaveCount': 1, [`integrity.leaves.${reason}`]: 1 },
      $push: logEvent({ type: 'fullscreen_exit', createdAt, durationMs: null, detail: reason })
    });
  return applied && !typing ? absenceKey(createdAt) : null;
}

/**
 * The return from a departure that began while typing: a note if it was only
 * a moment, otherwise the departure and the return, counted as any other.
 */
async function recordTypingReturn(test, registration, attempt, raw, reported) {
  const reason = leaveReason(attempt.awayTyping);
  const createdAt = now();
  const sinceMs = dateMs(attempt.awaySince);
  const measured = raw.queued ? 0 : Math.max(0, createdAt.getTime() - sinceMs);
  const durationMs = Math.min(DAY_MS, Math.max(reported, measured));
  const notes = Number(attempt.integrity?.flags?.keyboard_app) || 0;
  const filter = { id: attempt.id, status: 'in_progress', awaySince: attempt.awaySince };
  if (durationMs <= KEYBOARD_GRACE_MS && notes < KEYBOARD_NOTES_MAX) {
    await updateAttemptWhere(test.code, registration.id, filter, {
      $set: { awaySince: null, awayTyping: null },
      $inc: { 'integrity.flags.keyboard_app': 1 },
      $push: logEvent({ type: 'integrity_flag', createdAt, durationMs, detail: 'keyboard_app', note: `back in ${seconds(durationMs)} s` })
    });
    return null;
  }
  const applied = await updateAttemptWhere(test.code, registration.id, filter, {
    $set: { awaySince: null, awayTyping: null },
    $inc: {
      fullscreenExitCount: 1, 'integrity.leaveCount': 1, [`integrity.leaves.${reason}`]: 1,
      fullscreenTotalAbsenceMs: durationMs, 'integrity.awayMs': durationMs
    },
    $max: { 'integrity.longestAwayMs': durationMs },
    $push: { events: { $each: [
      { type: 'fullscreen_exit', createdAt: attempt.awaySince, durationMs: null, detail: reason },
      { type: 'fullscreen_return', createdAt, durationMs, detail: reason }
    ], $slice: -MAX_EVENTS } }
  });
  return applied ? absenceKey(attempt.awaySince) : null;
}

/**
 * Records the return and how long the student was gone. The browser measures
 * that, but the server also knows when the departure arrived, and takes the
 * longer of the two so a tampered page cannot report "gone for 0 seconds".
 * An event that sat in the phone's offline queue is the exception: its
 * arrival time says nothing about when it happened.
 */
async function recordReturn(test, registration, attempt, raw) {
  const reported = asInteger(raw.durationMs, 0, DAY_MS);
  if (reported === null) throw new PublicTestError(400, 'Invalid fullscreen absence duration.');
  if (awayWhileTyping(attempt)) return recordTypingReturn(test, registration, attempt, raw, reported);
  const createdAt = now();
  const since = attempt.awaySince ? dateMs(attempt.awaySince) : null;
  const measured = since && !raw.queued ? Math.max(0, createdAt.getTime() - since) : 0;
  const durationMs = Math.min(DAY_MS, Math.max(reported, measured));
  const event = { type: 'fullscreen_return', createdAt, durationMs, detail: leaveReason(raw.detail) };
  // The admin revived the attempt while the student was still away: that
  // absence already caused the lock Revive forgave, so it goes on the record
  // but not against the limits again - or one absence would lock twice.
  const forgiven = !attempt.awaySince && createdAt.getTime() - durationMs < lastRevivedMs(attempt);

  const applied = await updateAttemptWhere(
    test.code,
    registration.id,
    { id: attempt.id, status: 'in_progress', awaySince: attempt.awaySince ?? null },
    {
      $set: { awaySince: null },
      $inc: { fullscreenTotalAbsenceMs: forgiven ? 0 : durationMs, 'integrity.awayMs': durationMs },
      $max: { 'integrity.longestAwayMs': durationMs },
      $push: logEvent(event)
    }
  );
  if (!applied || forgiven) return null;
  return absenceKey(attempt.awaySince) || `return:${createdAt.toISOString()}`;
}

/** When the attempt was last unlocked (by the admin's Revive or the lock wait), or 0. */
function lastRevivedMs(attempt) {
  const events = attempt.events || [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type === 'attempt_resumed') return dateMs(events[index].createdAt) || 0;
  }
  return 0;
}

/* ------------------------------------------- going offline, unlocking */

const OFFLINE_MS = () => (Number(config.offlineSeconds) || 60) * 1000;
const LOCK_WAIT_MS = () => (Number(config.lockWaitSeconds) || 0) * 1000;
// A silence that began before this server started is the server's own
// downtime, not the student leaving - see services/outage.js.
const SERVER_STARTED_MS = Date.now();
// "Last seen" is refreshed at most this often, to keep the class's writes down.
const SEEN_REFRESH_MS = 20_000;

/**
 * A locked attempt waits for the admin's Revive. Only where a lock wait is
 * configured (LOCK_WAIT_SECONDS) does it lift itself, and the limit counters
 * then start again from zero while the lifetime record keeps every exit.
 */
async function autoUnlock(test, registration, attempt) {
  if (!attempt.isLocked || test.isClosed) return attempt;
  // A lock waits for the admin unless a wait is configured; with locking off
  // - on the server, or for this test (switched to warn only) - a lock left
  // over from before is lifted now.
  if (locksOnViolation(test, config.lockOnExit) && (LOCK_WAIT_MS() <= 0 || !attempt.lockedAt || Date.now() - dateMs(attempt.lockedAt) < LOCK_WAIT_MS())) return attempt;
  const unlockedAt = now();
  // A timer on each question: the time the lock took comes back on the student's own end.
  const back = lockedMsToGiveBack(test, attempt, unlockedAt.getTime());
  const extra = extraTimeWrite(attempt, back);
  await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress', isLocked: true, lockedAt: attempt.lockedAt ?? null, ...extra.expect }, {
    $set: {
      isLocked: false, lockedAt: null, lockReason: null,
      fullscreenExitCount: 0, fullscreenTotalAbsenceMs: 0, violationCount: 0, violationKey: null, awaySince: null, lastSeenAt: null,
      ...extra.set
    },
    ...(extra.inc ? { $inc: extra.inc } : {}),
    $push: logEvent({ type: 'attempt_resumed', createdAt: unlockedAt, durationMs: back || null, detail: 'automatic' })
  });
  return (await attemptContext(attempt.id))?.attempt || attempt;
}

/**
 * Every request from the paper checks in here. The paper polls every 30-40
 * seconds, so a silence longer than the offline limit means the student was
 * disconnected - Wi-Fi off, data off, laptop asleep. That is NOTED for the
 * teacher - from when, for how long - and never counts as leaving the test:
 * it is not an exit, adds no time away and cannot lock the paper. Whatever
 * the student did meanwhile (switched app, left fullscreen) the page still
 * saw, kept on the device, and reports now. A student already recorded as
 * away is not noted twice: their return says how long they were gone.
 */
async function checkIn(test, registration, attempt) {
  if (!attempt || attempt.status !== 'in_progress') return attempt;
  let current = await autoUnlock(test, registration, attempt);
  const atMs = Date.now();
  const lastSeenMs = current.lastSeenAt ? dateMs(current.lastSeenAt) : null;
  const gapMs = lastSeenMs === null ? 0 : atMs - lastSeenMs;

  if (lastSeenMs !== null && lastSeenMs >= SERVER_STARTED_MS && !justWokeUp() && gapMs > OFFLINE_MS() && !current.isLocked && !current.awaySince) {
    const durationMs = Math.min(DAY_MS, gapMs);
    await updateAttemptWhere(
      test.code,
      registration.id,
      { id: current.id, status: 'in_progress', lastSeenAt: current.lastSeenAt, awaySince: null },
      {
        $set: { lastSeenAt: new Date(atMs) },
        $inc: { 'integrity.offlineCount': 1, 'integrity.offlineMs': durationMs },
        $max: { 'integrity.longestOfflineMs': durationMs },
        // From when the server last heard from the paper, which it refreshes
        // only every SEEN_REFRESH_MS: so "about" this long.
        $push: logEvent({ type: 'connection_lost', createdAt: new Date(lastSeenMs), durationMs, detail: null })
      }
    );
    current = (await attemptContext(current.id))?.attempt || current;
    return resumeQuestionClock(test, registration, current);
  }

  // Also covers attempts started before "last seen" existed: they start
  // being watched from now, never penalised for the time before.
  if (lastSeenMs === null || gapMs > SEEN_REFRESH_MS) {
    const seenAt = new Date(atMs);
    await updateAttemptWhere(test.code, registration.id, { id: current.id, status: 'in_progress' }, { $set: { lastSeenAt: seenAt } });
    current = { ...current, lastSeenAt: seenAt };
  }
  // Heard from the paper, present and unlocked (after an unlock, say): the
  // question's clock runs again.
  return resumeQuestionClock(test, registration, current);
}

/** Noted for the report; never counts as leaving and never locks. */
async function recordFlag(test, registration, attempt, raw) {
  // A check taken out (see RETIRED_FLAGS), sent by a page still open from before: dropped.
  if (RETIRED_FLAGS.includes(raw.detail)) return null;
  const reason = flagReason(raw.detail);
  if (!reason) throw new PublicTestError(400, 'Invalid integrity event.');
  await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress' }, {
    $inc: { [`integrity.flags.${reason}`]: 1 },
    $push: logEvent({ type: 'integrity_flag', createdAt: now(), durationMs: null, detail: reason })
  });
  return null;
}

const presenceHandlers = { exit: recordLeave, return: recordReturn, flag: recordFlag };

/**
 * Every write here is an increment or a push on the stored attempt - never a
 * copy of the attempt written back - so an exit and a return, or two students'
 * events, arriving at the same moment cannot erase each other.
 */
export async function recordFullscreenEvent(req, attemptId, raw) {
  const handler = Object.hasOwn(presenceHandlers, raw?.type) ? presenceHandlers[raw.type] : null;
  if (!handler) throw new PublicTestError(400, 'Invalid fullscreen event.');
  if (raw.type === 'return' && asInteger(raw.durationMs, 0, DAY_MS) === null) {
    throw new PublicTestError(400, 'Invalid fullscreen absence duration.');
  }
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  if (owned.status === 'submitted') throw new PublicTestError(409, 'This test attempt has already been submitted.');
  // Paused by the teacher: no paper on screen, so leaving it is not watched.
  if (owned.pausedAt) return { attempt: await studentView(test, registration, owned) };
  const attempt = await checkIn(test, registration, owned);

  const absence = await handler(test, registration, attempt, raw);
  const stored = (await attemptContext(attempt.id))?.attempt || attempt;
  const judged = await enforceLimits(test, registration, stored, absence);
  return { attempt: await studentView(test, registration, await resumeQuestionClock(test, registration, judged)) };
}

/**
 * Sends a short run of exit/return/integrity events in one HTTP request. Events
 * are still applied in order through the same validated write path, so batching
 * changes transport cost rather than exam rules.
 */
export async function recordFullscreenEvents(req, attemptId, raw = {}) {
  const events = Array.isArray(raw.events) ? raw.events : null;
  if (!events?.length || events.length > 30) throw new PublicTestError(400, 'Send between 1 and 30 integrity events.');
  let result = null;
  for (const event of events) result = await recordFullscreenEvent(req, attemptId, event);
  return { ...result, processed: events.length };
}

function resultRelease(test) {
  if (test.resultReleaseMode === 'instant') return { released: true, message: '' };
  if (test.resultReleaseMode === 'after_quiz') {
    return test.isClosed
      ? { released: true, message: '' }
      : { released: false, message: 'Marks will be shown after the administrator closes the test.' };
  }
  return test.resultsReleasedAt
    ? { released: true, message: '' }
    : { released: false, message: 'Marks will be shown after the administrator releases them.' };
}

/**
 * How many short answers on this attempt still wait for the admin's mark.
 * One left blank waits for nothing (papers submitted before blanks were
 * scored 0 automatically still have it unmarked).
 */
export function pendingManualCount(test, attempt) {
  const manual = new Set((test.questions || []).filter((question) => question.manualGrading).map((question) => question.id));
  return (attempt?.answers || []).filter((answer) => manual.has(answer.questionId) && answer.isCorrect === null && answer.answeredAt).length;
}

/**
 * Whether a student may download their own answers with the answer key. Only
 * once the test is closed - after the deadline, classmates still sitting it
 * may answer the questions they left blank, so the key must not be out yet -
 * and the release policy allows marks. Unmarked short answers do not hold it
 * back: the sheet shows them as ungraded, and is rebuilt on every download.
 */
export const responsesAvailable = (test, attempt) => attempt?.status === 'submitted'
  && Boolean(test.isClosed) && resultRelease(test).released;

/**
 * A student whose registration the teacher rejected sees no marks and no
 * answers of this test - on their Results page, in the download or by email -
 * however the marks are released. Rejected after handing in, that is a
 * cancelled result (the teacher's Cancel result): the paper stays, marked
 * Cancelled, and is left out of every class figure (overview-service,
 * spreadsheet). Approving them again (Restore result) shows everything.
 */
export const marksWithheld = (registration) => registration?.status === 'rejected';
export const WITHHELD_MESSAGE = 'Your teacher cancelled your result for this test, so your marks are not shown. Speak to them if this is wrong.';
/** What the student is told in place of their marks (resultSummary's shape). */
export const withheldSummary = () => ({ released: false, releaseMode: 'rejected', message: WITHHELD_MESSAGE, canDownload: false });

/**
 * What a student may see of a submitted attempt's marks: the score once the
 * test's release policy allows it and every short answer has been marked - or,
 * once the teacher has chosen to show marks before marking is finished
 * (releaseUnmarked), the score of what is marked so far, with the number of
 * short answers still unmarked. Shared by the results page and the student's
 * dashboard.
 */
export function resultSummary(test, attempt) {
  const release = resultRelease(test);
  if (!release.released) return { released: false, releaseMode: test.resultReleaseMode, message: release.message, canDownload: false };
  const canDownload = responsesAvailable(test, attempt);
  const pendingManual = pendingManualCount(test, attempt);
  if (pendingManual && !test.releaseUnmarked) {
    return {
      released: false, releaseMode: 'manual', message: 'Your short-answer response is awaiting manual marking.', pendingManual, canDownload
    };
  }
  return {
    released: true,
    releaseMode: test.resultReleaseMode,
    // Marks earned out of the paper's full marks; an unmarked answer counts nothing until it is marked.
    score: paperScore(attempt),
    totalMarks: paperMarks(test, attempt),
    // Worth of the short answers not marked yet: neither earned nor lost.
    pendingMarks: pendingMarks(test, attempt),
    answered: (attempt.answers || []).filter((answer) => answer.answeredAt).length,
    pendingManual,
    canDownload
  };
}

export async function attemptResult(req, attemptId) {
  const { test, attempt } = await ownedAttempt(req, attemptId);
  // An administrator can reset a submitted attempt. Returning the new attempt
  // lets an open results page send the student back into the reset test.
  // One reopened after a Close pressed by mistake goes straight back to the paper.
  if (attempt.status !== 'submitted') {
    return { ...attemptView(test, attempt), released: false, ...(attempt.reopenedAt ? { reopened: true } : { wasReset: true }) };
  }
  return { ...attemptView(test, attempt), ...resultSummary(test, attempt), feedback: feedbackView(attempt.feedback) };
}

/**
 * The student's feedback on the test, once their paper is handed in - all of
 * it optional (domain/feedback.js), and sent once: it cannot be changed
 * afterwards. It lands only on the paper as it still stands, and only if
 * none is there yet - two sends racing each other cannot both land.
 */
export async function saveFeedback(req, attemptId, raw = {}) {
  const { test, registration, attempt } = await ownedAttempt(req, attemptId);
  if (attempt.status !== 'submitted') throw new PublicTestError(409, 'Feedback opens once your test is handed in.', 'NOT_SUBMITTED');
  if (attempt.feedback) throw new PublicTestError(409, 'You have already sent feedback on this test.', 'FEEDBACK_SENT');
  const feedback = { ...readFeedback(raw), at: now() };
  const applied = await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'submitted', feedback: null }, { $set: { feedback } });
  if (!applied) {
    const current = (await attemptContext(attempt.id))?.attempt;
    if (current?.feedback) throw new PublicTestError(409, 'You have already sent feedback on this test.', 'FEEDBACK_SENT');
    throw new PublicTestError(409, 'Your paper changed while you wrote this. Reload the page and send it again.', 'NOT_SUBMITTED');
  }
  return { feedback: feedbackView(feedback) };
}

/* ------------------------------------------------- file-upload answers */

const ANSWER_UPLOAD_ID = /^[A-Za-z0-9_-]{8,64}$/;
const MB = 1024 * 1024;
/** Uploads begun on a paper, kept so a file still on its way when the time ran out can be told from one sent after. */
const FILE_INTENTS_MAX = 50;

const decodeFileName = (value) => {
  try { return decodeURIComponent(String(value || '')); } catch { return String(value || ''); }
};

/**
 * Until when a file for this question may still come, if one still on its
 * way may be taken at `atMs`; null when it may not. As a late answer's
 * (domain/late-answers.js) - and, under strict timing, a file picked on a
 * question the student then moved on from belongs to that question.
 */
function fileDeadlineMs(test, attempt, questionId, atMs, lateMs) {
  const deadline = lateAnswerDeadline(test, attempt, questionId, atMs, lateMs);
  if (deadline !== null || !isStrict(test) || attempt?.status !== 'in_progress') return deadline;
  const last = (attempt.strict?.log || []).findLast((entry) => entry.questionId === questionId);
  if (!last?.closedAt) return null;
  const endMs = dateMs(last.closedAt) + STRICT_GRACE_MS;
  return atMs > endMs + lateMs ? null : endMs;
}

/**
 * Whether a file that arrives after its time may still be taken - and when
 * it counts as made: the server saw its upload begin before the time ran out
 * (a big file on a slow phone), or the paper was offline across that moment
 * and the device says it was picked before (as any late answer).
 */
function lateFileRecord(test, owned, current, questionId, uploadId, madeAtMs) {
  const lateMs = (Number(config.lateAnswerMinutes) || 0) * 60_000;
  if (!lateMs || !current) return null;
  if (current.status === 'submitted' && resultsFrozen(test)) return null;
  if (current.status === 'in_progress' && (current.isLocked || current.pausedAt)) return null;
  const atMs = Date.now();
  const deadlineMs = fileDeadlineMs(test, current, questionId, atMs, lateMs);
  if (deadlineMs === null) return null;
  const intent = (current.fileIntents || []).find((entry) => entry.uploadId === uploadId && entry.questionId === questionId);
  if (intent && dateMs(intent.at) <= deadlineMs) return { madeAt: new Date(intent.at), arrivedAt: new Date(atMs) };
  const record = lateAnswerRecord({
    deadlineMs, madeAtMs, startedMs: dateMs(current.startedAt), lastSeenMs: owned.lastSeenAt ? dateMs(owned.lastSeenAt) : NaN, events: current.events || [], atMs
  });
  return record ? { madeAt: record.madeAt, arrivedAt: record.arrivedAt } : null;
}

/**
 * Whether the paper takes a file for this question now, as it would any
 * answer: `open` (noted as begun; under strict timing, only while its
 * question is the open one), or not - then only a late file may come.
 * Refused outright: what no answer gets past - a lock, a pause, the venue.
 */
async function openForFile(test, registration, owned, questionId, uploadId) {
  if (owned.status === 'submitted') return { attempt: owned, open: false, strictIndex: null, sectionExpect: null };
  const closed = venueClosed(test, registration, owned);
  if (closed) throw new PublicTestError(403, 'You are away from the test venue, so files cannot be added. Go back to the venue - the paper opens again by itself.', 'VENUE_CLOSED');
  const checked = await checkIn(test, registration, owned);
  requireWritableAttempt(checked);
  if (checked.status === 'submitted') return { attempt: checked, open: false, strictIndex: null, sectionExpect: null };
  if (test.isClosed || (!checked.pausedAt && !acceptsAttemptAnswers(test, checked))) return { attempt: checked, open: false, strictIndex: null, sectionExpect: null };
  if (checked.pausedAt) throw new PublicTestError(423, PAUSED_MESSAGE, 'PAUSED');
  let attempt = checked;
  let strictIndex = null;
  if (isStrict(test)) {
    try {
      const strictOpen = await refuseUnlessOpenQuestion(test, registration, checked, questionId);
      attempt = strictOpen.attempt;
      strictIndex = strictOpen.index;
    } catch (error) {
      if (error?.code !== 'QUESTION_CLOSED') throw error;
      return { attempt: (await attemptContext(checked.id))?.attempt || checked, open: false, strictIndex: null, sectionExpect: null };
    }
  }
  // Sections one at a time: only while its section (forward only: its question) is the open one.
  let sectionExpect = null;
  if (sectionsInOrder(test)) {
    attempt = await syncSections(test, registration, attempt);
    if (attempt.status === 'submitted' || !takesAnswerInSection(test, attempt, questionId)) return { attempt, open: false, strictIndex: null, sectionExpect: null };
    sectionExpect = sectionGuard(test, attempt);
  }
  // A first file for this question past its section's "answer any N".
  if (uploadId && !filesOf(attempt, questionId).length) {
    const problem = answerLimitProblem(test, attempt, questionId, true);
    if (problem) throw new PublicTestError(409, problem, 'ANSWER_LIMIT');
  }
  // Noted before the file streams in: should the time run out while it does, the server saw it begin in time.
  if (uploadId) {
    await updateAttemptWhere(test.code, registration.id, { id: attempt.id, status: 'in_progress' },
      { $push: { fileIntents: { $each: [{ uploadId, questionId, at: now() }], $slice: -FILE_INTENTS_MAX } } });
  }
  return { attempt, open: true, strictIndex, sectionExpect };
}

function fileQuestionOf(test, attempt, rawQuestionId) {
  const questionId = asInteger(rawQuestionId, 1, Number.MAX_SAFE_INTEGER);
  const assigned = (attempt.questions || []).find((entry) => entry.questionId === questionId);
  const question = assigned && (test.questions || []).find((entry) => entry.id === questionId);
  if (!question) throw new PublicTestError(404, 'That question is not on your paper.');
  if (!question.upload) throw new PublicTestError(400, 'That question is not answered with a file.');
  return { questionId, assigned, question };
}

const filesOf = (attempt, questionId) => ((attempt?.answers || []).find((entry) => entry.questionId === questionId)?.files || []);
const filesReply = (attempt, questionId, extra = {}) => ({ questionId, files: filesOf(attempt, questionId).map(answerFileView), ...extra });

/**
 * One file into a file-upload question's answer, as the request's body.
 * `uploadId` is the browser's own name for it: sent again after a dropped
 * connection, it is the same file, never a second copy. Its kind and size
 * are the question's to say; its bytes must be what it claims. A file still
 * on its way when the time ran out is taken, marked late (lateFileRecord).
 */
export async function addAnswerFile(req, attemptId, rawQuestionId, uploadId) {
  if (!ANSWER_UPLOAD_ID.test(String(uploadId || ''))) throw new PublicTestError(400, 'This upload has no name. Reload the page and try again.');
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  const { questionId, assigned, question } = fileQuestionOf(test, owned, rawQuestionId);
  const already = filesOf(owned, questionId).find((file) => file.uploadId === uploadId);
  if (already) return filesReply(owned, questionId, { duplicate: true, file: answerFileView(already) });
  const madeAtMs = Number(req.headers?.['x-made-at']);
  const window = await openForFile(test, registration, owned, questionId, uploadId);
  let late = window.open ? null : lateFileRecord(test, owned, window.attempt, questionId, uploadId, madeAtMs);
  if (!window.open && !late) {
    if (test.isClosed) throw new PublicTestError(409, 'This test is closed, so files can no longer be added.', 'TIME_OVER');
    if (sectionsInOrder(test) && window.attempt.status === 'in_progress') {
      const refusal = forwardRefusal(test, window.attempt, questionId);
      if (refusal) throw refusal;
      throw new PublicTestError(409, 'That section is closed - the paper has moved on.', 'SECTION_CLOSED');
    }
    throw new PublicTestError(409, isStrict(test) ? 'The time for this question is over.' : TIME_OVER_MESSAGE, isStrict(test) ? 'QUESTION_CLOSED' : 'TIME_OVER');
  }
  const { maxFiles, maxMB, accept } = question.upload;
  if (filesOf(window.attempt, questionId).length >= maxFiles) {
    throw new PublicTestError(409, `This question takes ${maxFiles} file${maxFiles === 1 ? '' : 's'}. Remove one to add another.`);
  }
  const name = cleanFileName(decodeFileName(req.headers?.['x-file-name']), 'answer');
  const stored = await receiveIntoBucket(req, answerFiles(), {
    filename: name,
    metadata: { testCode: test.code, registrationId: registration.id, attemptId: owned.id, questionId, uploadId, attached: false },
    maxBytes: maxMB * MB
  });
  const detected = fileTypeOf({ declared: String(req.headers?.['x-file-type'] || ''), name, head: stored.head, tail: stored.tail, size: stored.bytes, kinds: accept });
  if (!detected.type) {
    await removeFromBucket(answerFiles(), stored.id);
    throw new PublicTestError(415, refusalOf(detected.problem, accept));
  }
  const number = assigned.questionIndex + 1;
  const attach = (current, record, strictIndex, sectionExpect = null) => {
    const at = now();
    const file = { id: String(stored.id), uploadId, name, type: detected.type, bytes: stored.bytes, sha256: stored.sha256, uploadedAt: at, ...(record ? { late: record } : {}) };
    // Room for it, and not this upload already - in the write itself, so two at once never both get in.
    const room = { $elemMatch: { questionId, 'files.uploadId': { $ne: uploadId }, [`files.${maxFiles - 1}`]: { $exists: false } } };
    const expect = record
      ? { id: current.id, status: current.status, ...(current.status === 'in_progress' ? { isLocked: { $ne: true } } : {}), answers: room }
      : {
        id: current.id, status: 'in_progress', isLocked: { $ne: true }, ...(strictIndex !== null ? { 'strict.index': strictIndex } : {}),
        ...(sectionExpect || {}), answers: room
      };
    const set = { 'answers.$[ans].answeredAt': record ? record.madeAt : at };
    // Arriving after the paper was handed in: marked by hand like any written answer, not left at the 0 a blank was given.
    if (record && current.status === 'submitted') {
      set['answers.$[ans].isCorrect'] = null;
      set['answers.$[ans].marksOverride'] = false;
    }
    const push = {
      'answers.$[ans].files': file,
      answerLog: { $each: [{ questionId, at, selectedOptions: [], textLength: 0, file: name, cleared: false, ...(record ? { late: record } : {}) }], $slice: -ANSWER_LOG_MAX }
    };
    if (record) {
      push.events = { $each: [{ type: 'late_answer', createdAt: at, durationMs: null, detail: `Q${number}`, note: `Q${number}: a file begun ${seconds(at.getTime() - record.madeAt.getTime())} s before it arrived` }], $slice: -MAX_EVENTS };
    }
    const update = { $push: push, $set: set, ...(record ? { $inc: { 'integrity.lateAnswers': 1 } } : {}) };
    return serializePaperWrite(test.code, registration.id,
      () => updateAttemptWhere(test.code, registration.id, expect, update, { arrayFilters: [{ 'ans.questionId': questionId }] }));
  };
  let applied = await attach(window.attempt, late, window.strictIndex, window.sectionExpect);
  if (!applied) {
    // Moved on meanwhile - handed in by the clock, the question closed: judged again, as late, on the paper as it now is.
    const latest = (await attemptContext(owned.id))?.attempt;
    const same = filesOf(latest, questionId).find((file) => file.uploadId === uploadId);
    if (same) {
      await removeFromBucket(answerFiles(), stored.id);
      return filesReply(latest, questionId, { duplicate: true, file: answerFileView(same) });
    }
    late = latest ? lateFileRecord(test, owned, latest, questionId, uploadId, madeAtMs) : null;
    if (late) applied = await attach(latest, late, null);
    if (!applied) {
      await removeFromBucket(answerFiles(), stored.id);
      if (filesOf(latest, questionId).length >= maxFiles) throw new PublicTestError(409, 'This question already has all the files it takes. Remove one to add another.');
      if (latest?.isLocked) requireWritableAttempt(latest);
      throw new PublicTestError(409, 'Your file could not be added: the paper moved on while it was sending.', 'TIME_OVER');
    }
  }
  await bucketFiles('answerFiles').updateOne({ _id: stored.id }, { $set: { 'metadata.attached': true } });
  const latest = (await attemptContext(owned.id))?.attempt;
  const added = filesOf(latest, questionId).find((entry) => entry.uploadId === uploadId);
  return filesReply(latest, questionId, { duplicate: false, file: added ? answerFileView(added) : null, late: Boolean(late) });
}

/** Taking a file out of an answer, while the paper still takes answers (and, under strict timing, it is the open question). */
export async function removeAnswerFile(req, attemptId, rawQuestionId, fileId) {
  const { test, registration, attempt: owned } = await ownedAttempt(req, attemptId);
  const { questionId } = fileQuestionOf(test, owned, rawQuestionId);
  const window = await openForFile(test, registration, owned, questionId, null);
  if (!window.open) throw new PublicTestError(409, TIME_OVER_MESSAGE, 'TIME_OVER');
  const file = filesOf(window.attempt, questionId).find((entry) => entry.id === String(fileId));
  if (!file) return filesReply(window.attempt, questionId);
  const expect = {
    id: window.attempt.id, status: 'in_progress', isLocked: { $ne: true }, ...(window.strictIndex !== null ? { 'strict.index': window.strictIndex } : {}),
    ...(window.sectionExpect || {})
  };
  const applied = await serializePaperWrite(test.code, registration.id, () => updateAttemptWhere(test.code, registration.id, expect, {
    $pull: { 'answers.$[ans].files': { id: file.id } },
    $push: { answerLog: { $each: [{ questionId, at: now(), selectedOptions: [], textLength: 0, file: file.name, cleared: true }], $slice: -ANSWER_LOG_MAX } }
  }, { arrayFilters: [{ 'ans.questionId': questionId }] }));
  if (!applied) throw new PublicTestError(409, 'Your paper moved on before the file could be removed.', 'TIME_OVER');
  // The last file gone: the question is unanswered again.
  await updateAttemptWhere(test.code, registration.id, { id: window.attempt.id, answers: { $elemMatch: { questionId, files: { $size: 0 } } } },
    { $set: { 'answers.$[ans].answeredAt': null } }, { arrayFilters: [{ 'ans.questionId': questionId }] });
  await removeFromBucket(answerFiles(), new ObjectId(file.id));
  return filesReply((await attemptContext(owned.id))?.attempt, questionId);
}

function fileIn(attempt, fileId) {
  for (const answer of attempt?.answers || []) {
    const file = (answer.files || []).find((entry) => entry.id === String(fileId));
    if (file) return file;
  }
  return null;
}

/** A file in the student's own answer, to look at again. */
export async function answerFileForStudent(req, attemptId, fileId) {
  const { attempt } = await ownedAttempt(req, attemptId);
  const file = fileIn(attempt, fileId);
  if (!file) throw new PublicTestError(404, 'This file is no longer in your answer.');
  return { file, stream: answerFiles().openDownloadStream(new ObjectId(file.id)) };
}

/** A file in a student's answer, for the test's teacher to mark. */
export async function answerFileForTeacher(req, code, registrationId, fileId) {
  const { registration } = await requireOwnedRegistration(req, code, registrationId);
  const file = fileIn(registration.attempt, fileId);
  if (!file) throw new PublicTestError(404, 'This file is no longer in the answer.');
  return { file, stream: answerFiles().openDownloadStream(new ObjectId(file.id)) };
}
