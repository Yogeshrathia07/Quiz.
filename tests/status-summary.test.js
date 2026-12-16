import assert from 'node:assert/strict';
import test from 'node:test';
import { isProblem, mainSign } from '../client/src/screens/admin/status-summary.js';

const approved = { id: 'approved', tone: 'ok' };
const submitted = { id: 'submitted', tone: 'ok' };
const writing = { id: 'writing', tone: 'info' };
const notStarted = { id: 'not_started', tone: 'neutral' };
const phone = { id: 'device-kind', tone: 'neutral' };
const clean = { id: 'clean', tone: 'ok' };

test('with nothing wrong, the row shows where the student is', () => {
  assert.equal(mainSign([approved, submitted], [phone, clean]).id, 'submitted');
  assert.equal(mainSign([approved, writing], [phone]).id, 'writing');
  assert.equal(mainSign([approved, notStarted], []).id, 'not_started');
  assert.equal(mainSign([{ id: 'pending', tone: 'warn' }], []).id, 'pending');
  assert.equal(mainSign([], []), null);
});

test('something wrong shows instead, red before orange', () => {
  const leftOnce = { id: 'left', tone: 'warn', text: '1×' };
  const leftTooOften = { id: 'left', tone: 'danger', text: '2×' };
  const exception = { id: 'exception', tone: 'warn' };
  const guest = { id: 'guest', tone: 'warn' };
  assert.equal(mainSign([approved, submitted], [phone, exception]).id, 'exception');
  assert.equal(mainSign([approved, submitted], [phone, leftTooOften]).text, '2×');
  assert.equal(mainSign([approved, submitted], [guest, exception, leftTooOften, clean]).tone, 'danger');
  // Of two the same colour, the one to act on first.
  assert.equal(mainSign([approved, submitted], [guest, exception, leftOnce]).id, 'left');
  assert.equal(mainSign([approved, { id: 'locked', tone: 'danger' }], [leftTooOften]).id, 'locked');
  assert.equal(mainSign([{ id: 'rejected', tone: 'danger' }], [guest]).id, 'rejected');
  // A cancelled result says the most: before anything it was cancelled for.
  assert.equal(mainSign([{ id: 'cancelled', tone: 'danger' }], [leftTooOften, guest]).id, 'cancelled');
});

test('blue, green and grey signs are not problems', () => {
  assert.equal(isProblem({ tone: 'info' }), false);
  assert.equal(isProblem({ tone: 'ok' }), false);
  assert.equal(isProblem({ tone: 'neutral' }), false);
  assert.equal(isProblem({ tone: 'warn' }), true);
  assert.equal(mainSign([approved, writing], [{ id: 'device-kind', tone: 'info' }]).id, 'writing');
});
