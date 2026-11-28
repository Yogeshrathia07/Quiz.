import assert from 'node:assert/strict';
import test from 'node:test';
import { ADMISSION_SWITCHES, WAITING_MARK_MS, approvesOnArrival, waitingMark } from '../src/domain/admission.js';
import { dashboardCounts } from '../src/domain/dashboard-view.js';
import { publicTest } from '../src/domain/presenters.js';

test('each kind of account is let in by its own switch, and only when it is on', () => {
  const students = { autoApproveStudents: true };
  const guests = { autoApproveGuests: true };
  assert.equal(approvesOnArrival(students, 'student'), true);
  assert.equal(approvesOnArrival(students, 'faculty'), true, 'faculty sitting a test count with college accounts');
  assert.equal(approvesOnArrival(students, 'guest'), false);
  assert.equal(approvesOnArrival(guests, 'guest'), true);
  assert.equal(approvesOnArrival(guests, 'student'), false);
  assert.equal(approvesOnArrival({}, 'student'), false, 'a test from before the switches waits for the teacher');
  assert.equal(approvesOnArrival({ autoApproveStudents: 'yes' }, 'student'), false, 'only a real true turns it on');
  assert.equal(approvesOnArrival(null, 'guest'), false);
});

test('the switches reach the page, off for a test saved before them', () => {
  const view = (doc) => publicTest({ code: 'TEST-A', title: 'A', questions: [], ...doc });
  const before = view({});
  for (const name of ADMISSION_SWITCHES) assert.equal(before[name], false, name);
  const after = view({ autoApproveStudents: true, autoApproveGuests: true });
  for (const name of ADMISSION_SWITCHES) assert.equal(after[name], true, name);
});

test('a waiting student is noted at most once a minute, and only while they wait', () => {
  const at = new Date('2026-10-31T04:50:00Z');
  const open = { isClosed: false };
  const waiting = { status: 'pending', attempt: null };
  assert.deepEqual(waitingMark(open, waiting, at), { $min: { waitingFirstAt: at }, $max: { waitingLastAt: at } });
  assert.ok(waitingMark(open, { ...waiting, status: 'approved' }, at), 'let in and waiting for Start counts too');

  const justSeen = { ...waiting, waitingLastAt: new Date(at.getTime() - WAITING_MARK_MS + 1_000) };
  assert.equal(waitingMark(open, justSeen, at), null, 'seen less than a minute ago');
  const seenAMinuteAgo = { ...waiting, waitingLastAt: new Date(at.getTime() - WAITING_MARK_MS) };
  assert.ok(waitingMark(open, seenAMinuteAgo, at));

  assert.equal(waitingMark(open, null, at), null, 'nobody registered on this device');
  assert.equal(waitingMark(open, { ...waiting, attempt: { id: 'a' } }, at), null, 'a paper begun is not waiting');
  assert.equal(waitingMark(open, { ...waiting, status: 'rejected' }, at), null, 'turned away');
  assert.equal(waitingMark({ isClosed: true }, waiting, at), null, 'the test is over');
});

test('the dashboard counts students let in who never began, and the longest wait', () => {
  const rows = [
    { id: 'a', status: 'pending', requestedAt: '2026-10-31T04:44:10.000Z' },
    { id: 'b', status: 'pending', requestedAt: '2026-10-31T04:40:00.000Z' },
    { id: 'c', status: 'approved', attemptStatus: null, requestedAt: '2026-10-31T04:30:00.000Z' },
    { id: 'd', status: 'approved', attemptStatus: 'submitted', requestedAt: '2026-10-31T04:31:00.000Z' },
    { id: 'e', status: 'rejected', attemptStatus: null, requestedAt: '2026-10-31T04:20:00.000Z' }
  ];
  const counts = dashboardCounts(rows);
  assert.equal(counts.notBegun, 1, 'only an approved student with no paper; a rejected one never could begin');
  assert.equal(counts.oldestPendingAt, '2026-10-31T04:40:00.000Z', 'the earliest request still waiting');
  assert.equal(dashboardCounts(rows.filter((row) => row.status !== 'pending')).oldestPendingAt, null);
});
