/**
 * A classroom's expiry as the teacher chooses it: none, a day on the
 * calendar, or a time from today in days, months or years. Either way the
 * class expires at the end of that day on the teacher's own clock, and the
 * moment is what is sent (domain/classroom.js `readExpiry` checks it again).
 */
export const EXPIRY_UNITS = [
  { id: 'days', label: 'days', max: 3650 },
  { id: 'months', label: 'months', max: 120 },
  { id: 'years', label: 'years', max: 10 }
];

const pad = (value) => String(value).padStart(2, '0');

/** A day as a date field holds it (YYYY-MM-DD), in local time. */
export const dayValue = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** The last second of a YYYY-MM-DD day, local time - or null for anything else. */
export function endOfDay(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59);
  return date.getDate() === Number(match[3]) ? date : null;
}

/**
 * The day a number of days, months or years from `from` falls on. A month
 * ahead of 31 January is the last day of February, never 3 March.
 */
export function dayAfter(amount, unit, from = new Date()) {
  const count = Number(amount);
  if (!Number.isInteger(count) || count < 1) return null;
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  if (unit === 'days') date.setDate(date.getDate() + count);
  else if (unit === 'months' || unit === 'years') {
    const months = unit === 'years' ? count * 12 : count;
    const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(date.getDate(), lastDay));
    return target;
  } else return null;
  return date;
}

/**
 * The moment a choice expires, or null: `{ mode: 'none' }`,
 * `{ mode: 'date', day: 'YYYY-MM-DD' }` or `{ mode: 'after', amount, unit }`.
 */
export function expiryMoment(choice, from = new Date()) {
  if (choice?.mode === 'date') return endOfDay(choice.day);
  if (choice?.mode === 'after') {
    const day = dayAfter(choice.amount, choice.unit, from);
    return day ? endOfDay(dayValue(day)) : null;
  }
  return null;
}

/** What the form starts from: a class's own expiry as a date, or none. */
export const expiryChoiceOf = (expiresAt) => (expiresAt
  ? { mode: 'date', day: dayValue(new Date(expiresAt)), amount: 6, unit: 'months' }
  : { mode: 'none', day: '', amount: 6, unit: 'months' });

/** Whole days from now until a moment: 0 on its own day. */
export function daysUntil(moment, from = new Date()) {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(moment);
  const day = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((day - start) / 86_400_000);
}

/** Within this many days, an expiry shows on the class's card and page. */
export const EXPIRY_SOON_DAYS = 30;

/** "Wed, 5 May 2027" in the reader's own words for dates. */
export const longDay = (value) => new Date(value).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });

/** "Expires today", "Expires tomorrow", "Expires in 12 days". */
export function expiresIn(expiresAt, from = new Date()) {
  const days = daysUntil(expiresAt, from);
  return days <= 0 ? 'Expires today' : days === 1 ? 'Expires tomorrow' : `Expires in ${days} days`;
}
