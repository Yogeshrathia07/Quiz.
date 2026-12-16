import { useRef, useState } from 'react';
import { CircleCheck, Star } from 'lucide-react';
import { isOffline, post } from '../../lib/api.js';
import { DIFFICULTY_WORDS, MAX_FEEDBACK_COMMENT as MAX_COMMENT, STAR_WORDS, starsWord } from '../../lib/feedback.js';

/*
 * After handing in: how was the test? All of it optional - stars out of five,
 * how hard it felt, a few words - and any one of them is enough to send. The
 * teacher reads it on the Analysis tab (src/domain/feedback.js). Sent once,
 * it is final; "Not now" folds it to one line, and this device remembers
 * that for this paper.
 */

const STARS = [1, 2, 3, 4, 5];
const skippedKey = (attemptId) => `feedback-skipped:${attemptId}`;

function wasSkipped(attemptId) {
  try { return window.localStorage.getItem(skippedKey(attemptId)) === '1'; } catch { return false; }
}
function rememberSkip(attemptId, skipped) {
  try {
    if (skipped) window.localStorage.setItem(skippedKey(attemptId), '1');
    else window.localStorage.removeItem(skippedKey(attemptId));
  } catch { /* storage may be blocked */ }
}

/** Five stars as one radio group: a star pressed again takes the rating away; the arrow keys move along them. */
function StarPicker({ value, onChange, disabled }) {
  const [hover, setHover] = useState(null);
  const buttons = useRef([]);
  const shown = hover ?? value;
  const move = (event, stars) => {
    const next = { ArrowRight: stars + 1, ArrowUp: stars + 1, ArrowLeft: stars - 1, ArrowDown: stars - 1, Home: 1, End: 5 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const clamped = Math.min(5, Math.max(1, next));
    onChange(clamped);
    buttons.current[clamped - 1]?.focus();
  };
  return (
    <div className="feedback-stars-row">
      <div className="feedback-stars" role="radiogroup" aria-labelledby="feedback-stars-label" onMouseLeave={() => setHover(null)}>
        {STARS.map((stars) => (
          <button key={stars} ref={(element) => { buttons.current[stars - 1] = element; }} type="button" role="radio"
            className={`feedback-star${shown !== null && stars <= shown ? ' is-on' : ''}`}
            aria-checked={value === stars} aria-label={`${starsWord(stars)}: ${STAR_WORDS[stars]}`}
            tabIndex={(value ?? 1) === stars ? 0 : -1} disabled={disabled}
            onMouseEnter={() => setHover(stars)} onKeyDown={(event) => move(event, stars)}
            onClick={() => onChange(value === stars ? null : stars)}>
            <Star size={26} aria-hidden="true"/>
          </button>
        ))}
      </div>
      <span className="feedback-star-word" aria-hidden="true">{shown ? STAR_WORDS[shown] : 'Not rated'}</span>
    </div>
  );
}

/** What they sent, in a few words: the stars and how hard it felt. */
const sentLine = (feedback) => [
  feedback.rating && `${starsWord(feedback.rating)}, ${STAR_WORDS[feedback.rating].toLowerCase()}`,
  feedback.difficulty && DIFFICULTY_WORDS[feedback.difficulty].toLowerCase(),
  feedback.comment && 'a comment'
].filter(Boolean).join(' · ');

export function FeedbackCard({ attemptId, given = null }) {
  const [sent, setSent] = useState(given);
  const [skipped, setSkipped] = useState(() => !given && wasSkipped(attemptId));
  const [rating, setRating] = useState(null);
  const [difficulty, setDifficulty] = useState(null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const anything = rating !== null || difficulty !== null || comment.trim() !== '';

  const send = async (event) => {
    event.preventDefault();
    if (!anything || sending) return;
    setSending(true);
    setError('');
    try {
      const response = await post(`/api/test-attempts/${encodeURIComponent(attemptId)}/feedback`, { rating, difficulty, comment });
      setSent(response.feedback);
      rememberSkip(attemptId, false);
    } catch (requestError) {
      // Already sent from another tab or device: that one stands.
      if (requestError.code === 'FEEDBACK_SENT') { setSent({ rating, difficulty, comment }); return; }
      setError(isOffline(requestError) ? 'No connection. Your feedback is still here - send it again when you are back online.' : requestError.message);
    } finally { setSending(false); }
  };
  const skip = () => {
    rememberSkip(attemptId, true);
    setSkipped(true);
  };

  if (skipped && !sent) {
    return (
      <section className="result-feedback is-folded" aria-label="Feedback on this test">
        <p>How was this test?</p>
        <button type="button" className="link-button" onClick={() => { rememberSkip(attemptId, false); setSkipped(false); }}>Give feedback</button>
      </section>
    );
  }
  if (sent) {
    return (
      <section className="result-feedback is-sent" aria-label="Feedback on this test">
        <p className="feedback-thanks" role="status"><CircleCheck size={18} aria-hidden="true"/>Thanks for your feedback</p>
        <p className="feedback-sent-line">{sentLine(sent)}</p>
      </section>
    );
  }
  return (
    <form className="result-feedback" aria-labelledby="feedback-title" onSubmit={send}>
      <div className="feedback-head">
        <h2 id="feedback-title">How was this test?</h2>
        <span className="feedback-optional">Optional</span>
      </div>
      <div className="feedback-field">
        <span className="field-label" id="feedback-stars-label">Your rating</span>
        <StarPicker value={rating} onChange={setRating} disabled={sending}/>
      </div>
      <div className="feedback-field">
        <span className="field-label" id="feedback-difficulty-label">How hard was it?</span>
        <div className="segmented feedback-difficulty" role="radiogroup" aria-labelledby="feedback-difficulty-label">
          {Object.entries(DIFFICULTY_WORDS).map(([id, word]) => (
            <button key={id} type="button" role="radio" aria-checked={difficulty === id} className={difficulty === id ? 'is-on' : ''}
              disabled={sending} onClick={() => setDifficulty((current) => (current === id ? null : id))}>{word}</button>
          ))}
        </div>
      </div>
      <div className="feedback-field">
        <label className="field-label" htmlFor="feedback-comment">Anything else?</label>
        <textarea id="feedback-comment" className="text-area feedback-comment" rows={3} maxLength={MAX_COMMENT} value={comment} disabled={sending}
          aria-describedby="feedback-count" placeholder="What worked, what was unclear, a question with a mistake…" onChange={(event) => setComment(event.target.value)}/>
        <span className="feedback-count" id="feedback-count">{comment.length}/{MAX_COMMENT}</span>
      </div>
      <p className="help feedback-final">Once sent, it can't be changed.</p>
      {error && <p className="feedback-error" role="alert">{error}</p>}
      <div className="feedback-actions">
        <button type="submit" className="button button-primary" disabled={!anything || sending}>{sending ? 'Sending…' : 'Send feedback'}</button>
        <button type="button" className="button button-secondary" disabled={sending} onClick={skip}>Not now</button>
      </div>
    </form>
  );
}
