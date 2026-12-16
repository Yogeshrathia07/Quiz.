import { cleanFileName } from '../domain/classroom.js';

/** Longest quiz title kept at the front of a download's name. */
const TITLE_CHARS = 80;

/** The day, as the server's clock has it: 2026-12-01. */
const dayOf = (at) => at.toLocaleDateString('en-CA');

/**
 * A quiz download's name: the quiz's title first, then what the file holds,
 * the quiz code and the day it was made -
 *   "Data Structures Quiz - results - TEST-AB12CD - 2026-12-01.xlsx".
 * The title loses what a file name cannot hold (\ / : * ? " < > |) and is cut
 * to a sensible length; a quiz with no usable title is "Quiz".
 */
export function quizFileName(test, what, extension, at = new Date()) {
  const title = cleanFileName(String(test?.title || '').replace(/[\\/]/g, ' '), '').replace(/\.+$/, '').slice(0, TITLE_CHARS).trim() || 'Quiz';
  const parts = [title, cleanFileName(what, ''), cleanFileName(test?.code, ''), dayOf(at)].filter(Boolean);
  return `${parts.join(' - ')}.${extension}`;
}
