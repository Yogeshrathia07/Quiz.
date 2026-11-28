import { drawSummary } from '../lib/quiz.js';
import { ChoiceCards } from './FormControls.jsx';

const DRAW_OPTIONS = [
  { value: 'spread', title: 'Least overlap', description: 'Each student who begins takes the next questions in the bank, so neighbours get different ones and every question is used about equally.' },
  { value: 'random', title: 'Fully random', description: 'An independent random pick for each student; some overlap happens by chance.' }
];

/**
 * How each student's questions are picked from a bank bigger than one paper -
 * shown only then. What each way does, and what it gives with this bank, is in
 * its (i).
 */
export function QuestionDrawField({ value, onChange, pool, mix, idPrefix }) {
  const summary = drawSummary(pool, mix, value);
  if (!summary) return null;
  return (
    <div className="form-wide">
      <ChoiceCards label="How questions are picked" idPrefix={`${idPrefix}-draw`} value={value} onChange={onChange} options={DRAW_OPTIONS}
        more={`With this bank, ${summary}`}/>
    </div>
  );
}
