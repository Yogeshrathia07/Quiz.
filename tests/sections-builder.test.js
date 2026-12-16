import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  canMoveHeading, emptySections, orderBySections, sectionFlowLine, sectionFlowOf, sectionLine, sectionTimeProblems, sectionsFromTest, sectionsPayload, sectionsProblem,
  withHeadingMoved, withSectionAdded,
  withSectionMoved, withSectionMovedTo, withSectionRemoved, withoutEmptySections
} from '../client/src/lib/sections.js';
import { withRowKeys } from '../client/src/lib/quiz.js';
import { normalizeImport } from '../client/src/screens/creator/import-quiz.js';
import { buildTest } from '../src/domain/test-builder.js';

const q = (prompt, sectionId, type = 'mcq') => ({ prompt, type, options: type === 'short' ? [] : ['A', 'B'], correctOptions: type === 'short' ? [] : ['0'], sectionId });
const defaults = {
  title: '', instructions: '', startMode: 'manual', opensAt: '', endMode: 'duration', endsAt: '', durationMinutes: 30, questionDraw: 'spread', sections: [], sectionsInOrder: false
};

test('Add section: the first one splits the paper; every new section comes with a question of its own', () => {
  const first = withSectionAdded([], [q('One'), q('Two')]);
  assert.deepEqual(first.sections.map((section) => section.name), ['Section A', 'Section B']);
  assert.deepEqual(first.questions.map((question) => question.sectionId), [1, 1, 2], 'Section B is never empty');
  assert.deepEqual(first.sections[0].mix, { mcq: 2, msq: 0, short: 0 });
  assert.deepEqual(first.sections[1].mix, { mcq: 1, msq: 0, short: 0 });
  assert.equal(first.added.sectionId, 2);
  assert.equal(first.added.prompt, '', 'blank, to be written');
  const third = withSectionAdded(first.sections, first.questions);
  assert.equal(third.sections.length, 3);
  assert.equal(third.sections[2].id, 3);
  assert.equal(third.questions.filter((question) => question.sectionId === 3).length, 1);
  assert.equal(sectionsProblem(third.sections, third.questions, false), null, 'no section without a question');
});

test('a heading steps over one question: up takes the last question above, down gives its first away', () => {
  const sections = [{ id: 1, name: 'A', mix: { mcq: 3, msq: 0, short: 0 } }, { id: 2, name: 'B', mix: { mcq: 1, msq: 0, short: 0 } }];
  const questions = [q('A1', 1), q('A2', 1), q('A3', 1), q('B1', 2)];
  const up = withHeadingMoved(sections, questions, 1, -1);
  assert.deepEqual(up.questions.map((question) => `${question.prompt}:${question.sectionId}`), ['A1:1', 'A2:1', 'A3:2', 'B1:2']);
  assert.equal(up.sections[0].mix.mcq, 2, 'A gives its count down with the question');
  assert.equal(up.sections[1].mix.mcq, 2, 'B, giving all of its questions, now gives this one too');
  const down = withHeadingMoved(up.sections, up.questions, 1, 1);
  assert.deepEqual(down.questions.map((question) => `${question.prompt}:${question.sectionId}`), ['A1:1', 'A2:1', 'A3:1', 'B1:2']);
});

test('a heading may leave a section empty; the first section has no heading to move', () => {
  const sections = [{ id: 1, name: 'A', mix: { mcq: 1 } }, { id: 2, name: 'B', mix: { mcq: 2 } }];
  const questions = [q('A1', 1), q('B1', 2), q('B2', 2)];
  assert.equal(canMoveHeading(sections, questions, 1, -1), true, 'A may be left empty while the quiz is written');
  const emptied = withHeadingMoved(sections, questions, 1, -1);
  assert.deepEqual(emptySections(emptied.sections, emptied.questions).map((section) => section.name), ['A']);
  assert.deepEqual(withoutEmptySections(emptied.sections, emptied.questions).map((section) => section.name), ['B']);
  assert.equal(canMoveHeading(sections, questions, 0, -1), false);
  assert.equal(canMoveHeading(sections, questions, 0, 1), false);
  assert.equal(canMoveHeading(sections, [q('A1', 1)], 1, 1), false, 'nothing in B to step over');
});

test('clock times that clash are each said, in words', () => {
  const at = (minutes) => new Date(Date.parse('2030-01-01T10:00:00Z') + minutes * 60_000).toISOString();
  const now = Date.parse('2030-01-01T09:00:00Z');
  const clock = (id, name, from, to) => ({ id, name, timeMode: 'clock', startsAt: from === null ? '' : at(from), endsAt: to === null ? '' : at(to) });
  const problems = sectionTimeProblems([
    clock(1, 'A', 0, 30),
    clock(2, 'B', 20, 60),
    clock(3, 'C', 90, 80),
    clock(4, 'D', null, 120),
    clock(5, 'E', 130, 200)
  ], true, { nowMs: now, testEndMs: Date.parse(at(150)) });
  assert.equal(problems.has(1), false);
  assert.match(problems.get(2), /before A ends/);
  assert.match(problems.get(3), /ends .* before it opens/);
  assert.match(problems.get(4), /Choose when it opens and when it ends/);
  assert.match(problems.get(5), /after the test ends/);
  assert.match(sectionTimeProblems([clock(1, 'A', 0, 30)], true, { nowMs: Date.parse(at(40)) }).get(1), /already passed/);
  assert.equal(sectionTimeProblems([clock(1, 'A', 0, 30)], true, { nowMs: Date.parse(at(40)), checkPast: false }).size, 0, 'a running test');
  assert.equal(sectionTimeProblems([clock(2, 'B', 20, 10)], false).size, 0, 'no times used when not one at a time');
});

test('a whole section moves above or below any other, its questions with it', () => {
  const sections = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }];
  const questions = [q('A1', 1), q('B1', 2), q('C1', 3), q('C2', 3)];
  const top = withSectionMovedTo(sections, questions, 2, 0);
  assert.deepEqual(top.sections.map((section) => section.name), ['C', 'A', 'B']);
  assert.deepEqual(top.questions.map((question) => question.prompt), ['C1', 'C2', 'A1', 'B1']);
  const bottom = withSectionMovedTo(sections, questions, 0, 2);
  assert.deepEqual(bottom.sections.map((section) => section.name), ['B', 'C', 'A']);
});

test('every question in the list has its own row key, kept through moves', () => {
  const keyed = withRowKeys([q('One', 1), q('Two', 2)]);
  assert.ok(keyed.every((question) => question.key));
  assert.notEqual(keyed[0].key, keyed[1].key);
  const moved = withSectionMovedTo([{ id: 1 }, { id: 2 }], keyed, 1, 0);
  assert.deepEqual(moved.questions.map((question) => question.key), [keyed[1].key, keyed[0].key]);
});

test('Remove section: its questions and counts join the one before; the last one leaves one paper', () => {
  const sections = [{ id: 1, name: 'A', mix: { mcq: 1 } }, { id: 2, name: 'B', mix: { mcq: 1 } }];
  const questions = [q('One', 1), q('Two', 2)];
  const removed = withSectionRemoved(sections, questions, 1);
  assert.equal(removed.moved, 1);
  assert.equal(removed.home.name, 'A');
  assert.deepEqual(removed.questions.map((question) => question.sectionId), [1, 1]);
  assert.equal(removed.sections[0].mix.mcq, 2);
  const none = withSectionRemoved(removed.sections, removed.questions, 0);
  assert.deepEqual(none.sections, []);
  assert.ok(none.questions.every((question) => question.sectionId === undefined));
  assert.equal(none.mix.mcq, 2, 'the counts carry over to the one paper');
});

test('Move section: the list follows, so questions number down the page', () => {
  const sections = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }];
  const moved = withSectionMoved(sections, [q('A1', 1), q('B1', 2), q('A2', 1)], 1, -1);
  assert.deepEqual(moved.sections.map((section) => section.id), [2, 1]);
  assert.deepEqual(moved.questions.map((question) => question.prompt), ['B1', 'A1', 'A2']);
  assert.deepEqual(orderBySections([q('x', 9), q('a', 1)], sections).map((question) => question.prompt), ['a', 'x'], 'one outside any section goes last');
});

test('a section heading says what it holds', () => {
  const section = { id: 1, mix: { mcq: 2 }, answerLimit: 1, timeMode: 'minutes', minutes: 15 };
  assert.equal(sectionLine(section, [q('a', 1), q('b', 1), q('c', 1)], true), '3 questions · 2 per student · answer any 1 · 15 min');
  assert.equal(sectionLine(section, [], true), 'No questions yet');
});

test('the JSON import: sections with their own questions, counts, answer any and time', () => {
  const imported = normalizeImport({
    title: 'Sectioned',
    sectionsInOrder: true,
    strictTiming: true,
    sections: [
      { name: 'Part A', minutes: 20, questionMix: { mcq: 1 }, answerAny: 1, questions: [{ prompt: 'One?', type: 'mcq', options: ['a', 'b'], correctOptions: [0] }, { prompt: 'Two?', type: 'mcq', options: ['a', 'b'], correctOptions: [1] }] },
      { name: 'Part B', startsAt: '2030-01-01T10:30:00Z', endsAt: '2030-01-01T11:00:00Z', questions: [{ prompt: 'Explain.', type: 'short' }] }
    ]
  }, defaults);
  assert.deepEqual(imported.questions.map((question) => question.sectionId), [1, 1, 2]);
  const [a, b] = imported.details.sections;
  assert.deepEqual([a.name, a.mix.mcq, a.answerLimit, a.timeMode, a.minutes], ['Part A', 1, '', 'minutes', 20], 'any 1 of 1 is no limit');
  assert.deepEqual([b.timeMode, b.mix.short], ['clock', 1]);
  assert.equal(imported.details.sectionsInOrder, true);
  assert.equal(imported.details.strictTiming, false, 'no per-question timers with sections');
  assert.deepEqual(imported.questionMix, { mcq: 1, msq: 0, short: 1 });
  assert.throws(() => normalizeImport({ questions: [{ prompt: 'One?', type: 'short' }], sections: [{ questions: [{ prompt: 'Two?', type: 'short' }] }] }, defaults), /inside its section/);
  assert.throws(() => normalizeImport({ sections: [{ name: 'Empty', questions: [] }] }, defaults), /Empty has no questions/);
});

test('the template imports, and the server takes what it becomes', () => {
  const template = JSON.parse(readFileSync(new URL('../public/quiz-template.json', import.meta.url), 'utf8'));
  const imported = normalizeImport(template, defaults);
  const { sections, sectionsInOrder } = imported.details;
  assert.equal(sections.length, 2);
  assert.equal(sectionsProblem(sections, imported.questions, sectionsInOrder), null);
  const built = buildTest({
    title: imported.details.title,
    endMode: 'manual',
    sections: sectionsPayload(sections, sectionsInOrder),
    sectionsInOrder,
    sectionFlow: imported.details.sectionFlow,
    questions: imported.questions
  });
  assert.equal(built.sectionFlow, 'forward', 'the template is forward only inside its sections');
  assert.deepEqual(built.sections.map((section) => section.flow), [null, 'free'], 'Part B lets students go back');
  assert.deepEqual(built.sections.map((section) => [section.name, section.answerLimit, section.timeMode, section.minutes]), [
    ['Part A - Choose the answer', 2, 'minutes', 20],
    ['Part B - Written answer', null, 'minutes', 20]
  ]);
  assert.equal(built.questionCount, 4);
});

test('inside a section: the quiz says, a section may say otherwise, and only one at a time', () => {
  const sections = [{ id: 1, name: 'A', flow: '' }, { id: 2, name: 'B', flow: 'free' }];
  assert.deepEqual(sections.map((section) => sectionFlowOf(section, 'forward', true)), ['forward', 'free']);
  assert.deepEqual(sections.map((section) => sectionFlowOf(section, 'forward', false)), ['free', 'free'], 'moved between freely');
  assert.deepEqual(sectionsPayload(sections, true).map((section) => section.flow), [null, 'free']);
  assert.deepEqual(sectionsPayload(sections, false).map((section) => section.flow), [null, null]);
  assert.deepEqual(sectionsFromTest({ sections: [{ id: 1, name: 'A', flow: 'forward' }, { id: 2, name: 'B', flow: null }] }).map((section) => section.flow), ['forward', '']);
  const one = { id: 1, mix: { mcq: 1 } };
  assert.equal(sectionLine({ ...one, flow: '' }, [q('a', 1)], true, 'forward'), '1 question · forward only');
  assert.equal(sectionLine({ ...one, flow: 'free' }, [q('a', 1)], true, 'forward'), '1 question · go back allowed', 'its own rule, said');
  assert.equal(sectionLine({ ...one, flow: '' }, [q('a', 1)], true, 'free'), '1 question', 'the usual: nothing to say');
  assert.match(sectionFlowLine(sections, true, 'forward'), /one question at a time.*B: go back allowed \(its own setting\)/);
  assert.match(sectionFlowLine(sections, false, 'forward'), /move between them as they like/);
  assert.match(sectionFlowLine([{ id: 1, name: 'A', flow: '' }], true, 'forward', true), /one question at a time even so/);
  assert.doesNotMatch(sectionFlowLine([{ id: 1, name: 'A', flow: '' }], true, 'free', true), /even so/);
});

test('the JSON import: "sectionFlow" for the quiz, "flow" for a section', () => {
  const imported = normalizeImport({
    sectionsInOrder: true,
    sectionFlow: 'Forward only',
    sections: [{ name: 'One', questions: [{ prompt: 'One?', type: 'short' }] }, { name: 'Two', flow: 'free', questions: [{ prompt: 'Two?', type: 'short' }] }]
  }, defaults);
  assert.equal(imported.details.sectionFlow, 'forward');
  assert.deepEqual(imported.details.sections.map((section) => section.flow), ['', 'free']);
  assert.equal(normalizeImport({ sections: [{ questions: [{ prompt: 'One?', type: 'short' }] }] }, defaults).details.sectionFlow, 'free');
});
