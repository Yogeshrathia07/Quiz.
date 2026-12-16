import assert from 'node:assert/strict';
import test from 'node:test';
import { activityLog } from '../src/domain/activity.js';
import { REJECT_REASON_LIMIT, rejectReasonOf } from '../src/services/admin-service.js';
import { marksWithheld } from '../src/services/attempt-service.js';

test("a cancelled result's reason is one tidy line of plain text, cut at its limit", () => {
  assert.equal(rejectReasonOf('  Used a\nphone\t in the exam  '), 'Used a phone in the exam');
  assert.equal(rejectReasonOf('Copied\u0000 from\u0007 a friend'), 'Copied from a friend');
  assert.equal(rejectReasonOf(undefined), '');
  assert.equal(rejectReasonOf(null), '');
  assert.equal(rejectReasonOf(42), '42');
  assert.equal(rejectReasonOf('x'.repeat(REJECT_REASON_LIMIT + 50)).length, REJECT_REASON_LIMIT);
});

test('the log says a result was cancelled, with the reason; a rejection before handing in stays a rejection', () => {
  const at = (minute) => new Date(Date.UTC(2026, 11, 2, 10, minute));
  const paper = { status: 'submitted', startedAt: at(1), submittedAt: at(20), answers: [], questions: [], events: [] };
  const cancelled = { requestedAt: at(0), status: 'rejected', decidedAt: at(30), rejectReason: 'Used a phone', attempt: paper };
  const decisionOf = (registration) => activityLog({ questions: [] }, registration).filter((line) => line.label !== 'Asked to join the test' && ['join', 'cancel'].includes(line.kind));
  assert.deepEqual(decisionOf(cancelled).map((line) => [line.kind, line.label, line.detail]), [['cancel', 'Result cancelled', 'Used a phone']]);
  assert.equal(marksWithheld(cancelled), true, 'and their marks are withheld');

  const turnedAway = { requestedAt: at(0), status: 'rejected', decidedAt: at(2) };
  assert.deepEqual(decisionOf(turnedAway).map((line) => [line.kind, line.label]), [['join', 'Registration rejected']]);

  const restored = { ...cancelled, status: 'approved', rejectReason: null };
  assert.deepEqual(decisionOf(restored).map((line) => [line.kind, line.label]), [['join', 'Registration approved']]);
  assert.equal(marksWithheld(restored), false);
});
