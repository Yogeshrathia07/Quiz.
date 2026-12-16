import { useEffect, useRef } from 'react';
import { Star } from 'lucide-react';
import { loadCached, useCached } from '../../lib/cache.js';
import { feedbackPath } from '../../lib/dashboard-paths.js';
import { DIFFICULTY_WORDS, starsWord } from '../../lib/feedback.js';
import { PersonLink } from '../../components/PersonLink.jsx';
import { plural } from './TestOverview.jsx';

/*
 * The Analysis tab's Feedback view: what the class said of the test after
 * handing in (src/domain/feedback.js). On the left the stars (their average
 * and how many gave each) and how hard it felt; on the right each student's
 * own - name, SAP ID, stars, difficulty and words - lowest stars first,
 * scrolling on its own.
 */

/** Feedback comes after the paper, so it is asked again every so often while this view is open. */
const REFRESH_MS = 30_000;

function Stars({ value }) {
  return (
    <span className="fb-stars" role="img" aria-label={`${starsWord(value)} out of 5`}>
      {[1, 2, 3, 4, 5].map((stars) => <Star key={stars} size={14} className={stars <= value ? 'is-on' : undefined} aria-hidden="true"/>)}
    </span>
  );
}

/** Each row: what it counts, a bar for its share, how many. */
function Bars({ label, rows, total }) {
  return (
    <ul className="fb-bars" aria-label={label}>
      {rows.map(([id, name, count]) => (
        <li key={id}>
          <span className="fb-bar-name">{name}</span>
          <span className="fb-bar" aria-hidden="true"><span style={{ width: `${total ? (count / total) * 100 : 0}%` }}/></span>
          <span className="fb-bar-count">{count}</span>
        </li>
      ))}
    </ul>
  );
}

export function FeedbackView({ code, revision }) {
  const path = feedbackPath(code);
  const { data, error } = useCached(path);
  // Asked again when the class's papers change (`revision`), and every half-minute while on screen.
  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    loadCached(path, { force: true }).catch(() => {});
  }, [path, revision]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) loadCached(path, { force: true }).catch(() => {}); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [path]);

  if (!data) {
    return <section className="card ov-panel ov-wait" aria-busy={!error}>{error ? error.message : 'Loading feedback…'}</section>;
  }
  const { feedback } = data;
  if (!feedback.given) {
    return (
      <section className="card ov-panel">
        <p className="ov-empty">
          No feedback yet. Once students hand in, their result page asks how the test went: stars, how hard it felt and a comment.
          All of it is optional, and each comes with the student's name.
        </p>
      </section>
    );
  }
  const difficultyCount = Object.values(feedback.difficulty).reduce((sum, count) => sum + count, 0);
  return (
    <div className="fb-view">
      <section className="card fb-summary" aria-labelledby="fb-rating-title">
        <h2 id="fb-rating-title">Rating</h2>
        {feedback.averageRating !== null ? (
          <div className="fb-score">
            <strong>{feedback.averageRating.toFixed(1)}</strong><small>out of 5</small>
            <Stars value={Math.round(feedback.averageRating)}/>
          </div>
        ) : <p className="fb-empty">Nobody gave stars yet.</p>}
        <p className="fb-given">
          {feedback.given} of {plural(feedback.submitted, 'student')} gave feedback
          {feedback.rated > 0 && <span className="fb-rated"> · {feedback.rated} rated it</span>}
        </p>
        {feedback.rated > 0 && (
          <Bars label="Stars given" total={feedback.rated}
            rows={[5, 4, 3, 2, 1].map((stars) => [stars, starsWord(stars), feedback.ratings[stars - 1]])}/>
        )}
        <h3>How hard it felt</h3>
        {difficultyCount ? (
          <Bars label="How hard it felt" total={difficultyCount}
            rows={Object.entries(DIFFICULTY_WORDS).map(([id, word]) => [id, word, feedback.difficulty[id] || 0])}/>
        ) : <p className="fb-empty">Nobody said yet.</p>}
      </section>
      <section className="card fb-comments" aria-labelledby="fb-comments-title">
        <div className="fb-comments-head">
          <h2 id="fb-comments-title">Responses · {feedback.responses.length}</h2>
          <p>Lowest rating first</p>
        </div>
        {/* Scrolling inside its card: a named region reachable with Tab, so the keys scroll it too. */}
        <div className="fb-list" role="region" aria-label="Responses" tabIndex={0}>
          <ul className="fb-items">
            {feedback.responses.map((entry, index) => (
              <li key={`${entry.email || entry.name}-${index}`} className="fb-item">
                <div className="fb-item-who">
                  <strong><PersonLink email={entry.email} guest={entry.guest}>{entry.name || 'Unnamed student'}</PersonLink></strong>
                  {entry.sapId && <span>{entry.sapId}</span>}
                </div>
                <div className="fb-item-meta">
                  {entry.rating ? <Stars value={entry.rating}/> : <span>No rating</span>}
                  {entry.difficulty && <span>{DIFFICULTY_WORDS[entry.difficulty]}</span>}
                </div>
                {entry.comment ? <p>{entry.comment}</p> : <p className="fb-no-comment">No comment</p>}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
