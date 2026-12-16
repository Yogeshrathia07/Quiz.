import assert from 'node:assert/strict';
import test from 'node:test';
import { quizFileName } from '../src/export/file-names.js';

const at = new Date(2026, 11, 1, 10, 30);

test('a quiz download is named title first, then what it holds, the code and the day', () => {
  assert.equal(quizFileName({ title: 'Data Structures Quiz', code: 'TEST-AB12CD' }, 'results', 'xlsx', at), 'Data Structures Quiz - results - TEST-AB12CD - 2026-12-01.xlsx');
  assert.equal(quizFileName({ title: 'Mid-term', code: 'TEST-X' }, '500123456 responses', 'xlsx', at), 'Mid-term - 500123456 responses - TEST-X - 2026-12-01.xlsx');
  assert.equal(quizFileName({ title: 'Mid-term', code: 'TEST-X' }, 'registrations', 'csv', at), 'Mid-term - registrations - TEST-X - 2026-12-01.csv');
});

test('a title loses what a file name cannot hold, and keeps its own script', () => {
  assert.equal(quizFileName({ title: 'Unit 1/2: "Arrays"?', code: 'T1' }, 'results', 'xlsx', at), 'Unit 1 2 Arrays - results - T1 - 2026-12-01.xlsx');
  assert.equal(quizFileName({ title: 'प्रश्नोत्तरी', code: 'T1' }, 'results', 'xlsx', at), 'प्रश्नोत्तरी - results - T1 - 2026-12-01.xlsx');
  assert.equal(quizFileName({ title: '   ', code: 'T1' }, 'results', 'xlsx', at), 'Quiz - results - T1 - 2026-12-01.xlsx');
  assert.equal(quizFileName({ title: 'x'.repeat(200), code: 'T1' }, 'results', 'xlsx', at).length, 80 + ' - results - T1 - 2026-12-01.xlsx'.length);
});
