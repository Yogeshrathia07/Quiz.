import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_COMMENT, feedbackSummary, feedbackView, readFeedback } from '../src/domain/feedback.js';
import { PublicTestError } from '../src/lib/errors.js';

const refused = (raw) => assert.throws(() => readFeedback(raw), (error) => error instanceof PublicTestError && error.status === 400);

test('feedback takes any one of stars, how hard it felt and a comment', () => {
  assert.deepEqual(readFeedback({ rating: 4 }), { rating: 4, difficulty: null, comment: '' });
  assert.deepEqual(readFeedback({ rating: '2' }), { rating: 2, difficulty: null, comment: '' }, 'a number sent as text');
  assert.deepEqual(readFeedback({ difficulty: 'hard' }), { rating: null, difficulty: 'hard', comment: '' });
  assert.deepEqual(readFeedback({ comment: '  Q3 had   a typo  ' }), { rating: null, difficulty: null, comment: 'Q3 had a typo' });
  assert.deepEqual(readFeedback({ rating: 5, difficulty: 'right', comment: 'Fair' }), { rating: 5, difficulty: 'right', comment: 'Fair' });
});

test('feedback keeps a comment\'s lines but no control characters', () => {
  assert.equal(readFeedback({ comment: 'one\r\ntwo\n\n\n\nthree' }).comment, 'one\ntwo\n\nthree');
  assert.equal(readFeedback({ comment: 'a\u0000b\u0007c' }).comment, 'a b c');
});

test('feedback with nothing in it, or out of range, is refused', () => {
  refused({});
  refused({ rating: null, difficulty: '', comment: '   ' });
  refused({ rating: 0 });
  refused({ rating: 6 });
  refused({ rating: 3.5 });
  refused({ difficulty: 'impossible' });
  refused({ comment: { text: 'not a string' } });
  refused({ comment: 'x'.repeat(MAX_COMMENT + 1) });
  assert.equal(readFeedback({ comment: 'x'.repeat(MAX_COMMENT) }).comment.length, MAX_COMMENT);
});

test('a student sees their own feedback back, or none', () => {
  assert.equal(feedbackView(null), null);
  assert.equal(feedbackView(undefined), null);
  assert.deepEqual(feedbackView({ rating: 3, difficulty: null, comment: 'ok', at: new Date('2026-10-28T10:00:00Z') }),
    { rating: 3, difficulty: null, comment: 'ok', at: '2026-10-28T10:00:00.000Z' });
});

test('the class\'s feedback: counts, the average, how hard, and each student\'s own lowest stars first', () => {
  const paper = (name, feedback) => ({ name, sapId: `5001${name.length}`, email: `${name.toLowerCase()}@stu.example`, guest: false, feedback });
  const summary = feedbackSummary([
    paper('Asha', { rating: 5, difficulty: 'right', comment: 'Great' }),
    paper('Bilal', null),
    paper('Chen', { rating: 2, difficulty: 'hard', comment: 'Too long' }),
    paper('Dev', { rating: 4, difficulty: null, comment: '' }),
    paper('Esha', { rating: null, difficulty: 'hard', comment: 'Q2 was unclear' }),
    paper('Farah', { rating: 2, difficulty: 'easy', comment: 'Boring' })
  ]);
  assert.equal(summary.submitted, 6);
  assert.equal(summary.given, 5);
  assert.equal(summary.rated, 4);
  assert.equal(summary.commented, 4);
  assert.equal(summary.averageRating, 3.3);
  assert.deepEqual(summary.ratings, [0, 2, 0, 1, 1]);
  assert.deepEqual(summary.difficulty, { easy: 1, right: 1, hard: 2 });
  assert.deepEqual(summary.responses.map((entry) => entry.name), ['Chen', 'Farah', 'Dev', 'Asha', 'Esha'],
    'lowest stars first, by name within the same stars, no stars last; stars alone count too');
  assert.deepEqual(summary.responses[0], { name: 'Chen', sapId: '50014', email: 'chen@stu.example', guest: false, rating: 2, difficulty: 'hard', comment: 'Too long', at: null },
    'each with who sent it');
});

test('no feedback yet: nothing to average', () => {
  const summary = feedbackSummary([{ name: 'A', feedback: null }, { name: 'B', feedback: null }]);
  assert.equal(summary.given, 0);
  assert.equal(summary.averageRating, null);
  assert.deepEqual(summary.ratings, [0, 0, 0, 0, 0]);
  assert.deepEqual(summary.responses, []);
});
