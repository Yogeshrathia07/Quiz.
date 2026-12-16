import { JOIN_ALPHABET } from './classroom.js';

/**
 * An assignment's own code - ASG- and six letters or numbers with no 0/O or
 * 1/I/L, read out in class and typed on phones. Shared with the browser (the
 * "Have a code?" box), so nothing here may need Node to load.
 */
export const ASSIGNMENT_CODE = new RegExp(`^ASG-[${JOIN_ALPHABET}]{6}$`);
export const isAssignmentCode = (value) => ASSIGNMENT_CODE.test(String(value || ''));

/** A code as typed - "asg k7m2qx", "K7M2QX" - in its stored form. */
export function normalizeAssignmentCode(value) {
  const text = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `ASG-${text.startsWith('ASG') && text.length === 9 ? text.slice(3) : text}`;
}
