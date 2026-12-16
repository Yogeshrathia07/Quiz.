import { useEffect, useRef } from 'react';
import { clockTime, countdown } from '../../lib/format.js';
import { useCountdown } from '../../lib/useCountdown.js';
import { sectionLine } from './section-limits.js';

/**
 * The open section, above the questions: its name, how far through the
 * sections the student is, "answer any N" and how many are answered - and,
 * when the section has its own end, its time left. Running out calls
 * `onExpire` once per end, so the page moves on (or, with the paper's own end
 * first, the paper's timer hands it in).
 *
 *   section:  attempt.section (one at a time), or null where students move freely
 *   entry:    this section's progress (section-limits.js sectionProgress)
 */
export function SectionBar({ section, entry, serverTime, held = false, onExpire }) {
  const endsAt = section?.endsSection && !held ? section.endsAt : null;
  const clock = useCountdown(endsAt, serverTime);
  const fired = useRef(false);
  useEffect(() => { fired.current = false; }, [endsAt]);
  useEffect(() => {
    if (endsAt && clock.known && clock.isOver && !fired.current) { fired.current = true; onExpire?.(); }
  }, [endsAt, clock.known, clock.isOver, onExpire]);
  if (!entry && !section) return null;
  const name = section?.name || entry?.name;
  const full = Boolean(entry?.answerLimit) && entry.answered >= entry.answerLimit;
  return (
    <div className="exam-section-bar" role="group" aria-label={`Section: ${name}`}>
      <span className="exam-section-name">
        {name}
        {section && <small>Section {section.index + 1} of {section.total}</small>}
      </span>
      <span className="exam-section-facts">
        {entry && <span className={`exam-section-limit${full ? ' is-full' : ''}`}>{sectionLine(entry)}</span>}
        {endsAt && clock.known && (
          <span className={`exam-section-clock${clock.secondsLeft <= 60 ? ' is-low' : ''}`} title={`This section ends at ${clockTime(endsAt)}`}>
            Section ends in {countdown(clock.secondsLeft)}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Waiting for the next section's clock start, after finishing the one before
 * early: when it opens, counting down, and a look at the server the moment
 * it does - spread over a couple of seconds, so a whole class does not ask in
 * the same instant.
 */
export function SectionWait({ section, serverTime, onOpen }) {
  const clock = useCountdown(section.opensAt, serverTime);
  const asked = useRef(false);
  useEffect(() => { asked.current = false; }, [section.opensAt]);
  useEffect(() => {
    if (!clock.known || !clock.isOver || asked.current) return undefined;
    asked.current = true;
    const timer = window.setTimeout(onOpen, 300 + Math.round(Math.random() * 1_700));
    return () => window.clearTimeout(timer);
  }, [clock.known, clock.isOver, onOpen]);
  return (
    <section className="card section-wait" aria-live="polite">
      <p className="eyebrow">Section {section.index + 1} of {section.total}</p>
      <h2>{section.name} opens {section.opensAt ? `at ${clockTime(section.opensAt)}` : 'soon'}</h2>
      {clock.known && !clock.isOver && <span className="section-wait-clock" role="timer">{countdown(clock.secondsLeft)}</span>}
      {clock.known && clock.isOver && <span className="section-wait-clock">Opening…</span>}
      <p>You have finished the section before it. Stay on this page: the next section opens by itself for everyone at the same time.</p>
    </section>
  );
}
