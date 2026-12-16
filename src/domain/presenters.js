import { locationHistory } from './location-log.js';
import { currentMs, dateMs, iso } from '../lib/time.js';
import { config } from '../config.js';
import { describeEvent, integrityRecord, integritySummary, keptEvents, locksOnViolation, violationActionOf, warningsBeforeLockOf, warnsOnViolation } from './integrity.js';
import { activityLog } from './activity.js';
import { activeQuestions, questionKind, questionPoolCounts, questionType } from './question-bank.js';
import { answerFileView, answerFilesLine } from './answer-files.js';
import { attemptDeadlineMs, endModeOf, isAnswered, isAttemptTimeOver, isPerStudent, isTimeOver, isUntimed, startModeOf } from './attempt-rules.js';
import {
  DEFAULT_TYPE_SECONDS, allowsNext, allowsPrevious, hasQuestionTimers, isStrict, nextOpenAfter, openBefore, openQuestionEndsAt, questionSeconds, reachedOf, strictProgress
} from './strict-timing.js';
import { DEVICE_NOTES, deviceRuleOf, kindWord } from './device.js';
import { DEFAULT_TYPE_MARKS, earnedMarks, paperMarks, paperScore, questionMarks, roundMarks } from './marks.js';
import { imageView, paperHasImages, questionHasImage, shownGraceMs } from './question-image.js';
import {
  hasSections, openSection, opensAtMs, sectionFlowOf, sectionPaper, sectionRecord, sectionStateOf, sectionEndMs, sectionsInOrder, sectionsOf, sectionsView
} from './sections.js';

const lockWaitMs = () => (Number(config.lockWaitSeconds) || 0) * 1000;
/**
 * A clock sent at `sentAt` still waits for the device to say it is on screen
 * (attempt-service markShown) - until the shown grace is up, when saying so
 * could no longer move it.
 */
/** Sent, and still within the wait for "on screen" - longer where a picture has to arrive (domain/question-image.js). */
const waitsForShown = (sentAt, atMs, withImage = false) => Boolean(sentAt) && atMs < dateMs(sentAt) + shownGraceMs(withImage);

/** How long a submitted paper took, start to submit; null until it is submitted. */
export const timeTakenSeconds = (attempt) => (attempt?.startedAt && attempt?.submittedAt
  ? Math.max(0, Math.round((new Date(attempt.submittedAt) - new Date(attempt.startedAt)) / 1000))
  : null);

/** The test as anyone may see it. Never includes question text or answer keys. */
export function publicTest(doc) {
  return {
    code: doc.code,
    title: doc.title,
    instructions: doc.instructions,
    startMode: startModeOf(doc),
    opensAt: iso(doc.opensAt),
    endMode: endModeOf(doc),
    durationMinutes: doc.durationMinutes ?? null,
    untimed: isUntimed(doc),
    endsAt: isUntimed(doc) ? null : iso(doc.endsAt ?? doc.closesAt),
    questionCount: doc.questionCount,
    questionMix: doc.questionMix || null,
    questionPool: questionPoolCounts(activeQuestions(doc)),
    estimatedSeconds: doc.estimatedSeconds ?? doc.overallSeconds,
    fullscreenExitLimit: doc.fullscreenExitLimit,
    fullscreenAbsenceLimitSeconds: doc.fullscreenAbsenceLimitSeconds,
    warningsBeforeLock: warningsBeforeLockOf(doc),
    violationAction: violationActionOf(doc),
    // Whether going past the limits locks here: the test's choice, and the server's switch.
    locksOnViolation: locksOnViolation(doc, config.lockOnExit),
    warnsOnViolation: warnsOnViolation(doc),
    shuffleQuestions: Boolean(doc.shuffleQuestions),
    allowGuests: Boolean(doc.allowGuests),
    // Letting students in without the teacher (domain/admission.js).
    autoApproveStudents: Boolean(doc.autoApproveStudents),
    autoApproveGuests: Boolean(doc.autoApproveGuests),
    requirePrivateWindow: Boolean(doc.requirePrivateWindow),
    // 'any', 'phone' (and tablets) or 'laptop' (and desktops): see domain/device.js.
    devices: deviceRuleOf(doc),
    questionLayout: doc.questionLayout === 'all' ? 'all' : 'one',
    strictTiming: isStrict(doc),
    // One way only, and whether any question has a timer - with none, it is just "no going back",
    // and going back can be turned on; with one, it goes forward only.
    strictTimed: hasQuestionTimers(doc),
    strictNext: allowsNext(doc),
    // One at a time with going back (no question timers; older timed tests keep the time each did not use).
    strictPrevious: allowsPrevious(doc),
    questionDraw: doc.questionDraw === 'spread' ? 'spread' : 'random',
    typeSeconds: doc.typeSeconds || DEFAULT_TYPE_SECONDS,
    // What each question type is worth unless a question says otherwise (domain/marks.js).
    typeMarks: { ...DEFAULT_TYPE_MARKS, ...(doc.typeMarks || {}) },
    locationRequired: Boolean(doc.locationRequired),
    locationRadiusMeters: doc.locationRadiusMeters || null,
    // Sections (domain/sections.js): [] for none. Names, counts and times only - never which questions.
    sections: sectionsView(doc),
    sectionsInOrder: sectionsInOrder(doc),
    // Inside each section, sat one at a time: 'free' or 'forward' (a section's own `flow` wins).
    sectionFlow: doc.sectionFlow === 'forward' ? 'forward' : 'free',
    resultReleaseMode: doc.resultReleaseMode,
    resultsReleasedAt: iso(doc.resultsReleasedAt),
    // Marks shown before marking is finished, unmarked answers as not marked yet.
    releaseUnmarked: Boolean(doc.releaseUnmarked),
    // Marks final: nothing changes them until unfrozen (domain/freeze.js).
    resultsFrozenAt: iso(doc.resultsFrozenAt),
    isStarted: Boolean(doc.isStarted),
    startedAt: iso(doc.startedAt),
    isClosed: Boolean(doc.isClosed),
    closedAt: iso(doc.closedAt),
    closedAutomatically: Boolean(doc.closedAutomatically),
    // Server outages during this run, newest last (see services/outage.js).
    outages: (doc.outages || []).slice(-3).map((outage) => ({ from: iso(outage.from), ms: outage.ms, extended: Boolean(outage.extended) }))
  };
}

const answerFor = (attempt, questionId) => (attempt.answers || []).find((answer) => answer.questionId === questionId);

/**
 * One question as it appears on the student's paper, carrying its own answer and
 * its own lock state so the client never has to re-derive the end-time policy.
 */
/** One question as the paper shows it - also what travels ahead, sealed (domain/paper-seal.js). */
export function paperQuestion(test, attempt, assigned, atMs) {
  const question = (test.questions || []).find((entry) => entry.id === assigned.questionId);
  if (!question) return null;
  const answer = answerFor(attempt, question.id) || {};
  const order = (assigned.optionOrder || []).map(String);
  return {
    index: assigned.questionIndex,
    number: assigned.questionIndex + 1,
    id: question.id,
    type: questionKind(question),
    // Answered with files: what it takes, and the files already sent (domain/answer-files.js).
    upload: question.upload ?? null,
    files: question.upload ? (answer.files || []).map(answerFileView) : undefined,
    prompt: question.prompt,
    // Its picture, if it has one: where to fetch it and its size, so the page keeps room for it.
    image: imageView(question.image),
    options: order
      .map((id) => ({ id, text: question.options[Number(id)] }))
      .filter((option) => option.text !== undefined),
    selectedOptions: (answer.selectedOptions || []).map(String),
    answerText: answer.answerText || '',
    answered: isAnswered(answer),
    // Once time is up nothing on the paper changes: it is being submitted.
    locked: isAttemptTimeOver(test, attempt, atMs),
    timeSeconds: isStrict(test) ? questionSeconds(test, question) || null : null,
    // What it is worth, shown on the paper.
    marks: questionMarks(test, question),
    // The section it is in (domain/sections.js), or null.
    sectionId: hasSections(test) ? question.sectionId ?? null : null
  };
}

/**
 * Sections: the paper's sections for the student's page - each one's name,
 * its questions and "answer any N". One at a time, also where the student is:
 * the open section and when it ends, or the one waiting for its clock start
 * and when that is. Questions in other sections are never sent.
 */
/**
 * A forward-only section (domain/sections.js), on the student's page: where
 * they are in it and, for each of its questions, its number on the paper and
 * whether it was answered - the ones left behind only; the open one is on the
 * page, the ones ahead are blank. Counts only: no question ahead is sent.
 */
function forwardTrack(attempt, open) {
  const numbers = new Map((attempt.questions || []).map((assigned) => [assigned.questionId, assigned.questionIndex + 1]));
  const track = open.questionIds.map((questionId, position) => ({
    number: numbers.get(questionId) ?? null,
    answered: position < open.at && isAnswered(answerFor(attempt, questionId) || {})
  }));
  return {
    at: open.at,
    count: open.questionIds.length,
    track,
    // Answered in this section before the open question: for its "answer any N".
    answeredBefore: track.filter((entry) => entry.answered).length,
    lastQuestion: open.at >= open.questionIds.length - 1
  };
}

function sectionsSummary(test, attempt, atMs) {
  const groups = sectionPaper(test, attempt);
  const inOrder = sectionsInOrder(test);
  const state = sectionStateOf(attempt);
  const deadline = attemptDeadlineMs(test, attempt, atMs);
  const list = groups.map(({ section, questionIds }, position) => ({
    id: section.id,
    name: section.name,
    count: questionIds.length,
    answerLimit: section.answerLimit ?? null,
    timeMode: inOrder ? section.timeMode || 'none' : 'none',
    minutes: inOrder ? section.minutes ?? null : null,
    // Inside it: 'forward' (one question at a time, final once left) or 'free'.
    flow: sectionFlowOf(test, section),
    // One at a time: 'done', 'open', 'waiting' (for its clock start) or 'ahead'.
    status: !inOrder ? 'open' : position < state.index ? 'done' : position === state.index ? (state.enteredAt ? 'open' : 'waiting') : 'ahead'
  }));
  if (!inOrder) return { sections: list, section: null };
  const current = sectionsOf(test)[state.index] || null;
  const endMs = current && state.enteredAt ? Math.min(sectionEndMs(test, attempt, atMs, state), deadline) : Infinity;
  const open = current && state.enteredAt ? openSection(test, attempt, atMs) : null;
  return {
    sections: list,
    section: current ? {
      index: state.index,
      total: groups.length,
      id: current.id,
      name: current.name,
      waiting: !state.enteredAt,
      // Waiting for its clock start: when it opens for everyone.
      opensAt: !state.enteredAt && Number.isFinite(opensAtMs(current)) ? new Date(opensAtMs(current)).toISOString() : null,
      // Its own end, or the paper's if that comes first; null with neither.
      endsAt: Number.isFinite(endMs) ? new Date(endMs).toISOString() : null,
      // Whether that end closes only the section (the paper carries on) or the whole paper.
      endsSection: Number.isFinite(endMs) && endMs < deadline,
      last: state.index >= groups.length - 1,
      next: groups[state.index + 1] ? { id: groups[state.index + 1].section.id, name: groups[state.index + 1].section.name } : null,
      // Forward only inside it: one question at a time, final once left.
      forward: Boolean(open?.forward),
      ...(open?.forward ? forwardTrack(attempt, open) : {})
    } : null
  };
}

/**
 * Strict timing sends only the open question - never the ones ahead, which
 * would let a student read the paper in advance, nor the ones behind, which
 * are closed (or, where the test lets students go back, opened again one at
 * a time). The rest of the paper is described by counts alone.
 */
function strictView(test, attempt, atMs) {
  const state = attempt.strict || { index: 0, shownAt: null, log: [] };
  const progress = strictProgress(test, attempt);
  const { paper } = progress;
  const index = state.index ?? 0;
  const reached = reachedOf(state, paper.length);
  const open = paper[index];
  const assigned = open && (attempt.questions || []).find((entry) => entry.questionId === open.questionId);
  const endsAt = openQuestionEndsAt(test, attempt, atMs);
  // What the rest of the paper can still take: this question's time left plus
  // the time of every other question that can still open - those not reached
  // and, with going back, those left with time. Questions without a timer add
  // nothing, so then it is "at least".
  const others = paper.map((entry, position) => ({ entry, position }))
    .filter(({ position }) => position !== index && !progress.isFinal(position));
  const laterSeconds = others.reduce((total, { entry, position }) => total + (entry.seconds ? Math.round(progress.leftMs(position) / 1000) : 0), 0);
  const untimedLeft = others.filter(({ entry }) => !entry.seconds).length + (open && !open.seconds ? 1 : 0);
  const answers = new Map((attempt.answers || []).map((answer) => [answer.questionId, answer]));
  const newest = index >= reached - 1;
  return {
    strict: {
      index,
      total: paper.length,
      reached,
      questionEndsAt: iso(endsAt),
      // Stopped while the student is away (or locked): the times above are then
      // as if they came back now, and the page holds them still.
      questionPaused: Boolean(state.pausedSince),
      // Sent, and its clock waits for this device to say it is on screen.
      shownPending: Boolean(open) && Boolean(state.shownAt) && waitsForShown(state.sentAt, atMs, questionHasImage(test, open.questionId)),
      paperEndsAt: endsAt ? iso(new Date(endsAt.getTime() + laterSeconds * 1000)) : null,
      laterSeconds,
      untimedLeft,
      // The open question's whole time, and what it had left when this visit began.
      questionSeconds: open?.seconds || null,
      questionLeftSeconds: open?.seconds ? Math.round(progress.leftMs(index) / 1000) : null,
      // Next is offered when the admin allows it, always on a question with no
      // timer - otherwise the student could never leave it - and on one gone
      // back to, where it leads on through questions already seen.
      canMoveOn: allowsNext(test) || !open?.seconds || !newest,
      // Going back: where Previous leads (null: nowhere). Where Next leads; null
      // when nothing can open after this one, so Next hands the paper in.
      previous: progress.previous,
      backTo: open ? openBefore(progress, index) : null,
      forwardTo: open ? nextOpenAfter(progress, index, reached) : null,
      // The numbers along the top, one for each question opened so far:
      // answered or not, and whether it is closed for good.
      track: paper.slice(0, reached).map((entry, position) => ({
        answered: isAnswered(answers.get(entry.questionId)),
        final: position !== index && progress.isFinal(position),
        timedOut: progress.timedOut.has(entry.questionId)
      })),
      // As pages from before `track` read it: a page open across an update
      // keeps its old code until the paper is handed in (useAppUpdate.js).
      closed: (state.log || []).map((entry) => ({ how: entry.how }))
    },
    questions: assigned ? [paperQuestion(test, attempt, assigned, atMs)].filter(Boolean) : []
  };
}

/**
 * The attempt as the student sees it. A submitted or locked attempt returns the
 * summary only - question text is withheld once the paper is out of their hands.
 */
export function attemptView(test, attempt, atMs = currentMs(), { venue = null } = {}) {
  const answers = attempt.answers || [];
  const summary = {
    id: attempt.id,
    code: test.code,
    title: test.title,
    status: attempt.status,
    startedAt: iso(attempt.startedAt),
    submittedAt: iso(attempt.submittedAt),
    submittedBy: attempt.submittedBy || null,
    untimed: isUntimed(test),
    // Each student's own time: so many minutes from their own Begin, not one end for everybody.
    ownTime: isPerStudent(test),
    durationMinutes: isPerStudent(test) ? Number(test.durationMinutes) || null : null,
    // This student's own end: the test's (or their own time's), plus any time given back.
    deadlineAt: isUntimed(test) || !Number.isFinite(attemptDeadlineMs(test, attempt, atMs)) ? null : new Date(attemptDeadlineMs(test, attempt, atMs)).toISOString(),
    serverTime: new Date(atMs).toISOString(),
    timeOver: isAttemptTimeOver(test, attempt, atMs),
    // Each student's own time: the paper's clock waits for this device to say it is on screen.
    clockPending: attempt.status === 'in_progress' && waitsForShown(attempt.clockSentAt, atMs, paperHasImages(test, attempt)),
    // Paused by the teacher: no paper on screen, no answers taken, and the clock stopped.
    paused: Boolean(attempt.pausedAt),
    totalQuestions: attempt.questions?.length || test.questionCount,
    totalMarks: paperMarks(test, attempt),
    questionLayout: test.questionLayout === 'all' ? 'all' : 'one',
    answeredQuestionCount: answers.filter(isAnswered).length,
    isLocked: Boolean(attempt.isLocked),
    lockReason: attempt.lockReason || null,
    // Null when the lock waits for the administrator rather than a clock.
    unlocksAt: attempt.isLocked && attempt.lockedAt && lockWaitMs() > 0
      ? new Date(dateMs(attempt.lockedAt) + lockWaitMs()).toISOString()
      : null,
    // The lifetime record, for the student's own result page.
    timesLeft: integrityRecord(attempt).leaveCount,
    timesLocked: integrityRecord(attempt).lockCount,
    timeAwayMs: integrityRecord(attempt).awayMs,
    fullscreenExitCount: attempt.fullscreenExitCount || 0,
    fullscreenTotalAbsenceMs: attempt.fullscreenTotalAbsenceMs || 0,
    locationRequired: Boolean(test.locationRequired),
    locationRadiusMeters: test.locationRequired ? Number(test.locationRadiusMeters) || null : null,
    locationChecks: attempt.locationChecks || { inRange: 0, outOfRange: 0, inconclusive: 0, last: null },
    // Set while the venue check says the student is away from the venue, or
    // the paper has stopped saying where it is. Answers are refused until it clears.
    venueClosed: venue ? { reason: venue.reason, distanceMeters: venue.distanceMeters, since: iso(venue.since) } : null,
    // What the student is allowed before their attempt locks.
    fullscreenExitLimit: Number(test.fullscreenExitLimit) || 0,
    fullscreenAbsenceLimitSeconds: Number(test.fullscreenAbsenceLimitSeconds) || 0,
    // False when the test only warns: the paper then says so instead of threatening a lock.
    locksOnViolation: locksOnViolation(test, config.lockOnExit),
    // Whether each exit shows the student a numbered warning.
    warnsOnViolation: warnsOnViolation(test),
    violationAction: violationActionOf(test),
    // Read on every poll, so turning it on during the test reaches open papers.
    requirePrivateWindow: Boolean(test.requirePrivateWindow),
    // Phones only or laptops only, read on every poll too: a change reaches the
    // paper, which asks again whether this device may sit it.
    devices: deviceRuleOf(test),
    // With Lock on: warnings given so far, and how many come before the lock.
    violationCount: attempt.violationCount || 0,
    warningsBeforeLock: warningsBeforeLockOf(test),
    isAway: Boolean(attempt.awaySince),
    // Per-question timing: its clock is paused while the paper is locked or left.
    strictTiming: isStrict(test),
    // Sections (domain/sections.js): whether they are sat one at a time.
    sectionsInOrder: sectionsInOrder(test)
  };
  const sectioned = hasSections(test) ? sectionsSummary(test, attempt, atMs) : null;
  if (sectioned) Object.assign(summary, sectioned);
  if (attempt.status === 'submitted' || attempt.isLocked || attempt.pausedAt) return summary;
  if (isStrict(test)) return { ...summary, ...strictView(test, attempt, atMs) };
  const ordered = [...(attempt.questions || [])].sort((left, right) => left.questionIndex - right.questionIndex);
  if (sectioned?.section) {
    // One section at a time: its questions only, numbered as on the whole paper
    // but placed (`index`) within the section, which is what the page moves through.
    // Forward only inside it: the open question alone.
    const opened = sectioned.section.waiting ? null : openSection(test, attempt, atMs);
    const open = new Set(!opened ? [] : opened.forward ? [opened.current] : opened.questionIds);
    return {
      ...summary,
      questions: ordered.filter((assigned) => open.has(assigned.questionId))
        .map((assigned) => paperQuestion(test, attempt, assigned, atMs))
        .filter(Boolean)
        .map((question, position) => ({ ...question, index: position }))
    };
  }
  return {
    ...summary,
    questions: ordered.map((assigned) => paperQuestion(test, attempt, assigned, atMs)).filter(Boolean)
  };
}

const optionText = (question, optionIds) => {
  const text = (optionIds || []).map((id) => question.options?.[Number(id)]).filter((value) => value !== undefined);
  return text.length ? text.join(' • ') : 'No answer';
};

function strictTimes(test, attempt, questionId) {
  if (!isStrict(test)) return {};
  // Every visit to it: one, or several where the test let students go back.
  const visits = (attempt.strict?.log || []).filter((item) => item.questionId === questionId);
  const question = (test.questions || []).find((item) => item.id === questionId);
  const spentMs = visits.reduce((total, visit) => total + Math.max(0, dateMs(visit.closedAt) - dateMs(visit.shownAt)), 0);
  return {
    timeAllowedSeconds: questionSeconds(test, question) || null,
    timeSpentSeconds: visits.length ? Math.round(spentMs / 1000) : null,
    timedOut: visits.length ? visits.some((visit) => visit.how === 'time') : null
  };
}

/** Per-question detail for the admin analysis view and the Excel export. */
export function responseDetails(test, registration) {
  const attempt = registration.attempt;
  if (!attempt) return [];
  const questions = new Map((test.questions || []).map((question) => [question.id, question]));
  const answers = new Map((attempt.answers || []).map((answer) => [answer.questionId, answer]));
  const sectionNames = new Map(sectionsOf(test).map((section) => [section.id, section.name]));
  return [...(attempt.questions || [])]
    .sort((left, right) => left.questionIndex - right.questionIndex)
    .map((assigned) => {
      const question = questions.get(assigned.questionId);
      if (!question) return null;
      const answer = answers.get(assigned.questionId) || {};
      const manualGrading = Boolean(question.manualGrading);
      const maxMarks = questionMarks(test, question);
      const marks = earnedMarks(answer);
      return {
        questionId: question.id,
        questionNumber: assigned.questionIndex + 1,
        // Its section's name (domain/sections.js), or null.
        section: sectionNames.get(question.sectionId) ?? null,
        type: questionType(question),
        prompt: question.prompt,
        image: imageView(question.image),
        // A file-upload answer is its files, by name; the files themselves are on the marking view.
        selectedAnswer: question.upload ? (answerFilesLine(answer) || 'No files')
          : manualGrading ? (answer.answerText || 'No answer') : optionText(question, answer.selectedOptions),
        files: question.upload ? (answer.files || []).map(answerFileView) : undefined,
        correctAnswer: manualGrading ? '' : optionText(question, question.correctOptions),
        answeredAt: iso(answer.answeredAt),
        answered: isAnswered(answer),
        // Marks earned (null while unmarked) out of what the question is worth.
        marks,
        maxMarks,
        // Right means full marks; a short answer can also earn part of them.
        isCorrect: marks === null ? null : marks >= maxMarks,
        partial: marks !== null && marks > 0 && marks < maxMarks,
        // A choice answer's mark the teacher changed by hand (domain/marks.js automaticMarks).
        overridden: Boolean(answer.marksOverride),
        manualGrading,
        // Made in time on the device but held there by a lost connection
        // (domain/late-answers.js): when it says it was made, and when it came.
        late: answer.late ? { madeAt: iso(answer.late.madeAt), arrivedAt: iso(answer.late.arrivedAt) } : null,
        // Strict timing: how long the question was open, and whether its time ran out.
        ...strictTimes(test, attempt, question.id)
      };
    })
    .filter(Boolean);
}

/**
 * Where a student was, oldest first - each try at Begin and each reading on
 * the paper, flagged where it looks faked (domain/location-log.js). For their
 * teacher only.
 */
export const locationTrailOf = (registration) => locationHistory(registration);

/**
 * One student's own paper for their response download: every question with
 * their answer, the key and the mark, with unmarked short answers left null.
 */
export function studentResponseData(test, registration) {
  const answers = responseDetails(test, registration);
  const attempt = registration.attempt;
  return {
    test: {
      code: test.code,
      title: test.title,
      startsAt: iso(test.startedAt || test.opensAt),
      endsAt: isUntimed(test) ? null : iso(test.endsAt || test.closesAt),
      closedAt: iso(test.closedAt)
    },
    student: { name: registration.fullName, email: registration.collegeEmail, sapId: registration.sapId },
    registration: {
      status: registration.status,
      requestedAt: iso(registration.requestedAt),
      decidedAt: iso(registration.decidedAt)
    },
    attempt: {
      status: attempt?.status || null,
      startedAt: iso(attempt?.startedAt),
      submittedAt: iso(attempt?.submittedAt),
      submittedBy: attempt?.submittedBy || null,
      locked: Boolean(attempt?.isLocked),
      lockReason: attempt?.lockReason || null
    },
    // These are the same records that faculty sees in the paper analysis.
    // Keeping them with the response data means a user-manager download is a
    // complete audit trail, rather than a score sheet with the evidence lost.
    integrity: attempt ? {
      ...integritySummary(attempt),
      events: keptEvents(attempt.events).map((event) => ({
        ...describeEvent(event),
        // `describeEvent` intentionally hides most raw detail in the UI; the
        // exported audit needs the original recorded value as well.
        detail: event.detail || null,
        createdAt: iso(event.createdAt)
      }))
    } : null,
    activity: activityLog(test, registration),
    location: attempt?.locationChecks || null,
    // Written only into the audit download (spreadsheet.js), never a student's own.
    locationTrail: locationTrailOf(registration),
    // The device the paper was begun on and the one last seen (domain/device.js).
    device: registration.device ? {
      last: `${kindWord(registration.device.kind)} (${registration.device.label || 'unknown browser'})`,
      began: attempt?.device ? `${kindWord(attempt.device.kind)} (${attempt.device.label || 'unknown browser'})` : null,
      notes: (registration.device.notes || []).map((note) => DEVICE_NOTES[note]).filter(Boolean),
      exception: Boolean(registration.deviceOverride)
    } : null,
    answers,
    // Each section's marks, and when it was entered and left (domain/sections.js).
    sections: paperSections(test, attempt),
    summary: {
      total: answers.length,
      score: roundMarks(answers.reduce((total, answer) => total + (answer.marks || 0), 0)),
      totalMarks: roundMarks(answers.reduce((total, answer) => total + answer.maxMarks, 0)),
      correct: answers.filter((answer) => answer.isCorrect === true).length,
      partial: answers.filter((answer) => answer.partial).length,
      incorrect: answers.filter((answer) => answer.answered && answer.isCorrect === false && !answer.partial).length,
      unanswered: answers.filter((answer) => !answer.answered).length,
      ungraded: answers.filter((answer) => answer.manualGrading && answer.answered && answer.isCorrect === null).length
    }
  };
}

/** One paper's sections with their marks and times, for the teacher's views and the exports; [] without sections. */
export function paperSections(test, attempt) {
  const bank = new Map((test.questions || []).map((question) => [question.id, question]));
  return sectionRecord(test, attempt, (questionId, answer) => ({
    earned: earnedMarks(answer || {}),
    max: questionMarks(test, bank.get(questionId)),
    answered: isAnswered(answer)
  })).map((section) => ({ ...section, score: roundMarks(section.score), totalMarks: roundMarks(section.totalMarks) }));
}

/** A paper's marks: earned, out of its full marks (domain/marks.js); its questions and how many were answered; and how many answers wait for a mark. */
export function scoreSummary(registration, test) {
  const answers = registration.attempt?.answers || [];
  return {
    total: paperMarks(test, registration.attempt),
    questions: registration.attempt?.questions?.length || answers.length,
    answered: answers.filter(isAnswered).length,
    score: paperScore(registration.attempt),
    manualTotal: answers.filter((answer) => answer.isCorrect === null).length
  };
}
