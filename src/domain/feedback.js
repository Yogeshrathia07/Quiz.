import { PublicTestError } from '../lib/errors.js';
import { tidyLines } from './rich-text.js';

/**
 * A student's feedback on a test, given after they hand in their paper - all
 * of it optional: stars out of five, how hard it felt, and a few words. Kept
 * on their own attempt (attempt.feedback), so a paper the teacher resets
 * starts without it. Their teacher reads it on the Analysis tab: the class's
 * figures, then each student's own, with their name.
 */

export const RATINGS = [1, 2, 3, 4, 5];
export const DIFFICULTIES = ['easy', 'right', 'hard'];
export const MAX_COMMENT = 500;

/** What a student sent, checked; throws when there is nothing in it or something does not fit. */
export function readFeedback(raw = {}) {
  const rating = raw.rating === null || raw.rating === undefined || raw.rating === '' ? null : Number(raw.rating);
  if (rating !== null && !RATINGS.includes(rating)) throw new PublicTestError(400, 'Choose from one to five stars.');
  const difficulty = raw.difficulty === null || raw.difficulty === undefined || raw.difficulty === '' ? null : String(raw.difficulty);
  if (difficulty !== null && !DIFFICULTIES.includes(difficulty)) throw new PublicTestError(400, 'Choose how hard the test felt from the three options.');
  if (raw.comment !== undefined && raw.comment !== null && typeof raw.comment !== 'string') throw new PublicTestError(400, 'Your comment must be text.');
  // Control characters other than new lines have no place in a comment.
  const comment = tidyLines(String(raw.comment || '').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' '));
  if (comment.length > MAX_COMMENT) throw new PublicTestError(400, `Keep your comment to ${MAX_COMMENT} characters.`);
  if (rating === null && difficulty === null && !comment) throw new PublicTestError(400, 'Add stars, how hard it felt or a comment before sending.');
  return { rating, difficulty, comment };
}

/** A student's own feedback as their result page shows it, or null when they have given none. */
export function feedbackView(feedback) {
  if (!feedback) return null;
  return {
    rating: feedback.rating ?? null,
    difficulty: feedback.difficulty ?? null,
    comment: feedback.comment || '',
    at: feedback.at ? new Date(feedback.at).toISOString() : null
  };
}

/**
 * The class's feedback for its teacher: how many of the handed-in papers
 * came with some, the stars (average and how many gave each), how hard it
 * felt, and each student's own - name, SAP ID, stars, difficulty and words -
 * lowest stars first, the most to act on at the top. `papers` is every
 * handed-in paper as { feedback, name, sapId, email, guest }.
 */
export function feedbackSummary(papers) {
  const given = papers.filter((paper) => paper.feedback);
  const rated = given.filter((paper) => RATINGS.includes(paper.feedback.rating));
  const ratings = RATINGS.map((stars) => rated.filter((paper) => paper.feedback.rating === stars).length);
  const difficulty = Object.fromEntries(DIFFICULTIES.map((id) => [id, given.filter((paper) => paper.feedback.difficulty === id).length]));
  const responses = given
    .map(({ feedback, name, sapId, email, guest }) => ({
      name: name || '',
      sapId: sapId || null,
      email: email || null,
      guest: Boolean(guest),
      rating: RATINGS.includes(feedback.rating) ? feedback.rating : null,
      difficulty: DIFFICULTIES.includes(feedback.difficulty) ? feedback.difficulty : null,
      comment: feedback.comment || '',
      at: feedback.at ? new Date(feedback.at).toISOString() : null
    }))
    .sort((a, b) => (a.rating ?? 6) - (b.rating ?? 6) || a.name.localeCompare(b.name));
  return {
    submitted: papers.length,
    given: given.length,
    rated: rated.length,
    commented: responses.filter((entry) => entry.comment).length,
    averageRating: rated.length ? Math.round((rated.reduce((sum, paper) => sum + paper.feedback.rating, 0) / rated.length) * 10) / 10 : null,
    ratings,
    difficulty,
    responses
  };
}
