import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JOIN_ALPHABET, archivedByExpiry, attendanceShare, cleanFileName, cleanLink, isClassCode, isJoinCode, materialTypeOf, normalizeJoinCode,
  parseMemberList, readExpiry, readShortPercent, settingsOf
} from '../src/domain/classroom.js';
import { classRoster, rosterWithMembers } from '../src/domain/attendance.js';

test('a join code is easy to read out: no 0, O, 1, I or L, typed in any case or spacing', () => {
  for (const confusing of ['0', 'O', '1', 'I', 'L']) assert.ok(!JOIN_ALPHABET.includes(confusing));
  assert.equal(normalizeJoinCode(' ab3-x9k '), 'AB3X9K');
  assert.ok(isJoinCode('AB3X9K'));
  assert.ok(!isJoinCode('AB0X9K'), 'a zero is never in a code');
  assert.ok(!isJoinCode('AB3X9'));
  assert.ok(isClassCode('CLS-AB3X9K'));
  assert.ok(!isClassCode('ATT-AB3X9K'));
});

test('a pasted list is read as college emails and SAP IDs, with anything else handed back', () => {
  const list = parseMemberList('Asha.Verma@stu.upes.ac.in, 590010001\n<rohan@stu.upes.ac.in>; 590010001\tnot-an-id 12345');
  assert.deepEqual(list.emails, ['asha.verma@stu.upes.ac.in', 'rohan@stu.upes.ac.in']);
  assert.deepEqual(list.sapIds, ['590010001'], 'each once');
  assert.deepEqual(list.unreadable, ['not-an-id', '12345']);
  assert.deepEqual(parseMemberList(''), { emails: [], sapIds: [], unreadable: [] });
});

test('a file is the kind it says only when its first bytes agree', () => {
  const pdf = Buffer.from('%PDF-1.7\n...');
  assert.equal(materialTypeOf('application/pdf', 'notes.pdf', pdf), 'application/pdf');
  assert.equal(materialTypeOf('', 'notes.pdf', pdf), 'application/pdf', 'a browser that did not say: its ending');
  assert.equal(materialTypeOf('application/pdf', 'notes.pdf', Buffer.from('<html><script>')), null, 'a page dressed up as a PDF');
  const zip = Buffer.from([0x50, 0x4B, 0x03, 0x04, 0, 0]);
  assert.equal(materialTypeOf('', 'Unit 2.pptx', zip), 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  assert.equal(materialTypeOf('text/plain', 'a.txt', Buffer.from('line one\nline two')), 'text/plain');
  assert.equal(materialTypeOf('text/plain', 'a.txt', Buffer.from([0x41, 0x00, 0x42])), null, 'binary is not text');
  assert.equal(materialTypeOf('text/html', 'page.html', Buffer.from('<html>')), null, 'never a page of the site');
  assert.equal(materialTypeOf('image/svg+xml', 'logo.svg', Buffer.from('<svg/>')), null, 'nor an SVG');
  assert.equal(materialTypeOf('application/pdf', 'empty.pdf', Buffer.alloc(0)), null);
});

test('a file name keeps its ending and loses folders and unsafe characters', () => {
  assert.equal(cleanFileName('C:\\Users\\me\\Unit 2: Trees?.pdf'), 'Unit 2 Trees.pdf');
  assert.equal(cleanFileName('../../etc/passwd'), 'passwd');
  assert.equal(cleanFileName('...hidden'), 'hidden');
  assert.equal(cleanFileName(''), 'file');
  const long = cleanFileName(`${'a'.repeat(200)}.docx`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.docx'));
});

test('a shared link is a web address, never script', () => {
  assert.equal(cleanLink('https://developer.mozilla.org/en-US/docs/Web'), 'https://developer.mozilla.org/en-US/docs/Web');
  assert.equal(cleanLink('example.com/notes'), 'https://example.com/notes', 'a bare address becomes https');
  assert.equal(cleanLink('javascript:alert(1)'), null);
  assert.equal(cleanLink('file:///C:/notes.pdf'), null);
  assert.equal(cleanLink('data:text/html,<script>'), null);
  assert.equal(cleanLink('http://localhost'), null, 'a real site');
  assert.equal(cleanLink(''), null);
});

const session = (marks) => ({ marks });
test("a student's attendance share counts present and pending marks, never a removed one", () => {
  const sessions = [
    session([{ email: 'a@stu.upes.ac.in', status: 'present' }]),
    session([{ email: 'A@stu.upes.ac.in', status: 'pending' }]),
    session([{ email: 'a@stu.upes.ac.in', status: 'rejected' }]),
    session([{ email: 'b@stu.upes.ac.in', status: 'present' }]),
    session([{ email: 'a@stu.upes.ac.in', isGuest: true, status: 'present' }])
  ];
  assert.deepEqual(attendanceShare(sessions, 'a@stu.upes.ac.in'), { total: 5, present: 2, percent: 40 });
  assert.deepEqual(attendanceShare([], 'a@stu.upes.ac.in'), { total: 0, present: 0, percent: null });
});

test('a session still open counts only once the student has marked it', () => {
  const open = (marks) => ({ rounds: [{ number: 1, closedAt: null }], marks });
  const closed = { rounds: [{ number: 1, closedAt: '2026-11-01T05:00:00Z' }], marks: [] };
  assert.deepEqual(attendanceShare([closed, open([])], 'a@stu.upes.ac.in'), { total: 1, present: 0, percent: 0 }, 'not absent while it is open');
  assert.deepEqual(attendanceShare([closed, open([{ email: 'a@stu.upes.ac.in', status: 'pending' }])], 'a@stu.upes.ac.in'), { total: 2, present: 1, percent: 50 });
});

test('an expiry is a moment still to come, at most ten years ahead, or none', () => {
  const at = Date.parse('2026-11-05T10:00:00Z');
  assert.equal(readExpiry(null, at), null);
  assert.equal(readExpiry('', at), null);
  assert.equal(readExpiry('2027-05-05T18:29:59.000Z', at).toISOString(), '2027-05-05T18:29:59.000Z');
  assert.ok(readExpiry('2036-11-05T18:29:59.000Z', at), 'the last day of ten years counts');
  for (const wrong of ['2026-11-05T09:59:59Z', '2037-01-01T00:00:00Z', 'soon', {}, [], true, undefined]) {
    assert.equal(readExpiry(wrong, at), undefined, String(wrong));
  }
});

test('a class kept after expiring leaves the archive only if its expiry put it there', () => {
  const at = '2027-05-05T18:30:00Z';
  assert.equal(archivedByExpiry({ expiredAt: at, archivedAt: at }), true);
  assert.equal(archivedByExpiry({ expiredAt: at, archivedAt: '2027-04-01T00:00:00Z' }), false, 'archived by its teacher before');
  assert.equal(archivedByExpiry({ expiredAt: null, archivedAt: at }), false);
  assert.equal(archivedByExpiry({}), false);
});

test("a class's settings are as a new class has them until the teacher changes one", () => {
  assert.deepEqual(settingsOf({}), { joinOpen: true, autoApprove: true, quizAutoApprove: true, materialsOpen: true, shortPercent: 75 });
  assert.deepEqual(settingsOf({ joinOpen: false, quizAutoApprove: false, materialsOpen: false, shortPercent: 80 }),
    { joinOpen: false, autoApprove: true, quizAutoApprove: false, materialsOpen: false, shortPercent: 80 });
  assert.equal(readShortPercent('70'), 70);
  for (const wrong of [49, 101, 72.5, 'abc', null]) assert.equal(readShortPercent(wrong), null, String(wrong));
});

test("a classroom's register is everyone in it, seen in a session or not", () => {
  const roster = classRoster([{ createdAt: '2026-11-01T04:00:00Z', marks: [
    { email: 'seen@stu.upes.ac.in', name: 'Seen Student', sapId: null, status: 'present' },
    { isGuest: true, name: 'A Guest', sapId: '590099999', status: 'present' }
  ] }]);
  const merged = rosterWithMembers(roster, [
    { email: 'seen@stu.upes.ac.in', name: 'Seen Student', sapId: '590010001' },
    { email: 'never@stu.upes.ac.in', name: 'Never Came', sapId: '590010002' }
  ]);
  assert.equal(merged.sessionCount, 1);
  const byKey = new Map(merged.people.map((person) => [person.key, person]));
  assert.equal(byKey.get('email:seen@stu.upes.ac.in').seen, 1);
  assert.equal(byKey.get('email:seen@stu.upes.ac.in').sapId, '590010001', 'the classroom fills in the SAP ID');
  assert.deepEqual({ ...byKey.get('email:never@stu.upes.ac.in') }, {
    key: 'email:never@stu.upes.ac.in', name: 'Never Came', sapId: '590010002', email: 'never@stu.upes.ac.in', isGuest: false, seen: 0, lastSeenAt: null
  });
  assert.ok(byKey.has('guest-sap:590099999'), 'a guest seen before stays on it');
});
