import assert from 'node:assert/strict';
import test from 'node:test';
import { dayAfter, dayValue, daysUntil, endOfDay, expiryChoiceOf, expiryMoment } from '../client/src/lib/expiry.js';

const on = (day) => new Date(`${day}T10:00:00`);

test('a time from today lands on a real day: a month after 31 January is the end of February', () => {
  assert.equal(dayValue(dayAfter(10, 'days', on('2026-11-05'))), '2026-11-15');
  assert.equal(dayValue(dayAfter(6, 'months', on('2026-11-05'))), '2027-05-05');
  assert.equal(dayValue(dayAfter(1, 'months', on('2027-01-31'))), '2027-02-28');
  assert.equal(dayValue(dayAfter(1, 'years', on('2028-02-29'))), '2029-02-28');
  for (const wrong of [0, -1, 1.5, 'x']) assert.equal(dayAfter(wrong, 'days'), null, String(wrong));
  assert.equal(dayAfter(1, 'weeks'), null);
});

test('a class expires at the end of its day, on the teacher\'s own clock', () => {
  const end = endOfDay('2027-05-05');
  assert.deepEqual([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours(), end.getMinutes()], [2027, 4, 5, 23, 59]);
  assert.equal(endOfDay('2027-02-30'), null, 'no such day');
  assert.equal(endOfDay(''), null);
  assert.equal(dayValue(expiryMoment({ mode: 'after', amount: 6, unit: 'months' }, on('2026-11-05'))), '2027-05-05');
  assert.equal(dayValue(expiryMoment({ mode: 'date', day: '2027-01-10' })), '2027-01-10');
  assert.equal(expiryMoment({ mode: 'none' }), null);
});

test('the form starts from the class\'s own expiry, and counts the days to it', () => {
  assert.equal(expiryChoiceOf(null).mode, 'none');
  const choice = expiryChoiceOf(endOfDay('2027-05-05').toISOString());
  assert.deepEqual([choice.mode, choice.day], ['date', '2027-05-05']);
  assert.equal(daysUntil(endOfDay('2026-11-05'), on('2026-11-05')), 0);
  assert.equal(daysUntil(endOfDay('2026-12-05'), on('2026-11-05')), 30);
});
