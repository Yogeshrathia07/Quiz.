/**
 * Sections on the student's paper (src/domain/sections.js), worked out from
 * what this page holds - answers still on their way included - so the paper
 * reacts at once rather than after the server refuses.
 *
 * Each section's answered count and its "answer any N"; and each question
 * that "answer any N" holds back: not answered, in a section already at its
 * limit. Such a question shows why and takes nothing until an answer in its
 * section is cleared. The server checks the same limit on every answer.
 */
export function sectionProgress(questions = [], sections = [], carried = null) {
  // `carried`: answers in a section not on this page - a forward-only section's left behind - by section id.
  const bySection = new Map(sections.map((section) => [section.id, { ...section, answered: Number(carried?.[section.id]) || 0, shown: 0 }]));
  for (const question of questions) {
    const entry = bySection.get(question.sectionId);
    if (!entry) continue;
    entry.shown += 1;
    if (question.answered) entry.answered += 1;
  }
  return bySection;
}

/** The questions with `limitReached` set on those "answer any N" holds back. */
export function withAnswerLimits(questions = [], sections = [], carried = null) {
  if (!sections.some((section) => section.answerLimit)) return questions;
  const progress = sectionProgress(questions, sections, carried);
  return questions.map((question) => {
    const entry = progress.get(question.sectionId);
    const full = Boolean(entry?.answerLimit) && entry.answered >= entry.answerLimit;
    // `final`: the answers counted are on questions already left (a forward-only section), so none can be cleared.
    const final = carried?.[question.sectionId] !== undefined;
    return full && !question.answered ? { ...question, limitReached: { name: entry.name, limit: entry.answerLimit, final } } : question;
  });
}

/**
 * The questions grouped by section, in the order they come: [{ section,
 * questions }]. Questions outside any section (none expected) form a group
 * with no section.
 */
export function groupBySection(questions = [], sections = []) {
  const named = new Map(sections.map((section) => [section.id, section]));
  const groups = [];
  for (const question of questions) {
    const section = named.get(question.sectionId) || null;
    const last = groups.at(-1);
    if (last && last.section?.id === section?.id) last.questions.push(question);
    else groups.push({ section, questions: [question] });
  }
  return groups;
}

/** "Answer any 2 · 1 answered", or "3 of 5 answered" with no limit. */
export function sectionLine(entry) {
  if (!entry) return '';
  if (entry.answerLimit) return `Answer any ${entry.answerLimit} of ${entry.count ?? entry.shown} · ${entry.answered} answered`;
  return `${entry.answered} of ${entry.count ?? entry.shown} answered`;
}
