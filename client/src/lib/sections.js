import { QUESTION_TYPES, clampMix, estimateSeconds, mixTotal, mixWithAdded, newQuestion, poolCounts } from './quiz.js';
import { localDateTime, shortDateTime } from './format.js';

/**
 * Sections in the quiz builder, mirroring src/domain/sections.js. In the form
 * a section is { id, name, mix, answerLimit, timeMode, minutes, startsAt,
 * endsAt }, its times as the date boxes hold them (local "YYYY-MM-DDTHH:mm").
 * Each question names its section with `sectionId`. No sections: [], and the
 * quiz works as it always did.
 */

export const MAX_SECTIONS = 20;
export const SECTION_TIME_OPTIONS = [
  { value: 'none', title: 'No time of its own', description: 'Students move on when they are ready. The test’s own end still applies.' },
  { value: 'minutes', title: 'Minutes', description: 'Counted from when each student enters it. Time not used is not carried on.' },
  { value: 'clock', title: 'Clock times', description: 'Opens and ends at set times for everyone. A student who finishes early waits for the next one to open.' }
];

/** Between sections: all open at once, or one at a time (`sectionsInOrder`). */
export const BETWEEN_SECTIONS_OPTIONS = [
  { value: 'free', title: 'Move freely', description: 'Every section is open. Students go back and forth between all of them.' },
  { value: 'order', title: 'One section at a time', description: 'Students finish a section, confirm, and go on to the next. No going back to an earlier section. Each section can have its own time.' }
];

/** Inside a section sat one at a time (`sectionFlow`, or a section's own `flow`). */
export const SECTION_FLOW_OPTIONS = [
  { value: 'free', title: 'Go back allowed', description: 'Students move back and forth between the questions of the section they are in.' },
  { value: 'forward', title: 'Forward only', description: 'One question at a time. Once a student moves on, that question is final.' }
];
const FLOW_WORDS = { free: 'go back allowed', forward: 'forward only' };

/** How students move inside `section`: its own choice, else the quiz's; always free when sections are not one at a time. */
export const sectionFlowOf = (section, quizFlow, inOrder) => (!inOrder ? 'free'
  : section?.flow === 'free' || section?.flow === 'forward' ? section.flow : quizFlow === 'forward' ? 'forward' : 'free');

/**
 * What students meet, in a line, under the choices: how they go through the
 * sections and inside them, and the sections that say otherwise. `allOnOne`:
 * questions shown all on one page, which a forward-only section does not do.
 */
export function sectionFlowLine(sections, inOrder, quizFlow, allOnOne = false) {
  if (!inOrder) return 'Students see every section and move between them as they like.';
  const forward = quizFlow === 'forward';
  const own = sections.filter((section) => (section.flow === 'free' || section.flow === 'forward') && section.flow !== (forward ? 'forward' : 'free'));
  const name = (section) => String(section.name || '').trim() || 'A section';
  const anyForward = forward ? own.length < sections.length : own.length > 0;
  return [
    forward
      ? 'Students sit the sections in order, one question at a time: once they move on, a question is final, and so is a section.'
      : 'Students sit the sections in order. Inside a section they can go back to any of its questions; once they go on to the next section, the one before is closed.',
    own.length && `${own.map(name).join(', ')}: ${FLOW_WORDS[forward ? 'free' : 'forward']} (${own.length === 1 ? 'its' : 'their'} own setting).`,
    allOnOne && anyForward && 'A forward-only section shows one question at a time even so.'
  ].filter(Boolean).join(' ');
}

/** "Section A", "Section B" ... for the `position`-th section. */
export const sectionLetterName = (position) => `Section ${position < 26 ? String.fromCharCode(65 + position) : position + 1}`;

export const newSection = (id, position) => ({
  // flow '': inside it, as the quiz says (sectionFlow).
  id, name: sectionLetterName(position), mix: { mcq: 0, msq: 0, short: 0 }, answerLimit: '', flow: '', timeMode: 'none', minutes: 20, startsAt: '', endsAt: ''
});

/** A section id not used yet. */
export const nextSectionId = (sections) => Math.max(0, ...sections.map((section) => Number(section.id) || 0)) + 1;

export const sectionQuestions = (questions, id) => questions.filter((question) => question.sectionId === id);
export const sectionPool = (questions, id) => poolCounts(sectionQuestions(questions, id));

/** Each section's count per student kept within what its own questions can give. */
export const clampSections = (sections, questions) => sections.map((section) => {
  const mix = clampMix(section.mix, sectionPool(questions, section.id));
  const limit = Number(section.answerLimit);
  const total = mixTotal(mix);
  return {
    ...section,
    mix,
    // "Answer any N" never more than the questions each student gets.
    answerLimit: section.answerLimit === '' || !(limit > 0) ? '' : Math.min(limit, total) || ''
  };
});

/** The whole test's mix: every section's added up. */
export const sectionsMix = (sections) => QUESTION_TYPES.reduce((mix, type) => ({
  ...mix, [type]: sections.reduce((total, section) => total + Number(section.mix?.[type] || 0), 0)
}), {});

/** What a section is expected to take, as the server works it out. */
export function sectionSeconds(section, inOrder) {
  if (inOrder && section.timeMode === 'minutes') return (Number(section.minutes) || 0) * 60;
  if (inOrder && section.timeMode === 'clock') {
    const ms = new Date(section.endsAt).getTime() - new Date(section.startsAt).getTime();
    if (Number.isFinite(ms) && ms > 0) return Math.round(ms / 1000);
  }
  return estimateSeconds(section.mix);
}

export const sectionsSeconds = (sections, inOrder) => sections.reduce((total, section) => total + sectionSeconds(section, inOrder), 0);

/** Turning sections on: two of them, every question already written in the first. */
export function startSections(questions) {
  const first = { ...newSection(1, 0), mix: poolCounts(questions) };
  return { sections: [first, newSection(2, 1)], questions: questions.map((question) => ({ ...question, sectionId: 1 })) };
}

/**
 * The questions in their sections' order, each section's own order kept, any
 * outside a section last - so the list numbers them 1, 2, 3 down the page.
 * Only the authoring order changes: papers are drawn section by section anyway.
 */
export function orderBySections(questions, sections) {
  const place = new Map(sections.map((section, position) => [section.id, position]));
  return questions
    .map((question, index) => ({ question, index, position: place.has(question.sectionId) ? place.get(question.sectionId) : sections.length }))
    .sort((left, right) => left.position - right.position || left.index - right.index)
    .map(({ question }) => question);
}

/**
 * Add section: the first one splits the paper (every question already written
 * in Section A). The new section comes with one new, blank question - no
 * section is ever empty - which `added` names, to open for writing.
 */
export function withSectionAdded(sections, questions) {
  const base = sections.length ? { sections, questions } : startSections(questions);
  const reuse = !sections.length;
  const section = reuse ? base.sections[1] : newSection(nextSectionId(sections), sections.length);
  const added = { ...newQuestion(), sectionId: section.id };
  const filled = { ...section, mix: poolCounts([added]) };
  const nextSections = reuse ? [base.sections[0], filled] : [...sections, filled];
  return { sections: nextSections, questions: [...base.questions, added], added };
}

/** Section `index`'s questions in the list's order. */
const questionsOf = (questions, section) => questions.filter((question) => question.sectionId === section?.id);

/**
 * One question changes section, its counts with it: the section it joins
 * gives every student it too when it already gave all of its type
 * (mixWithAdded); the one it leaves is kept within what it still holds.
 */
function transfer(sections, ordered, moving, from, to) {
  const moved = { ...moving, sectionId: to.id };
  const nextQuestions = orderBySections(ordered.map((question) => (question === moving ? moved : question)), sections);
  const nextSections = sections.map((section) => {
    if (section.id === to.id) return { ...section, mix: mixWithAdded(section.mix, poolCounts(questionsOf(ordered, to)), moving.type) };
    if (section.id === from.id) return { ...section, mix: clampMix(section.mix, poolCounts(questionsOf(nextQuestions, from))) };
    return section;
  });
  return { sections: clampSections(nextSections, nextQuestions), questions: nextQuestions, movedQuestion: moved };
}

/**
 * Whether section `index`'s heading can step over one question: up (-1) - the
 * last question of the section above joins it - or down (1) - its first
 * question joins the section above. Never for the first section (nothing is
 * above its heading), and only with a question there to step over. A section
 * may be left empty while the quiz is written: Create asks to remove it.
 */
export function canMoveHeading(sections, questions, index, step) {
  if (index <= 0 || index >= sections.length) return false;
  const giving = step < 0 ? sections[index - 1] : sections[index];
  return questionsOf(questions, giving).length > 0;
}

/** Section `index`'s heading one question up (-1) or down (1): see canMoveHeading. Null when it cannot. */
export function withHeadingMoved(sections, questions, index, step) {
  if (!canMoveHeading(sections, questions, index, step)) return null;
  const ordered = orderBySections(questions, sections);
  const above = sections[index - 1];
  const here = sections[index];
  return step < 0
    ? transfer(sections, ordered, questionsOf(ordered, above).at(-1), above, here)
    : transfer(sections, ordered, questionsOf(ordered, here)[0], here, above);
}

/** The whole of section `from` - its questions with it - to place `to` among the sections. */
export function withSectionMovedTo(sections, questions, from, to) {
  if (from === to || from < 0 || to < 0 || from >= sections.length || to >= sections.length) return { sections, questions };
  const next = [...sections];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return { sections: next, questions: orderBySections(questions, next) };
}

/** Sections left with no question (by moves): Create and Save ask to remove them. */
export const emptySections = (sections, questions) => sections.filter((section) => !questionsOf(questions, section).length);

/** The sections without the empty ones. */
export const withoutEmptySections = (sections, questions) => sections.filter((section) => questionsOf(questions, section).length);

/**
 * Each clock section's clash, by its id - shown under its times as they are
 * chosen, and stopping Create: a time missing, the end before the start,
 * opening before the clock section before it ends, already over (`checkPast`),
 * or ending after the whole test (`testEndMs`, where the test's end is known).
 * Sections not sat one at a time use no times: none then.
 */
export function sectionTimeProblems(sections, inOrder, { testEndMs = null, checkPast = true, nowMs = Date.now() } = {}) {
  const problems = new Map();
  if (!inOrder) return problems;
  let before = null;
  sections.forEach((section, position) => {
    if (section.timeMode !== 'clock') return;
    const name = String(section.name || '').trim() || sectionLetterName(position);
    const starts = new Date(section.startsAt).getTime();
    const ends = new Date(section.endsAt).getTime();
    let problem = null;
    if (!Number.isFinite(starts) || !Number.isFinite(ends)) problem = 'Choose when it opens and when it ends.';
    else if (ends <= starts) problem = `It ends (${shortDateTime(ends)}) before it opens (${shortDateTime(starts)}). Choose an end after its start.`;
    else if (before && starts < before.ends) problem = `It opens at ${shortDateTime(starts)}, before ${before.name} ends at ${shortDateTime(before.ends)}.`;
    else if (checkPast && ends <= nowMs) problem = `Its end (${shortDateTime(ends)}) has already passed.`;
    else if (Number.isFinite(testEndMs) && ends > testEndMs) problem = `It ends at ${shortDateTime(ends)}, after the test ends at ${shortDateTime(testEndMs)}.`;
    if (problem) problems.set(section.id, problem);
    if (Number.isFinite(ends)) before = { name, ends };
  });
  return problems;
}

/**
 * Remove section `index`. Its questions are kept: they join the section before
 * it (the next one, for the first), its counts with them. Removing the last
 * section leaves one paper again, its counts as the test's (`mix`).
 */
export function withSectionRemoved(sections, questions, index) {
  const gone = sections[index];
  if (!gone) return { sections, questions, moved: 0, home: null };
  if (sections.length === 1) {
    return { sections: [], questions: questions.map(({ sectionId: _gone, ...question }) => question), moved: 0, home: null, mix: sectionsMix(sections) };
  }
  const home = sections[index === 0 ? 1 : index - 1];
  const moved = sectionQuestions(questions, gone.id).length;
  const kept = sections.filter((_section, position) => position !== index).map((section) => (section.id === home.id
    ? { ...section, mix: Object.fromEntries(QUESTION_TYPES.map((type) => [type, Number(section.mix?.[type] || 0) + Number(gone.mix?.[type] || 0)])) }
    : section));
  const rehomed = questions.map((question) => (question.sectionId === gone.id ? { ...question, sectionId: home.id } : question));
  return { sections: kept, questions: orderBySections(rehomed, kept), moved, home };
}

/** Move section `index` up (-1) or down (1) past the next section, its questions with it. */
export const withSectionMoved = (sections, questions, index, step) => withSectionMovedTo(sections, questions, index, index + step);

/** A section's heading line: its questions, how many each student gets, "answer any" and its time. */
export function sectionLine(section, questions, inOrder, quizFlow = 'free') {
  const own = sectionQuestions(questions, section.id).length;
  if (!own) return 'No questions yet';
  const drawn = mixTotal(section.mix);
  const limit = Number(section.answerLimit);
  const time = !inOrder ? null
    : section.timeMode === 'minutes' ? `${Number(section.minutes) || 0} min`
      : section.timeMode === 'clock' ? 'clock times' : null;
  // Forward only, or its own "go back allowed" where the quiz is forward only.
  const flow = sectionFlowOf(section, quizFlow, inOrder);
  const flowWords = flow === 'forward' || (inOrder && section.flow === 'free' && quizFlow === 'forward') ? FLOW_WORDS[flow] : null;
  return [
    `${own} question${own === 1 ? '' : 's'}`,
    drawn < own && `${drawn} per student`,
    limit > 0 && limit < drawn && `answer any ${limit}`,
    time,
    flowWords
  ].filter(Boolean).join(' · ');
}

/** The sections as the server takes them. */
export const sectionsPayload = (sections, inOrder) => sections.map((section) => {
  const time = !inOrder ? { timeMode: 'none' }
    : section.timeMode === 'minutes' ? { timeMode: 'minutes', minutes: Number(section.minutes) }
      : section.timeMode === 'clock' ? { timeMode: 'clock', startsAt: new Date(section.startsAt).toISOString(), endsAt: new Date(section.endsAt).toISOString() }
        : { timeMode: 'none' };
  const limit = Number(section.answerLimit);
  return {
    id: section.id,
    name: String(section.name || '').trim(),
    mix: Object.fromEntries(QUESTION_TYPES.map((type) => [type, Number(section.mix?.[type] || 0)])),
    answerLimit: limit > 0 && limit < mixTotal(section.mix) ? limit : null,
    // Inside it: its own rule, or null for the quiz's. Only sat one at a time.
    flow: inOrder && (section.flow === 'free' || section.flow === 'forward') ? section.flow : null,
    ...time
  };
});

/** A saved test's sections in the form's shape. */
export const sectionsFromTest = (test) => (test.sections || []).map((section) => ({
  id: section.id,
  name: section.name,
  mix: { mcq: 0, msq: 0, short: 0, ...(section.mix || {}) },
  answerLimit: section.answerLimit ?? '',
  flow: section.flow === 'free' || section.flow === 'forward' ? section.flow : '',
  timeMode: section.timeMode || 'none',
  minutes: section.minutes ?? 20,
  startsAt: section.startsAt ? localDateTime(section.startsAt) : '',
  endsAt: section.endsAt ? localDateTime(section.endsAt) : ''
}));

/**
 * What is wrong with the sections before they are sent, or null - said in the
 * builder, with the Sections part opened. The server checks all of it again.
 */
export function sectionsProblem(sections, questions, inOrder, timeOptions = {}) {
  if (!sections.length) return null;
  const ids = new Set(sections.map((section) => section.id));
  const homeless = questions.findIndex((question) => !ids.has(question.sectionId));
  if (homeless !== -1) return `Question ${homeless + 1} is not in a section. Open it and choose its section.`;
  for (const section of sections) {
    const name = String(section.name || '').trim();
    if (!name) return 'Every section needs a name.';
    if (!sectionQuestions(questions, section.id).length) return `${name} has no questions. Add one to it, or remove it.`;
    if (!mixTotal(section.mix)) return `${name}: choose how many of its questions each student gets.`;
    if (!inOrder) continue;
    if (section.timeMode === 'minutes' && !(Number(section.minutes) >= 1)) return `${name}: choose how many minutes it has.`;
  }
  const clashes = sectionTimeProblems(sections, inOrder, timeOptions);
  const clashing = sections.find((section) => clashes.has(section.id));
  return clashing ? `${String(clashing.name || '').trim() || 'A section'}: ${clashes.get(clashing.id)}` : null;
}

/** The sections in a few words, for the overview's Questions line; '' with none. */
export function sectionsSummary(sections, inOrder) {
  if (!sections.length) return '';
  const timed = inOrder && sections.some((section) => section.timeMode === 'minutes' || section.timeMode === 'clock');
  return [`${sections.length} section${sections.length === 1 ? '' : 's'}`, timed && 'timed'].filter(Boolean).join(', ');
}
