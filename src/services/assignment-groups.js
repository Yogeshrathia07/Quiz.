import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import { assignmentGroups, assignments, groupMembers, groupRequests, submissionFiles, submissions } from '../db/index.js';
import { PublicTestError } from '../lib/errors.js';
import { randomId } from '../lib/crypto.js';
import { iso, now } from '../lib/time.js';
import { normalizeEmail } from '../auth/portal-auth.js';
import { removeFromBucket } from '../lib/upload-stream.js';
import { oneLine } from '../domain/rich-text.js';
import { frozenStatus, groupEditable, groupFrozen, groupsCloseAtMs, groupsOpen, readFeedback } from '../domain/assignment.js';
import {
  groupKey, groupOfStudent, groupWithMembers, identities, isDuplicateKey, isReady, personOf, requireAdmitted, requireOwnedAssignment, rosterOf
} from './assignment-access.js';
import { assignmentForStudent } from './assignment-service.js';

/*
 * Groups for one assignment. A group is one document with its size; each
 * person in it is a document of their own in groupMembers, whose unique
 * index (one per student per assignment) is what keeps anyone from being in
 * two groups - however many requests arrive at once. The size is checked and
 * counted in the same update that lets someone in, so a group never grows
 * past its largest size; a join refused by the index gives its place back.
 *
 * A student creates a group and is its admin (`leaderEmail`: the one who
 * hands in). Others ask to join (groupRequests: one request per student per
 * assignment, unique) and the admin accepts or declines; the admin can also
 * add a classmate directly, remove one, close entry and open it again, hide
 * who is in it from those looking for a group, and freeze it once complete.
 * Frozen (waiting for the teacher, or final) nobody joins, leaves, is added
 * or removed - only the teacher can unfreeze it.
 */

const NAME_MIN = 2;
const NAME_MAX = 60;
const DESCRIPTION_MAX = 200;
/** At most this many students offered when a group admin looks for someone to add. */
const CANDIDATES_MAX = 20;

const readName = (value, fallback = null) => {
  const name = oneLine(value || '').trim().slice(0, NAME_MAX);
  if (!name) {
    if (fallback) return fallback;
    throw new PublicTestError(400, 'Give your group a name.');
  }
  if (name.length < NAME_MIN) throw new PublicTestError(400, `A group's name needs at least ${NAME_MIN} characters.`);
  return name;
};
const readDescription = (value) => oneLine(value || '').trim().slice(0, DESCRIPTION_MAX);

function requireGroups(assignment) {
  if (assignment.mode !== 'group') throw new PublicTestError(400, 'This assignment is not done in groups.');
}

function requireStudentGroups(assignment) {
  requireGroups(assignment);
  if (assignment.groups.formedBy === 'teacher') throw new PublicTestError(403, 'Your teacher makes the groups for this assignment.');
  if (!groupsOpen(assignment)) throw new PublicTestError(403, 'Groups are closed for this assignment. Ask your teacher to change yours.');
}

async function newGroup(assignment, { name, description = '', leaderEmail, status, createdBy, membersVisible = true }) {
  const at = now();
  const group = {
    id: randomId(9),
    assignmentCode: assignment.code,
    name,
    description,
    leaderEmail,
    status,
    createdBy,
    size: 0,
    entryOpen: true,
    membersVisible,
    note: '',
    requestedAt: null,
    reviewedAt: null,
    frozenAt: status === 'approved' ? at : null,
    createdAt: at,
    updatedAt: at
  };
  await assignmentGroups().insertOne(group);
  return group;
}

/**
 * One more person in a group: its place taken first (refused when full,
 * unless the teacher is the one adding), then their own document - refused
 * by the database when they are already in a group, which gives the place
 * back. Returns whether they are in. Any request of theirs to join a group
 * is done with.
 */
async function addMember(assignment, group, person, { addedBy, enforceMax }) {
  const room = await assignmentGroups().updateOne(
    { id: group.id, ...(enforceMax ? { size: { $lt: assignment.groups.max } } : {}) },
    { $inc: { size: 1 }, $set: { updatedAt: now() } }
  );
  if (!room.modifiedCount) return { ok: false, reason: 'full' };
  try {
    await groupMembers().insertOne({
      assignmentCode: assignment.code, groupId: group.id, email: person.email, name: person.name, sapId: person.sapId || null, addedBy, joinedAt: now()
    });
  } catch (error) {
    await assignmentGroups().updateOne({ id: group.id }, { $inc: { size: -1 } });
    if (isDuplicateKey(error)) return { ok: false, reason: 'taken' };
    throw error;
  }
  await groupRequests().deleteOne({ assignmentCode: assignment.code, email: person.email });
  return { ok: true };
}

/** Removes a whole group: its people, requests to join it, and work it had not handed in (handed-in work stays, for its marks). */
async function removeGroup(assignment, groupId) {
  const submission = await submissions().findOne({ assignmentCode: assignment.code, ownerKey: groupKey(groupId) });
  if (submission && submission.status === 'draft') {
    for (const file of submission.files || []) await removeFromBucket(submissionFiles(), new ObjectId(file.id));
    await submissions().deleteOne({ id: submission.id, status: 'draft' });
  }
  await groupRequests().deleteMany({ assignmentCode: assignment.code, groupId });
  await groupMembers().deleteMany({ assignmentCode: assignment.code, groupId });
  await assignmentGroups().deleteOne({ assignmentCode: assignment.code, id: groupId });
}

/**
 * Someone leaves a group (or is taken out). The admin leaving hands the
 * group to whoever joined next; the last one leaving ends it.
 */
async function dropMember(assignment, groupId, email) {
  const removed = await groupMembers().deleteOne({ assignmentCode: assignment.code, groupId, email });
  if (!removed.deletedCount) return false;
  await assignmentGroups().updateOne({ id: groupId }, { $inc: { size: -1 }, $set: { updatedAt: now() } });
  const rest = await groupMembers().find({ groupId }).sort({ joinedAt: 1, _id: 1 }).limit(1).toArray();
  if (!rest.length) {
    await removeGroup(assignment, groupId);
    return true;
  }
  await assignmentGroups().updateOne({ id: groupId, leaderEmail: email }, { $set: { leaderEmail: rest[0].email } });
  await submissions().updateOne({ assignmentCode: assignment.code, ownerKey: groupKey(groupId) }, { $pull: { done: email } });
  return true;
}

/* -------------------------------------------------------------- students */

/** A student creates a group - its admin - with a name, a short description, and whether those looking for a group see who is in it. */
export async function createGroup(req, code, raw = {}) {
  const { assignment, email } = await requireAdmitted(req, code);
  requireStudentGroups(assignment);
  if (await groupOfStudent(assignment, email)) throw new PublicTestError(409, 'You are already in a group. Leave it first to create another.');
  const person = await personOf(req);
  const group = await newGroup(assignment, {
    name: readName(raw.name), description: readDescription(raw.description), leaderEmail: email, status: 'forming', createdBy: 'student',
    membersVisible: raw.membersVisible !== false
  });
  const joined = await addMember(assignment, group, person, { addedBy: 'self', enforceMax: false });
  if (!joined.ok) {
    await assignmentGroups().deleteOne({ id: group.id });
    throw new PublicTestError(409, 'You are already in a group. Leave it first to create another.');
  }
  return assignmentForStudent(req, assignment.code);
}

/**
 * The groups of an assignment, for a student choosing one to join: each with
 * its name, description, places taken, whether it takes requests - and who
 * is in it, unless its admin hid that (its members always see each other).
 */
export async function groupsForStudent(req, code) {
  const { assignment, email } = await requireAdmitted(req, code);
  requireGroups(assignment);
  const [groups, members, request] = await Promise.all([
    assignmentGroups().find({ assignmentCode: assignment.code }).sort({ createdAt: 1 }).limit(500).toArray(),
    groupMembers().find({ assignmentCode: assignment.code }).sort({ joinedAt: 1, _id: 1 }).project({ groupId: 1, email: 1, name: 1 }).toArray(),
    groupRequests().findOne({ assignmentCode: assignment.code, email })
  ]);
  const open = groupsOpen(assignment);
  const mine = members.find((member) => member.email === email)?.groupId || null;
  return {
    groups: groups.map((group) => {
      const own = members.filter((member) => member.groupId === group.id);
      const frozen = groupFrozen(group);
      const full = own.length >= assignment.groups.max;
      return {
        id: group.id,
        name: group.name,
        description: group.description || '',
        size: own.length,
        max: assignment.groups.max,
        entryOpen: group.entryOpen !== false,
        frozen,
        full,
        joinable: open && assignment.groups.formedBy !== 'teacher' && !frozen && !full && group.entryOpen !== false && !mine,
        members: group.membersVisible !== false || group.id === mine ? own.map((member) => member.name) : null,
        requested: request?.status === 'pending' && request.groupId === group.id
      };
    }),
    request: requestView(request, groups)
  };
}

/** A student's request to join a group, as they see it: where it went and whether it is still waiting. */
function requestView(request, groups) {
  if (!request) return null;
  const group = groups.find((entry) => entry.id === request.groupId);
  return { groupId: request.groupId, groupName: group?.name || request.groupName || 'a group', status: request.status, at: iso(request.decidedAt || request.requestedAt) };
}

/** A student asks to join a group: its admin accepts or declines. One request at a time - asking another group withdraws the last. */
export async function askToJoin(req, code, raw = {}) {
  const { assignment, email } = await requireAdmitted(req, code);
  requireStudentGroups(assignment);
  if (await groupOfStudent(assignment, email)) throw new PublicTestError(409, 'You are already in a group. Leave it first to join another.');
  const entry = await groupWithMembers(assignment, String(raw.groupId || ''));
  if (!entry) throw new PublicTestError(404, 'This group no longer exists.');
  if (groupFrozen(entry.group)) throw new PublicTestError(409, 'This group is frozen: nobody can join it now.');
  if (entry.group.entryOpen === false) throw new PublicTestError(409, 'This group is not taking requests to join.');
  if (entry.size >= assignment.groups.max) throw new PublicTestError(409, `This group is full: at most ${assignment.groups.max} people.`);
  const person = await personOf(req);
  await groupRequests().updateOne(
    { assignmentCode: assignment.code, email },
    { $set: { groupId: entry.group.id, groupName: entry.group.name, name: person.name, sapId: person.sapId || null, status: 'pending', requestedAt: now(), decidedAt: null } },
    { upsert: true }
  );
  return assignmentForStudent(req, assignment.code);
}

/** A student takes back their request to join (or puts away a declined one). */
export async function cancelJoinRequest(req, code) {
  const { assignment, email } = await requireAdmitted(req, code);
  await groupRequests().deleteOne({ assignmentCode: assignment.code, email });
  return assignmentForStudent(req, assignment.code);
}

/** The student's group, while it may still change: forming (or turned down), groups open, nothing handed in. */
async function myEditableGroup(req, code) {
  const { assignment, email } = await requireAdmitted(req, code);
  requireStudentGroups(assignment);
  const entry = await groupOfStudent(assignment, email);
  if (!entry) throw new PublicTestError(404, 'You are not in a group.');
  if (!groupEditable(assignment, entry.group)) {
    throw new PublicTestError(409, entry.group.status === 'pending'
      ? 'Your group is frozen and waiting for your teacher. Ask them for any change.'
      : 'Your group is frozen. Ask your teacher for any change.');
  }
  const handedIn = await submissions().findOne({ assignmentCode: assignment.code, ownerKey: groupKey(entry.group.id), status: { $ne: 'draft' } }, { projection: { _id: 1 } });
  if (handedIn) throw new PublicTestError(409, 'Your group has handed in. Ask your teacher for any change.');
  return { assignment, email, entry };
}

/** The same, for its admin only. */
async function myGroupAsAdmin(req, code) {
  const mine = await myEditableGroup(req, code);
  if (mine.entry.group.leaderEmail !== mine.email) throw new PublicTestError(403, 'Only your group admin can do this.');
  return mine;
}

export async function leaveGroup(req, code) {
  const { assignment, email, entry } = await myEditableGroup(req, code);
  await dropMember(assignment, entry.group.id, email);
  return assignmentForStudent(req, assignment.code);
}

/**
 * The admin changes the group: its name and description, whether it takes
 * requests to join, whether those looking for a group see who is in it - or
 * takes someone out.
 */
export async function changeMyGroup(req, code, raw = {}) {
  const { assignment, email, entry } = await myGroupAsAdmin(req, code);
  if (raw.remove) {
    const who = normalizeEmail(raw.remove);
    if (who === email) throw new PublicTestError(400, 'To leave the group yourself, use Leave group.');
    if (!entry.members.some((member) => member.email === who)) throw new PublicTestError(404, 'That person is not in your group.');
    await dropMember(assignment, entry.group.id, who);
  }
  const set = {};
  if (raw.name !== undefined) set.name = readName(raw.name, entry.group.name);
  if (raw.description !== undefined) set.description = readDescription(raw.description);
  if (raw.entryOpen !== undefined) set.entryOpen = raw.entryOpen !== false;
  if (raw.membersVisible !== undefined) set.membersVisible = raw.membersVisible !== false;
  if (Object.keys(set).length) await assignmentGroups().updateOne({ id: entry.group.id }, { $set: { ...set, updatedAt: now() } });
  return assignmentForStudent(req, assignment.code);
}

/** The admin accepts or declines a request to join - accepting is refused once the group is full. */
export async function decideJoinRequest(req, code, raw = {}) {
  const { assignment, entry } = await myGroupAsAdmin(req, code);
  if (!['accept', 'decline'].includes(raw.action)) throw new PublicTestError(400, 'Choose accept or decline.');
  const who = normalizeEmail(raw.email);
  const request = await groupRequests().findOne({ assignmentCode: assignment.code, email: who, groupId: entry.group.id, status: 'pending' });
  if (!request) throw new PublicTestError(404, 'This request is no longer waiting.');
  if (raw.action === 'decline') {
    await groupRequests().updateOne({ _id: request._id, status: 'pending' }, { $set: { status: 'declined', decidedAt: now() } });
    return assignmentForStudent(req, assignment.code);
  }
  const roster = await rosterOf(assignment);
  if (!roster.has(who)) {
    await groupRequests().deleteOne({ _id: request._id });
    throw new PublicTestError(409, `${request.name} is no longer in this assignment.`);
  }
  const joined = await addMember(assignment, entry.group, { email: who, name: request.name || roster.get(who).name, sapId: request.sapId || roster.get(who).sapId }, { addedBy: 'request', enforceMax: true });
  if (!joined.ok) {
    if (joined.reason === 'taken') await groupRequests().deleteOne({ _id: request._id });
    throw new PublicTestError(409, joined.reason === 'full' ? `Your group is full: at most ${assignment.groups.max} people.` : `${request.name} is already in another group.`);
  }
  return assignmentForStudent(req, assignment.code);
}

/** Classmates the admin may add: in this assignment, in no group, whose name, email or SAP ID has what was typed. */
export async function groupCandidates(req, code, rawQuery) {
  const { assignment, entry } = await myGroupAsAdmin(req, code);
  const text = String(rawQuery ?? '').trim().toLowerCase().slice(0, 80);
  const [roster, grouped, requests] = await Promise.all([
    rosterOf(assignment),
    groupMembers().find({ assignmentCode: assignment.code }).project({ _id: 0, email: 1 }).toArray(),
    groupRequests().find({ assignmentCode: assignment.code, groupId: entry.group.id, status: 'pending' }).project({ _id: 0, email: 1 }).toArray()
  ]);
  const taken = new Set(grouped.map((member) => member.email));
  const asking = new Set(requests.map((request) => request.email));
  const students = [...roster.values()]
    .filter((person) => !taken.has(person.email))
    .filter((person) => !text || [person.name, person.email, person.sapId].some((value) => String(value || '').toLowerCase().includes(text)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }))
    .slice(0, CANDIDATES_MAX)
    .map(({ email, name, sapId }) => ({ email, name, sapId: sapId || null, asked: asking.has(email) }));
  return { students };
}

/** The admin adds a classmate directly - even with entry closed, never past the largest size or once frozen. */
export async function addToMyGroup(req, code, raw = {}) {
  const { assignment, entry } = await myGroupAsAdmin(req, code);
  const who = normalizeEmail(raw.email);
  const roster = await rosterOf(assignment);
  if (!who || !roster.has(who)) throw new PublicTestError(404, 'That student is not in this assignment.');
  const names = await identities([who]);
  const person = { email: who, name: roster.get(who).name || names.get(who)?.name, sapId: roster.get(who).sapId || names.get(who)?.sapId || null };
  const joined = await addMember(assignment, entry.group, person, { addedBy: 'admin', enforceMax: true });
  if (!joined.ok) throw new PublicTestError(409, joined.reason === 'full' ? `Your group is full: at most ${assignment.groups.max} people.` : `${person.name} is already in a group.`);
  return assignmentForStudent(req, assignment.code);
}

/** Requests still waiting on a group that can no longer take anyone: declined, so those who asked look elsewhere. */
const declineWaiting = (assignmentCode, groupId) => groupRequests().updateMany(
  { assignmentCode, ...(groupId ? { groupId } : {}), status: 'pending' }, { $set: { status: 'declined', decidedAt: now() } }
);

/**
 * The admin freezes the group once it is complete (at least the smallest
 * size): final at once, or - where the teacher approves groups - sent to
 * them. Nobody joins, leaves, is added or removed after this.
 */
export async function freezeMyGroup(req, code) {
  const { assignment, entry } = await myGroupAsAdmin(req, code);
  if (entry.size < assignment.groups.min) throw new PublicTestError(409, `Your group needs at least ${assignment.groups.min} people before it is frozen.`);
  const status = frozenStatus(assignment);
  const at = now();
  await assignmentGroups().updateOne(
    { id: entry.group.id, status: { $in: ['forming', 'rejected'] } },
    { $set: { status, frozenAt: at, requestedAt: status === 'pending' ? at : entry.group.requestedAt || null, note: '', updatedAt: at } }
  );
  await declineWaiting(assignment.code, entry.group.id);
  return assignmentForStudent(req, assignment.code);
}

/** The admin deletes the group before it is frozen: everyone in it is free to join another. */
export async function deleteMyGroup(req, code) {
  const { assignment, entry } = await myGroupAsAdmin(req, code);
  await declineWaiting(assignment.code, entry.group.id);
  await removeGroup(assignment, entry.group.id);
  return assignmentForStudent(req, assignment.code);
}

/**
 * When groups close, every group still forming that is big enough freezes
 * by itself (sent to the teacher where they approve groups); one too small
 * stays for the teacher to sort out. Requests nobody answered are declined.
 * Run by the scheduler; `groupsSweptAt` marks an assignment done.
 */
export async function freezeGroupsWhenClosed(atMs = Date.now()) {
  const at = new Date(atMs);
  const candidates = await assignments().find({
    mode: 'group', groupsSweptAt: null, 'groups.formedBy': { $ne: 'teacher' },
    $or: [{ 'groups.closeAt': { $lte: at } }, { 'groups.closeAt': null, dueAt: { $lte: at } }]
  }).project({ code: 1, dueAt: 1, groups: 1 }).limit(100).toArray();
  let frozen = 0;
  for (const assignment of candidates) {
    if (groupsCloseAtMs(assignment) > atMs) continue;
    const status = frozenStatus(assignment);
    const result = await assignmentGroups().updateMany(
      { assignmentCode: assignment.code, status: { $in: ['forming', 'rejected'] }, size: { $gte: assignment.groups.min } },
      { $set: { status, frozenAt: at, requestedAt: status === 'pending' ? at : null, updatedAt: at } }
    );
    frozen += result.modifiedCount;
    await declineWaiting(assignment.code);
    await assignments().updateOne({ code: assignment.code, groupsSweptAt: null }, { $set: { groupsSweptAt: at } });
  }
  return frozen;
}

/* -------------------------------------------------------------- teacher */

/** Every group with its people and where its work stands, and everyone not in a group yet. */
export async function groupsForTeacher(req, code) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const [groups, members, work, roster, requests] = await Promise.all([
    assignmentGroups().find({ assignmentCode: assignment.code }).sort({ createdAt: 1 }).toArray(),
    groupMembers().find({ assignmentCode: assignment.code }).sort({ joinedAt: 1, _id: 1 }).toArray(),
    submissions().find({ assignmentCode: assignment.code, groupId: { $ne: null } }).project({ groupId: 1, status: 1, files: 1, done: 1, id: 1 }).toArray(),
    rosterOf(assignment),
    groupRequests().find({ assignmentCode: assignment.code, status: 'pending' }).project({ _id: 0, groupId: 1 }).toArray()
  ]);
  const grouped = new Set(members.map((member) => member.email));
  return {
    groups: groups.map((group) => {
      const own = members.filter((member) => member.groupId === group.id);
      const submission = work.find((entry) => entry.groupId === group.id);
      return {
        id: group.id,
        name: group.name,
        description: group.description || '',
        status: group.status,
        frozen: groupFrozen(group),
        entryOpen: group.entryOpen !== false,
        asking: requests.filter((request) => request.groupId === group.id).length,
        createdBy: group.createdBy,
        note: group.note || '',
        leaderEmail: group.leaderEmail,
        ready: isReady(assignment, { group, size: own.length }),
        requestedAt: iso(group.requestedAt),
        members: own.map((member) => ({ email: member.email, name: member.name, sapId: member.sapId, addedBy: member.addedBy, done: (submission?.done || []).includes(member.email) })),
        work: submission ? { id: submission.id, status: submission.status, files: (submission.files || []).length } : null
      };
    }),
    ungrouped: [...roster.values()].filter((person) => !grouped.has(person.email)).map(({ email, name, sapId }) => ({ email, name, sapId })),
    rules: { formedBy: assignment.groups.formedBy, min: assignment.groups.min, max: assignment.groups.max }
  };
}

/** The people a teacher named, as they may be put in a group: in the roster, by email. */
async function peopleFrom(assignment, emails) {
  const wanted = [...new Set((Array.isArray(emails) ? emails : []).map(normalizeEmail).filter(Boolean))].slice(0, 100);
  const roster = await rosterOf(assignment);
  const unknown = wanted.filter((email) => !roster.has(email));
  if (unknown.length) throw new PublicTestError(400, `Not in this assignment: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}`);
  const names = await identities(wanted);
  return wanted.map((email) => ({ email, name: roster.get(email).name || names.get(email)?.name, sapId: roster.get(email).sapId || names.get(email)?.sapId || null }));
}

/** The teacher makes a group - final at once - with the students they chose. */
export async function createGroupAsTeacher(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const people = await peopleFrom(assignment, raw.emails);
  if (!people.length) throw new PublicTestError(400, 'Choose at least one student for the group.');
  const count = await assignmentGroups().countDocuments({ assignmentCode: assignment.code });
  const leader = people.find((person) => person.email === normalizeEmail(raw.leaderEmail)) || people[0];
  const group = await newGroup(assignment, { name: readName(raw.name, `Group ${count + 1}`), leaderEmail: leader.email, status: 'approved', createdBy: 'teacher' });
  const taken = [];
  for (const person of people) {
    const joined = await addMember(assignment, group, person, { addedBy: 'teacher', enforceMax: false });
    if (!joined.ok) taken.push(person.name);
  }
  if (taken.length === people.length) {
    await assignmentGroups().deleteOne({ id: group.id });
    throw new PublicTestError(409, 'Everyone you chose is already in a group.');
  }
  if (taken.length && taken.includes(leader.name)) {
    const first = await groupMembers().findOne({ groupId: group.id }, { sort: { joinedAt: 1 } });
    await assignmentGroups().updateOne({ id: group.id }, { $set: { leaderEmail: first.email } });
  }
  return { taken, ...(await groupsForTeacher(req, assignment.code)) };
}

/**
 * The teacher changes a group: its name, its admin, who is in it (adding
 * someone from another group moves them) - frozen or not. The teacher may
 * go past the largest size - they know their class.
 */
export async function updateGroupAsTeacher(req, code, groupId, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const entry = await groupWithMembers(assignment, String(groupId || ''));
  if (!entry) throw new PublicTestError(404, 'This group no longer exists.');
  const set = { updatedAt: now() };
  if (raw.name !== undefined) set.name = readName(raw.name, entry.group.name);
  for (const email of (Array.isArray(raw.remove) ? raw.remove : []).map(normalizeEmail)) {
    if (entry.members.some((member) => member.email === email)) await dropMember(assignment, entry.group.id, email);
  }
  if (Array.isArray(raw.add) && raw.add.length) {
    const people = await peopleFrom(assignment, raw.add);
    for (const person of people) {
      const current = await groupMembers().findOne({ assignmentCode: assignment.code, email: person.email });
      if (current?.groupId === entry.group.id) continue;
      if (current) await dropMember(assignment, current.groupId, person.email);
      if (!(await assignmentGroups().findOne({ id: entry.group.id }, { projection: { _id: 1 } }))) break;
      await addMember(assignment, entry.group, person, { addedBy: 'teacher', enforceMax: false });
    }
  }
  if (raw.leaderEmail !== undefined) {
    const leader = normalizeEmail(raw.leaderEmail);
    if (!(await groupMembers().findOne({ groupId: entry.group.id, email: leader }))) throw new PublicTestError(400, 'The group admin must be in the group.');
    set.leaderEmail = leader;
  }
  await assignmentGroups().updateOne({ id: entry.group.id }, { $set: set });
  return groupsForTeacher(req, assignment.code);
}

/**
 * Approving a group, turning it down with a note for its members (it is
 * unfrozen: they change it and freeze it again), or unfreezing it so its
 * students may change it again.
 */
export async function decideGroup(req, code, groupId, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const actions = {
    approve: { from: ['forming', 'pending', 'rejected'], set: { status: 'approved', note: '', frozenAt: now() } },
    reject: { from: ['forming', 'pending'], set: { status: 'rejected', note: readFeedback(raw.note).slice(0, 500), frozenAt: null } },
    reopen: { from: ['pending', 'approved', 'rejected'], set: { status: 'forming', note: '', frozenAt: null } }
  };
  const action = actions[raw.action];
  if (!action) throw new PublicTestError(400, 'Choose approve, reject or unfreeze.');
  const result = await assignmentGroups().updateOne(
    { assignmentCode: assignment.code, id: String(groupId || ''), status: { $in: action.from } },
    { $set: { ...action.set, reviewedAt: now(), updatedAt: now() } }
  );
  if (!result.matchedCount) throw new PublicTestError(409, 'This group has changed. Look again.');
  return groupsForTeacher(req, assignment.code);
}

/** Approving every group waiting at once. */
export async function approveAllGroups(req, code) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const result = await assignmentGroups().updateMany({ assignmentCode: assignment.code, status: 'pending' }, { $set: { status: 'approved', note: '', reviewedAt: now(), updatedAt: now() } });
  return { approved: result.modifiedCount, ...(await groupsForTeacher(req, assignment.code)) };
}

/** Removing a group: its people are free to join another. Work it handed in stays, with its marks. */
export async function deleteGroupAsTeacher(req, code, groupId) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const group = await assignmentGroups().findOne({ assignmentCode: assignment.code, id: String(groupId || '') });
  if (!group) throw new PublicTestError(404, 'This group no longer exists.');
  await declineWaiting(assignment.code, group.id);
  await removeGroup(assignment, group.id);
  return groupsForTeacher(req, assignment.code);
}

/**
 * Everyone not in a group yet, put into new groups of `size` at random
 * (final): the last few, when they do not fill a group, are spread over
 * the new groups instead of left in a small one of their own.
 */
export async function randomGroups(req, code, raw = {}) {
  const assignment = await requireOwnedAssignment(req, code);
  requireGroups(assignment);
  const size = Number(raw.size);
  if (!Number.isInteger(size) || size < 1 || size > 20) throw new PublicTestError(400, 'Choose a group size from 1 to 20.');
  const { ungrouped } = await groupsForTeacher(req, assignment.code);
  if (!ungrouped.length) throw new PublicTestError(409, 'Everyone is already in a group.');
  const people = [...ungrouped];
  for (let index = people.length - 1; index > 0; index -= 1) {
    const other = crypto.randomInt(index + 1);
    [people[index], people[other]] = [people[other], people[index]];
  }
  const count = Math.max(1, Math.floor(people.length / size));
  const buckets = Array.from({ length: count }, () => []);
  people.forEach((person, index) => buckets[index % count].push(person));
  let made = await assignmentGroups().countDocuments({ assignmentCode: assignment.code });
  for (const bucket of buckets) {
    made += 1;
    const group = await newGroup(assignment, { name: `Group ${made}`, leaderEmail: bucket[0].email, status: 'approved', createdBy: 'teacher' });
    for (const person of bucket) await addMember(assignment, group, person, { addedBy: 'teacher', enforceMax: false });
    const first = await groupMembers().findOne({ groupId: group.id }, { sort: { joinedAt: 1 } });
    if (!first) await assignmentGroups().deleteOne({ id: group.id });
    else if (first.email !== bucket[0].email) await assignmentGroups().updateOne({ id: group.id }, { $set: { leaderEmail: first.email } });
  }
  return { made: buckets.length, ...(await groupsForTeacher(req, assignment.code)) };
}
