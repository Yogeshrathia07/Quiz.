import { PublicTestError } from '../lib/errors.js';
import { asInteger } from '../lib/crypto.js';
import { dateMs } from '../lib/time.js';
import { QUESTION_TYPES, estimateSeconds, questionMixFrom, questionType } from './question-bank.js';
import { isAnswered } from './attempt-rules.js';

/**
 * Sections
 * --------
 * A test may split its questions into sections (`test.sections`, in order).
 * Each question names its section (`question.sectionId`). Each section has:
 *   name         what students see above its questions
 *   mix          how many questions of each type every student gets from
 *                that section's own questions (the test's `questionMix` is
 *                their sum, so everything that reads it still works)
 *   answerLimit  "answer any N": a student may answer at most this many of
 *                the section's questions on their paper; null for no limit
 *   timeMode     'none', 'minutes' (from when the student enters it) or
 *                'clock' (opens at `startsAt`, if given, and ends at `endsAt`)
 *
 * With `sectionsInOrder` off, sections only group the paper: students move
 * freely across all of it, as on a test without sections, and section times
 * do not apply. On, the paper is sat one section at a time: only the open
 * section's questions are sent, moving on is asked first and final, and a
 * section closes by itself when its time is up. `attempt.sections` holds where
 * the student is:
 *   index      which section is open (== sections.length once all are done)
 *   enteredAt  when it opened for this student; null while it waits for its
 *              clock start (the student finished the one before early)
 *   extraAt    the paper's given-back time (`extraMs`) when it opened, so
 *              time given back while in it - a pause, an extension, an
 *              outage - moves its end too
 *   log        one entry per closed section: entered, closed, and how
 *              ('student' moved on, 'time' ran out, 'missed' its clock window
 *              was over before the student reached it)
 *   at         sat one at a time and "forward only" inside (sectionFlowOf):
 *              which of the open section's questions is open; the ones before
 *              it are final. 0 when a section opens.
 *   moves      each "Next question" in a forward-only section: which question
 *              was left, and when (the newest MAX_MOVES kept)
 * Time a student does not use in a section is not carried to the next.
 *
 * Inside a section, sat one at a time, students move freely between its
 * questions ('free'), or forward only ('forward'): one question at a time,
 * only the open one sent, and once left it is final. The quiz says which for
 * every section (`sectionFlow`), and a section may say otherwise (`flow`).
 * Sections and the per-question timers of strict timing do not combine: a
 * test with sections is never strict (test-builder.js).
 */

export const MAX_SECTIONS = 20;
export const MAX_SECTION_ID = 1000;
export const SECTION_TIME_MODES = ['none', 'minutes', 'clock'];
export const MAX_SECTION_MINUTES = 24 * 60;
const MAX_CLOCK_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** An answer sent in the last instant before a section's end still counts. */
export const SECTION_GRACE_MS = 3_000;
/** How early a "time is up" from the student's screen may arrive and still count. */
export const EARLY_SECTION_END_MS = 1_500;

export const SECTION_FLOWS = ['free', 'forward'];
/** "Next question" moves kept on a paper. */
export const MAX_MOVES = 200;

export const sectionsOf = (test) => (Array.isArray(test?.sections) ? test.sections : []);
export const hasSections = (test) => sectionsOf(test).length > 0;
/** Sat one section at a time, asked before moving on, never back. */
export const sectionsInOrder = (test) => hasSections(test) && test.sectionsInOrder === true;
export const isTimedSection = (section) => section?.timeMode === 'minutes' || section?.timeMode === 'clock';

/**
 * How students move between this section's questions: 'forward' (one at a
 * time, final once left) or 'free'. Its own choice, else the quiz's; always
 * 'free' when the sections are not sat one at a time.
 */
export const sectionFlowOf = (test, section) => {
  if (!sectionsInOrder(test)) return 'free';
  if (SECTION_FLOWS.includes(section?.flow)) return section.flow;
  return test?.sectionFlow === 'forward' ? 'forward' : 'free';
};
export const isForwardSection = (test, section) => sectionFlowOf(test, section) === 'forward';

const given = (value) => value !== undefined && value !== null && value !== '';

function sectionTime(raw, name, inOrder) {
  if (!inOrder) return { timeMode: 'none', minutes: null, startsAt: null, endsAt: null };
  const timeMode = SECTION_TIME_MODES.includes(raw?.timeMode) ? raw.timeMode : 'none';
  if (timeMode === 'minutes') {
    const minutes = asInteger(raw.minutes, 1, MAX_SECTION_MINUTES);
    if (minutes === null) throw new PublicTestError(400, `${name}: choose a time between 1 minute and 24 hours.`);
    return { timeMode, minutes, startsAt: null, endsAt: null };
  }
  if (timeMode === 'clock') {
    const endsMs = given(raw.endsAt) ? dateMs(raw.endsAt instanceof Date ? raw.endsAt : String(raw.endsAt)) : NaN;
    if (!Number.isFinite(endsMs)) throw new PublicTestError(400, `${name}: choose when it ends.`);
    const startsMs = given(raw.startsAt) ? dateMs(raw.startsAt instanceof Date ? raw.startsAt : String(raw.startsAt)) : null;
    if (startsMs !== null && !Number.isFinite(startsMs)) throw new PublicTestError(400, `${name}: choose a valid start time.`);
    if (startsMs !== null && endsMs <= startsMs) throw new PublicTestError(400, `${name}: its end must be after its start.`);
    if (startsMs !== null && endsMs - startsMs > MAX_CLOCK_WINDOW_MS) throw new PublicTestError(400, `${name} cannot run for longer than 30 days.`);
    return { timeMode, minutes: null, startsAt: startsMs === null ? null : new Date(startsMs), endsAt: new Date(endsMs) };
  }
  return { timeMode: 'none', minutes: null, startsAt: null, endsAt: null };
}

/** What a section is expected to take: its own time, else what its questions usually take. */
export function sectionSeconds(section) {
  if (section.timeMode === 'minutes') return section.minutes * 60;
  if (section.timeMode === 'clock' && section.startsAt) return Math.round((dateMs(section.endsAt) - dateMs(section.startsAt)) / 1000);
  return estimateSeconds(section.mix);
}

/**
 * Validates the sections of a test payload against its questions (already
 * built, each with its `sectionId`). No sections: none, and the test works
 * as it always did. Returns the sections to store, whether they run in
 * order, the test's whole mix (their sum) and what the paper should take.
 */
export function buildSections(raw, questions) {
  if (!Array.isArray(raw.sections) || raw.sections.length === 0) return null;
  if (raw.sections.length > MAX_SECTIONS) throw new PublicTestError(400, `A test can have at most ${MAX_SECTIONS} sections.`);
  const inOrder = raw.sectionsInOrder === true;
  // A question with no section is the likelier slip: said before anything about the sections themselves.
  const named = new Set(raw.sections.map((rawSection) => asInteger(rawSection?.id, 1, MAX_SECTION_ID)));
  const homeless = questions.findIndex((question) => !named.has(question.sectionId));
  if (homeless !== -1) throw new PublicTestError(400, `Question ${homeless + 1} is not in a section. Choose its section.`);
  const seen = new Set();
  const sections = raw.sections.map((rawSection, position) => {
    const id = asInteger(rawSection?.id, 1, MAX_SECTION_ID);
    if (id === null || seen.has(id)) throw new PublicTestError(400, `Section ${position + 1} has an invalid id.`);
    seen.add(id);
    const name = String(rawSection?.name ?? '').replace(/\s+/g, ' ').trim();
    if (name.length < 1 || name.length > 80) throw new PublicTestError(400, `Section ${position + 1} needs a name of up to 80 characters.`);
    const own = questions.filter((question) => question.sectionId === id);
    if (!own.length) throw new PublicTestError(400, `${name} has no questions. Add a question to it, or remove it.`);
    let mix;
    try {
      mix = questionMixFrom(rawSection.mix ?? defaultMix(own), own);
    } catch (error) {
      throw new PublicTestError(400, `${name}: ${error.message}`);
    }
    const drawn = QUESTION_TYPES.reduce((total, type) => total + mix[type], 0);
    let answerLimit = null;
    if (given(rawSection.answerLimit)) {
      answerLimit = asInteger(rawSection.answerLimit, 1, drawn);
      if (answerLimit === null) throw new PublicTestError(400, `${name}: "answer any" must be between 1 and ${drawn}, the questions each student gets from it.`);
      // Any N of N is no limit at all.
      if (answerLimit === drawn) answerLimit = null;
    }
    // Inside the section: its own rule, or null to follow the quiz's (sectionFlow).
    const flow = SECTION_FLOWS.includes(rawSection.flow) ? rawSection.flow : null;
    return { id, name, mix, answerLimit, flow, ...sectionTime(rawSection, name, inOrder) };
  });
  // Clock windows follow one another: one cannot open before an earlier one has ended.
  let lastEnd = -Infinity;
  let lastName = '';
  for (const section of sections) {
    if (section.timeMode !== 'clock') continue;
    const startsMs = section.startsAt ? dateMs(section.startsAt) : null;
    const endsMs = dateMs(section.endsAt);
    if ((startsMs !== null && startsMs < lastEnd) || endsMs <= lastEnd) {
      throw new PublicTestError(400, `${section.name} must start after ${lastName} ends.`);
    }
    lastEnd = endsMs;
    lastName = section.name;
  }
  const questionMix = QUESTION_TYPES.reduce((total, type) => ({ ...total, [type]: sections.reduce((sum, section) => sum + section.mix[type], 0) }), {});
  const estimatedSeconds = sections.reduce((total, section) => total + sectionSeconds(section), 0);
  const sectionFlow = SECTION_FLOWS.includes(raw.sectionFlow) ? raw.sectionFlow : 'free';
  return { sections, sectionsInOrder: inOrder, sectionFlow, questionMix, estimatedSeconds };
}

/** Every question of a section, when no mix is given. */
const defaultMix = (questions) => QUESTION_TYPES.reduce((mix, type) => ({
  ...mix, [type]: questions.filter((question) => questionType(question) === type).length
}), {});

/** The last clock end of a test's sections, or null. */
export function lastClockEndMs(test) {
  const ends = sectionsOf(test).filter((section) => section.timeMode === 'clock').map((section) => dateMs(section.endsAt));
  return ends.length ? Math.max(...ends) : null;
}

/* ------------------------------------------------------------ the paper */

/** The id of the section a question of the bank is in (null on a test without sections). */
export const sectionIdOf = (test, questionId) => {
  const question = (test.questions || []).find((entry) => entry.id === questionId);
  return question?.sectionId ?? null;
};

/**
 * The student's paper by section, in the sections' order: each section with
 * the question ids it holds, in the paper's order. A question whose section
 * is gone (never expected) stays reachable in the first one.
 */
export function sectionPaper(test, attempt) {
  const list = sectionsOf(test);
  const bank = new Map((test.questions || []).map((question) => [question.id, question]));
  const groups = list.map((section) => ({ section, questionIds: [] }));
  const at = new Map(list.map((section, position) => [section.id, position]));
  for (const assigned of [...(attempt?.questions || [])].sort((left, right) => left.questionIndex - right.questionIndex)) {
    const position = at.get(bank.get(assigned.questionId)?.sectionId) ?? 0;
    groups[position]?.questionIds.push(assigned.questionId);
  }
  return groups;
}

/** "Answer any N" of the section this question is in; null for none. */
export const answerLimitFor = (test, questionId) => {
  const sectionId = sectionIdOf(test, questionId);
  return sectionsOf(test).find((section) => section.id === sectionId)?.answerLimit ?? null;
};

/**
 * The first section's state on a fresh paper begun at `startedAt`: open from
 * then, unless it waits for its clock start.
 */
export const firstSectionState = (test, startedAt) => emptySectionState(opensAtMs(sectionsOf(test)[0]) > dateMs(startedAt) ? null : startedAt);

/**
 * "Answer any N": what stops this answer, or null. Only an answer with
 * something in it, to a question not answered yet, can go over the limit;
 * changing or clearing an answer never does.
 */
export function answerLimitProblem(test, attempt, questionId, hasContent) {
  if (!hasContent || !hasSections(test)) return null;
  const group = sectionPaper(test, attempt).find((entry) => entry.questionIds.includes(questionId));
  const limit = group?.section.answerLimit;
  if (!limit) return null;
  const answers = new Map((attempt.answers || []).map((answer) => [answer.questionId, answer]));
  if (isAnswered(answers.get(questionId))) return null;
  const answered = group.questionIds.filter((id) => id !== questionId && isAnswered(answers.get(id))).length;
  if (answered < limit) return null;
  return `${group.section.name}: answer any ${limit} of its questions. You have answered ${answered}. Clear one of those answers to answer this one instead.`;
}

/* --------------------------------------------- one section at a time */

export const emptySectionState = (enteredAt) => ({ index: 0, enteredAt, extraAt: 0, log: [], at: 0, moves: [] });

/** The state as stored, or as a paper begun before it was written would have it. */
export const sectionStateOf = (attempt) => attempt?.sections || emptySectionState(attempt?.startedAt ?? null);

/** When a section opens by the clock; -Infinity when it opens as soon as it is reached. */
export const opensAtMs = (section) => (section?.timeMode === 'clock' && section.startsAt ? dateMs(section.startsAt) : -Infinity);

/** Time given back to the paper since the section opened, and a pause still going on. */
function givenBackMs(attempt, state, atMs) {
  const extra = Math.max(0, (Number(attempt?.extraMs) || 0) - (Number(state?.extraAt) || 0));
  const pausing = attempt?.pausedAt ? Math.max(0, atMs - dateMs(attempt.pausedAt)) : 0;
  return extra + pausing;
}

/**
 * When the open section ends for this student, before the paper's own end:
 * Infinity with no time of its own, or while it has not opened.
 */
export function sectionEndMs(test, attempt, atMs = Date.now(), state = sectionStateOf(attempt)) {
  const section = sectionsOf(test)[state.index];
  if (!section || !state.enteredAt) return Infinity;
  if (section.timeMode === 'minutes') return dateMs(state.enteredAt) + section.minutes * 60_000 + givenBackMs(attempt, state, atMs);
  if (section.timeMode === 'clock') return dateMs(section.endsAt) + givenBackMs(attempt, state, atMs);
  return Infinity;
}

/**
 * Where the student stands at `atMs`, with every section whose time ran out
 * since the last look closed, and the next one opened - unless it waits for
 * its clock start. A section is opened when the server first gets to it, so
 * time the student spent out of touch costs only the section that was open.
 * Pure: the caller writes the result back.
 */
export function resolveSections(test, attempt, atMs = Date.now()) {
  const list = sectionsOf(test);
  const stored = sectionStateOf(attempt);
  let index = Math.min(Number(stored.index) || 0, list.length);
  let enteredAt = stored.enteredAt ? new Date(stored.enteredAt) : null;
  let extraAt = Number(stored.extraAt) || 0;
  const closed = [];
  while (index < list.length) {
    const section = list[index];
    if (!enteredAt) {
      if (atMs < opensAtMs(section)) break;
      // Its clock window was over before the student got to it.
      if (section.timeMode === 'clock' && atMs >= dateMs(section.endsAt)) {
        closed.push({ sectionId: section.id, enteredAt: null, closedAt: new Date(section.endsAt), how: 'missed' });
        index += 1;
        continue;
      }
      enteredAt = new Date(atMs);
      extraAt = Number(attempt?.extraMs) || 0;
    }
    const endMs = sectionEndMs(test, attempt, atMs, { index, enteredAt, extraAt });
    if (atMs < endMs + SECTION_GRACE_MS) break;
    closed.push({ sectionId: section.id, enteredAt, closedAt: new Date(endMs), how: 'time' });
    index += 1;
    enteredAt = null;
    extraAt = 0;
  }
  const changed = index !== (Number(stored.index) || 0) || String(enteredAt) !== String(stored.enteredAt ? new Date(stored.enteredAt) : null) || !attempt?.sections;
  return {
    index,
    enteredAt,
    extraAt: enteredAt ? extraAt : null,
    // A section newly reached starts at its first question.
    at: index === (Number(stored.index) || 0) ? Number(stored.at) || 0 : 0,
    closed,
    changed,
    done: index >= list.length,
    waiting: index < list.length && !enteredAt
  };
}

/** The open section: its place, the section, its questions and its end; null while none is open. */
export function openSection(test, attempt, atMs = Date.now()) {
  const state = sectionStateOf(attempt);
  const groups = sectionPaper(test, attempt);
  const group = groups[state.index];
  if (!group || !state.enteredAt) return null;
  const forward = isForwardSection(test, group.section);
  const at = Math.min(Math.max(0, Number(state.at) || 0), Math.max(0, group.questionIds.length - 1));
  return {
    index: state.index,
    section: group.section,
    questionIds: group.questionIds,
    endMs: sectionEndMs(test, attempt, atMs, state),
    forward,
    // Forward only: the one question open now, and its place in the section.
    at,
    current: forward ? group.questionIds[at] ?? null : null
  };
}

/**
 * Whether `questionId` may be answered now: it is in the open section - in a
 * forward-only one, it is the open question - and that section's time (and
 * grace) is not over.
 */
export function takesAnswerInSection(test, attempt, questionId, atMs = Date.now()) {
  const open = openSection(test, attempt, atMs);
  if (!open || atMs >= open.endMs + SECTION_GRACE_MS) return false;
  return open.forward ? open.current === questionId : open.questionIds.includes(questionId);
}

/**
 * When an answer to this question had to be made by, as far as its section
 * is concerned: its section's close (Infinity while it is open, or on a test
 * not sat in order); null when it was never open to this student, or was
 * left on purpose - the answer went before the move, or there was none.
 */
export function sectionAnswerDeadline(test, attempt, questionId, atMs) {
  if (!sectionsInOrder(test)) return Infinity;
  const groups = sectionPaper(test, attempt);
  const position = groups.findIndex((group) => group.questionIds.includes(questionId));
  if (position === -1) return null;
  const state = sectionStateOf(attempt);
  if (position === state.index) {
    if (!state.enteredAt) return null;
    // Forward only: a question left with Next (or not reached yet) takes no late answer.
    if (isForwardSection(test, groups[position].section)) {
      const at = Math.min(Math.max(0, Number(state.at) || 0), groups[position].questionIds.length - 1);
      if (groups[position].questionIds[at] !== questionId) return null;
    }
    const endMs = sectionEndMs(test, attempt, atMs, state);
    return Number.isFinite(endMs) ? endMs + SECTION_GRACE_MS : Infinity;
  }
  const entry = (state.log || []).findLast((item) => item.sectionId === groups[position].section.id);
  if (!entry || entry.how !== 'time') return null;
  return dateMs(entry.closedAt) + SECTION_GRACE_MS;
}

/* ------------------------------------------------------- what is shown */

/** The sections as the creator and the student's page describe them. */
export const sectionsView = (test) => sectionsOf(test).map((section) => ({
  id: section.id,
  name: section.name,
  mix: section.mix,
  count: QUESTION_TYPES.reduce((total, type) => total + Number(section.mix?.[type] || 0), 0),
  answerLimit: section.answerLimit ?? null,
  flow: SECTION_FLOWS.includes(section.flow) ? section.flow : null,
  timeMode: section.timeMode || 'none',
  minutes: section.minutes ?? null,
  startsAt: section.startsAt ? new Date(section.startsAt).toISOString() : null,
  endsAt: section.endsAt ? new Date(section.endsAt).toISOString() : null
}));

/** One student's sections, for the teacher and the exports: marks, answers, and when each was sat. */
export function sectionRecord(test, attempt, marksOf) {
  if (!hasSections(test) || !attempt) return [];
  const answers = new Map((attempt.answers || []).map((answer) => [answer.questionId, answer]));
  const state = sectionStateOf(attempt);
  const inOrder = sectionsInOrder(test);
  return sectionPaper(test, attempt).map((group, position) => {
    const log = inOrder ? (state.log || []).findLast((entry) => entry.sectionId === group.section.id) : null;
    const marks = group.questionIds.map((questionId) => marksOf(questionId, answers.get(questionId)));
    const open = inOrder && attempt.status === 'in_progress' && position === state.index;
    // Handed in from this section: by Submit on the last one, or the paper's own end.
    const handedIn = inOrder && attempt.status === 'submitted' && position === state.index;
    return {
      id: group.section.id,
      name: group.section.name,
      questions: group.questionIds.length,
      answered: group.questionIds.filter((questionId) => isAnswered(answers.get(questionId))).length,
      answerLimit: group.section.answerLimit ?? null,
      score: marks.reduce((total, item) => total + (item.earned || 0), 0),
      totalMarks: marks.reduce((total, item) => total + item.max, 0),
      ungraded: marks.filter((item) => item.earned === null && item.answered).length,
      enteredAt: log?.enteredAt ? new Date(log.enteredAt).toISOString() : (open || handedIn) && state.enteredAt ? new Date(state.enteredAt).toISOString() : null,
      finishedAt: log?.closedAt ? new Date(log.closedAt).toISOString() : handedIn && attempt.submittedAt ? new Date(attempt.submittedAt).toISOString() : null,
      // 'student', 'time', 'missed'; 'open' or 'waiting' while being sat; 'submitted' handed in from it; null not reached.
      how: log?.how || (open ? (state.enteredAt ? 'open' : 'waiting') : handedIn ? 'submitted' : null)
    };
  });
}
