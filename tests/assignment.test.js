import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignmentState, closesAtOf, frozenStatus, groupEditable, groupFrozen, groupReady, groupsOpen, isAssignmentCode, judgeLocation, normalizeAssignmentCode, readAssignment,
  readGivenMarks
} from '../src/domain/assignment.js';

const HOUR = 3_600_000;
const at = Date.parse('2026-12-01T09:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const form = (extra = {}) => ({ title: 'Lab 3 report', dueAt: iso(at + 24 * HOUR), ...extra });

test('an assignment code is read however it is typed', () => {
  assert.equal(normalizeAssignmentCode('asg k7m2qx'), 'ASG-K7M2QX');
  assert.equal(normalizeAssignmentCode('K7M2QX'), 'ASG-K7M2QX');
  assert.ok(isAssignmentCode('ASG-K7M2QX'));
  assert.ok(!isAssignmentCode('ASG-K7M2Q0'), 'no 0, O, 1, I or L');
});

test('the form is checked: a due time to come, late work after it, at least one kind of file', () => {
  const fields = readAssignment(form(), { atMs: at });
  assert.equal(fields.lateMode, 'none');
  assert.equal(fields.closesAt.getTime(), at + 24 * HOUR, 'no late work: hand-ins stop at the due time');
  assert.deepEqual(fields.accept, ['pdf', 'pictures'], 'PDF and pictures until the teacher chooses');
  assert.equal(fields.mode, 'individual');
  assert.throws(() => readAssignment(form({ dueAt: iso(at - HOUR) }), { atMs: at }), /already passed/);
  assert.throws(() => readAssignment(form({ opensAt: iso(at + 30 * HOUR) }), { atMs: at }), /open before it is due/);
  assert.throws(() => readAssignment(form({ lateMode: 'until', lateUntil: iso(at + HOUR) }), { atMs: at }), /after the due time/);
  assert.throws(() => readAssignment(form({ accept: [] }), { atMs: at }), /at least one kind/);
  assert.equal(readAssignment(form({ lateMode: 'always' }), { atMs: at }).closesAt, null, 'always: it never closes');
  // Editing: a due time already past may stay as it was.
  const existing = { dueAt: new Date(at - HOUR) };
  assert.doesNotThrow(() => readAssignment(form({ dueAt: iso(at - HOUR) }), { atMs: at, existing }));
});

test('groups and class work are read with their rules', () => {
  const grouped = readAssignment(form({ mode: 'group', groups: { formedBy: 'students_approve', min: 2, max: 4 } }), { atMs: at });
  assert.deepEqual({ ...grouped.groups, closeAt: null }, { formedBy: 'students_approve', min: 2, max: 4, closeAt: null });
  assert.throws(() => readAssignment(form({ mode: 'group', groups: { formedBy: 'students', min: 4, max: 2 } }), { atMs: at }), /cannot be smaller/);
  assert.throws(() => readAssignment(form({ mode: 'group', groups: { formedBy: 'students', min: 2, max: 3, closeAt: iso(at + 48 * HOUR) } }), { atMs: at }), /close by the due time/);
  const work = readAssignment(form({ classWork: { latitude: '30.4167', longitude: '77.9667', radiusM: 100, attendance: true } }), { atMs: at });
  assert.deepEqual(work.classWork, { latitude: 30.4167, longitude: 77.9667, radiusM: 100, attendance: true });
  assert.throws(() => readAssignment(form({ classWork: { radiusM: 100 } }), { atMs: at }), /location/);
});

test('where an assignment stands, and when work is late', () => {
  const assignment = { opensAt: new Date(at), dueAt: new Date(at + HOUR), lateMode: 'until', lateUntil: new Date(at + 2 * HOUR) };
  assignment.closesAt = closesAtOf(assignment);
  assert.equal(assignmentState(assignment, at - 1), 'scheduled');
  assert.equal(assignmentState(assignment, at + 10), 'open');
  assert.equal(assignmentState(assignment, at + 90 * 60_000), 'late');
  assert.equal(assignmentState(assignment, at + 3 * HOUR), 'closed');
  const always = { dueAt: new Date(at), lateMode: 'always', closesAt: null };
  assert.equal(assignmentState(always, at + 1000 * HOUR), 'late', 'always taking late work: never closed');
});

test('a group works once it is final: frozen by its admin, approved by the teacher, or made by them', () => {
  const approve = { mode: 'group', dueAt: new Date(at + HOUR), groups: { formedBy: 'students_approve', min: 2, max: 4 } };
  const free = { ...approve, groups: { ...approve.groups, formedBy: 'students' } };
  assert.equal(groupReady(approve, { status: 'forming' }), false);
  assert.equal(groupReady(free, { status: 'forming' }), false, 'no approval needed: still not until it is frozen');
  assert.equal(groupReady(approve, { status: 'pending' }), false, 'frozen, waiting for the teacher');
  assert.equal(groupReady(approve, { status: 'approved' }), true);
  assert.equal(frozenStatus(approve), 'pending', 'where the teacher approves groups, freezing sends it to them');
  assert.equal(frozenStatus(free), 'approved', 'with no approval, freezing makes it final');
  assert.ok(groupFrozen({ status: 'pending' }) && groupFrozen({ status: 'approved' }));
  assert.ok(!groupFrozen({ status: 'forming' }) && !groupFrozen({ status: 'rejected' }), 'turned down: unfrozen, to be changed');
  assert.equal(groupsOpen(approve, at), true);
  assert.equal(groupsOpen(approve, at + 2 * HOUR), false, 'groups close at the due time by default');
  assert.equal(groupEditable(approve, { status: 'pending' }, at), false, 'frozen: no changes');
  assert.equal(groupEditable(approve, { status: 'rejected' }, at), true, 'turned down: changed, then frozen again');
});

test('class work: at the venue, too vague to tell, or clearly away', () => {
  const venue = { latitude: 30.4167, longitude: 77.9667, radiusM: 100 };
  assert.equal(judgeLocation(venue, { latitude: 30.4168, longitude: 77.9667, accuracyMeters: 15 }).result, 'at_venue');
  // About 300 m away, but only known to ±400 m: it may be the room.
  assert.equal(judgeLocation(venue, { latitude: 30.4194, longitude: 77.9667, accuracyMeters: 400 }).result, 'uncertain');
  // About 5.5 km away, ±300 m: clearly not.
  const away = judgeLocation(venue, { latitude: 30.4667, longitude: 77.9667, accuracyMeters: 300 });
  assert.equal(away.result, 'outside');
  assert.ok(away.distanceM > 5000);
  assert.equal(judgeLocation(venue, {}).result, 'none');
});

test('marks given are 0 up to what the assignment is worth', () => {
  assert.equal(readGivenMarks('7.5', 10), 7.5);
  assert.equal(readGivenMarks('', 10), null);
  assert.throws(() => readGivenMarks(11, 10), /from 0 to 10/);
  assert.throws(() => readGivenMarks(-1, 10), /from 0 to 10/);
});
