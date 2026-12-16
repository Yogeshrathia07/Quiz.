/**
 * Letting students in
 * -------------------
 * A request to join waits for the teacher unless the test lets that kind of
 * account in by itself: college accounts (students, and faculty sitting it)
 * with `autoApproveStudents`, guests with `autoApproveGuests`.
 *
 * While a student waits on the test's page (for approval, or for Start), the
 * page's checks are noted on their registration - when they were first and
 * last seen waiting - so a teacher can tell "never came" from "sat there and
 * was never let in". At most one write a minute per student.
 */

export const ADMISSION_SWITCHES = ['autoApproveStudents', 'autoApproveGuests'];

/** Whether a new request from this kind of account ('student', 'faculty' or 'guest') is approved at once. */
export const approvesOnArrival = (test, accountType) => (accountType === 'guest'
  ? test?.autoApproveGuests === true
  : test?.autoApproveStudents === true);

/** How often, at most, a waiting student's presence is written down. */
export const WAITING_MARK_MS = 60_000;

/**
 * The write that notes a waiting student was on the page at `at`, or null
 * when there is nothing to note: they have a paper, were turned away, the test
 * is over, or this was already noted less than a minute ago.
 */
export function waitingMark(test, registration, at = new Date()) {
  if (!registration || registration.attempt || registration.status === 'rejected' || test?.isClosed) return null;
  const last = registration.waitingLastAt ? new Date(registration.waitingLastAt).getTime() : NaN;
  if (Number.isFinite(last) && at.getTime() - last < WAITING_MARK_MS) return null;
  return { $min: { waitingFirstAt: at }, $max: { waitingLastAt: at } };
}
