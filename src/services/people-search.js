import { accounts, blockedEmails, studentProfiles } from '../db/index.js';
import { isSapId } from '../domain/test-builder.js';
import { isGuestAccount, roleForEmail } from '../auth/portal-auth.js';
import { config } from '../config.js';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * People with a portal account whose name, SAP ID or email contains what the
 * teacher typed - for picking someone by hand: onto an attendance session,
 * into a classroom, onto an assignment. Two characters at least; `limit` at
 * most, the closest first (the exact SAP ID or email, then names starting
 * with it, then the rest). What was typed is matched as plain text, ignoring
 * case - never as a pattern.
 *
 * `students`: student accounts only, and none that is blocked.
 *
 * Each keystroke (after a pause) is one look through accounts and profiles:
 * a college's few thousand, read 20 at a time, which the indexes on email
 * and SAP ID do not need to cover.
 */
export async function peopleMatching(rawQuery, { students = false, limit = 8 } = {}) {
  const query = String(rawQuery ?? '').trim().slice(0, 80);
  if (query.length < 2) return [];
  const pattern = { $regex: escapeRegex(query), $options: 'i' };
  const named = { $or: [{ displayName: pattern }, { _id: pattern }] };
  const studentAccount = { _id: { $regex: `@${escapeRegex(config.studentDomain)}$`, $options: 'i' } };
  const [profiles, accountList] = await Promise.all([
    studentProfiles().find({ $or: [{ displayName: pattern }, { sapId: pattern }, { email: pattern }] })
      .project({ email: 1, displayName: 1, sapId: 1 }).limit(20).toArray(),
    accounts().find(students ? { $and: [named, studentAccount] } : named)
      .project({ displayName: 1 }).limit(20).toArray()
  ]);
  const found = new Map();
  for (const account of accountList) found.set(account._id, { email: account._id, name: account.displayName, sapId: null });
  // A name matched on the account: its SAP ID lives on the profile.
  const missing = accountList.map((account) => account._id).filter((email) => !profiles.some((profile) => profile.email === email));
  const extra = missing.length ? await studentProfiles().find({ email: { $in: missing } }).project({ email: 1, displayName: 1, sapId: 1 }).toArray() : [];
  for (const profile of [...profiles, ...extra]) {
    found.set(profile.email, {
      email: profile.email,
      name: profile.displayName || found.get(profile.email)?.name || '',
      sapId: isSapId(profile.sapId) ? profile.sapId : null
    });
  }
  let people = [...found.values()].filter((person) => !isGuestAccount(person.email));
  if (students) {
    people = people.filter((person) => roleForEmail(person.email) === 'student');
    const blocked = people.length
      ? new Set((await blockedEmails().find({ _id: { $in: people.map((person) => person.email) } }).project({ _id: 1 }).toArray()).map((entry) => entry._id))
      : new Set();
    people = people.filter((person) => !blocked.has(person.email));
  }
  const lower = query.toLowerCase();
  const rank = (person) => (person.sapId === query || person.email === lower ? 0 : person.name.toLowerCase().startsWith(lower) ? 1 : 2);
  return people
    .map((person) => ({ ...person, name: String(person.name || '').trim() || person.email }))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Students to add by hand to a classroom or an assignment: `{ students: [{ email, name, sapId }] }`. */
export async function searchStudents(rawQuery) {
  return { students: await peopleMatching(rawQuery, { students: true, limit: 10 }) };
}
