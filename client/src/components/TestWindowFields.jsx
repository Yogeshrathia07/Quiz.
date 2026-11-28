import { useId } from 'react';
import { CircleStop, Clock, Play, Timer } from 'lucide-react';
import { dateTime, durationLabel, localDateTime } from '../lib/format.js';
import { ChoiceCards, Stepper, SwitchRow } from './FormControls.jsx';
import { DateTimeField, nowValue } from './DateTimeField.jsx';

/**
 * How a test starts and ends. Two independent choices, so every combination
 * works:
 *   start  manual     - when the admin presses Start
 *          scheduled  - by itself at a set time (a countdown for students)
 *   end    manual     - when the admin presses Close (no clock)
 *          at         - at a set time; every paper is submitted automatically
 *          duration   - so many minutes after it actually starts
 *          each       - so many minutes from each student's own Begin; the
 *                       test stays open until the admin presses Close
 * Not setting a time leaves that moment to the admin. A length is counted
 * from the test's start, or - "Full time for each student" - from each
 * student's own (both are "After a set length").
 *
 * The form is two parts, Start over End. Each lays its options out as cards
 * across the full width, sharing it equally (one a row where the section is too
 * narrow for three); the chosen one's own settings - a date and time, or a
 * length - open under them. A line at the foot appears only when something
 * needs fixing: what is wrong, or a length shorter than the questions need.
 */

/** The choices as the Change-the-end-time window shows them (ChoiceCards). */
const END_OPTIONS = [
  { value: 'manual', title: 'I close it', description: 'No clock for students: it ends when you press Close.' },
  { value: 'at', title: 'At a time', description: 'Every paper still open is submitted automatically at the time you set.' },
  { value: 'duration', title: 'After', description: 'After so many minutes - for everyone from the test\'s start, or the full time for each student from their own Begin.' }
];

/** The Start and End options: an icon, the words, and what each does (said under it). */
const OPEN_CHOICES = [
  { value: 'manual', icon: Play, title: 'When I press Start', hint: 'Students wait until you start it.' },
  { value: 'scheduled', icon: Clock, title: 'At a set time', hint: 'Starts by itself. Students see a countdown.' }
];
const CLOSE_CHOICES = [
  { value: 'manual', icon: CircleStop, title: 'When I press Close', hint: 'No clock for students.' },
  { value: 'at', icon: Clock, title: 'At a set time', hint: 'Every paper is handed in then.' },
  { value: 'duration', icon: Timer, title: 'After a set length', hint: 'So many minutes, then handed in.' }
];

/** Lengths a teacher picks most, in minutes; any other is a stepper away. */
const LENGTHS = [30, 45, 60, 90];

/** Whole minutes the questions are expected to take, never less than one. */
export const estimateMinutes = (estimatedSeconds) => Math.max(1, Math.ceil(estimatedSeconds / 60));

/** The end time that follows the estimate, from the start (or from now for a manual start). */
export function suggestedEndsAt(values, estimatedSeconds) {
  const base = values.startMode === 'scheduled' && values.opensAt ? new Date(values.opensAt).getTime() : Date.now() + 5 * 60_000;
  if (!Number.isFinite(base)) return '';
  const end = new Date(base + Math.max(estimatedSeconds, 60) * 1000);
  end.setSeconds(0, 0);
  return localDateTime(end);
}

/** The whole plan in one sentence, so the admin can check it at a glance (the Overview's Schedule tile). */
export function scheduleSummary(values) {
  const start = values.startMode === 'scheduled' ? `Starts ${dateTime(values.opensAt)}` : 'Starts when you press Start';
  const minutes = durationLabel((Number(values.durationMinutes) || 0) * 60);
  const end = values.endMode === 'manual' ? 'ends when you press Close'
    : values.endMode === 'each' ? `each student gets ${minutes} from their own Begin, then auto-submits; open until you press Close`
    : values.endMode === 'duration' ? `runs ${minutes}, then auto-submits`
      : `auto-submits at ${dateTime(values.endsAt)}`;
  return `${start} · ${end}.`;
}

/** Problems the server would refuse, said before the admin presses Save. */
export function scheduleProblem(values) {
  const startMs = new Date(values.opensAt).getTime();
  const endMs = new Date(values.endsAt).getTime();
  if (values.startMode === 'scheduled' && !Number.isFinite(startMs)) return 'Choose the start time, or let the test start when you press Start.';
  if (values.endMode === 'at') {
    if (!Number.isFinite(endMs)) return 'Choose the end time.';
    if (endMs <= Date.now()) return 'The end time has already passed.';
    if (values.startMode === 'scheduled' && endMs <= startMs) return 'The end time must be after the start time.';
  }
  if ((values.endMode === 'duration' || values.endMode === 'each') && !(Number(values.durationMinutes) >= 1)) return 'Choose how long the test lasts.';
  return null;
}

/** The end choice alone - the Change-the-end-time window of a running test, where only these apply. */
export function EndChoice({ value, onChange, idPrefix, options = END_OPTIONS }) {
  return <ChoiceCards label="Ends" idPrefix={`${idPrefix}-end`} value={value} onChange={onChange} options={options}/>;
}

export const LIVE_END_OPTIONS = END_OPTIONS.filter((option) => option.value !== 'duration');

/** Both kinds of length show as "After a set length". */
const endChoiceOf = (endMode) => (endMode === 'each' ? 'duration' : endMode);

const valid = (value) => Number.isFinite(new Date(value).getTime());

/* ------------------------------------------------------------- the parts */

/**
 * One part's options as cards sharing the width equally, what each does said
 * under it. The chosen one is lifted onto the same surface as its settings
 * box below, its words brighter, with one thin blue line and a blue icon - no
 * tick, no tint. A radio group: Tab reaches the chosen card, the arrow keys
 * move the choice.
 */
function OptionCards({ label, choices, value, onPick }) {
  const labelId = useId();
  const at = Math.max(0, choices.findIndex((choice) => choice.value === value));
  const onKeyDown = (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (at + step + choices.length) % choices.length;
    onPick(choices[next].value);
    event.currentTarget.querySelectorAll('[role="radio"]')[next]?.focus();
  };
  return (
    <section className="schedule-part" aria-labelledby={labelId}>
      <h3 className="schedule-part-title" id={labelId}>{label}</h3>
      <div className={`schedule-options is-${choices.length}`} role="radiogroup" aria-labelledby={labelId} onKeyDown={onKeyDown}>
        {choices.map((choice) => {
          const on = choice.value === value;
          return (
            <button key={choice.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={`schedule-option${on ? ' is-on' : ''}`}
              onClick={() => onPick(choice.value)}>
              <span className="schedule-option-icon" aria-hidden="true"><choice.icon size={17}/></span>
              <span className="schedule-option-text"><strong>{choice.title}</strong><small>{choice.hint}</small></span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function TestWindowFields({ values, estimatedSeconds, onChange, idPrefix }) {
  const timed = values.endMode === 'duration' || values.endMode === 'each';
  const scheduled = values.startMode === 'scheduled';
  const problem = scheduleProblem(values);
  const fit = estimateMinutes(estimatedSeconds);
  const minutes = Number(values.durationMinutes) || 0;
  // An end with no time yet: Add counts from the start - its set time, or now when the admin starts it.
  const startBase = scheduled && values.opensAt ? values.opensAt : nowValue();
  const runSeconds = timed ? minutes * 60
    : values.endMode === 'at' && scheduled && valid(values.opensAt) && valid(values.endsAt)
      ? (new Date(values.endsAt).getTime() - new Date(values.opensAt).getTime()) / 1000 : null;
  const short = Number.isFinite(runSeconds) && runSeconds > 0 && runSeconds < estimatedSeconds;

  const chooseStart = (mode) => {
    onChange('startMode', mode);
    if (mode === 'scheduled' && !values.opensAt) onChange('opensAt', nowValue(15));
  };
  const chooseEnd = (mode) => {
    // "After a set length" again keeps whichever start it counts from.
    if (mode === endChoiceOf(values.endMode)) return;
    onChange('endMode', mode);
    if (mode === 'at' && !values.endsAt) onChange('endsAt', suggestedEndsAt(values, estimatedSeconds));
    if (mode === 'duration' && !values.durationMinutes) onChange('durationMinutes', fit);
  };

  return (
    <div className="form-wide schedule-parts">
      <div className="schedule-block">
        <OptionCards label="Start" choices={OPEN_CHOICES} value={values.startMode} onPick={chooseStart}/>
        {scheduled && (
          <div className="schedule-extra">
            <DateTimeField id={`${idPrefix}-opens`} label="Start time" value={values.opensAt} onChange={(value) => onChange('opensAt', value)}
              showNow/>
          </div>
        )}
      </div>

      <div className="schedule-block">
        <OptionCards label="End" choices={CLOSE_CHOICES} value={endChoiceOf(values.endMode)} onPick={chooseEnd}/>
        {values.endMode === 'at' && (
          <div className="schedule-extra">
            <DateTimeField id={`${idPrefix}-ends`} label="End time" value={values.endsAt} onChange={(value) => onChange('endsAt', value)}
              addFrom={() => startBase} defaultAmount={30}/>
          </div>
        )}
        {timed && (
          <div className="schedule-extra" role="group" aria-label="Length">
            <div className="schedule-length-row">
              <div className="quick-picks schedule-lengths">
                <button type="button" className={minutes === fit ? 'is-on' : undefined} aria-pressed={minutes === fit}
                  title="As long as the questions are expected to take" onClick={() => onChange('durationMinutes', fit)}>
                  Fit · {fit} min
                </button>
                {LENGTHS.filter((length) => length !== fit).map((length) => (
                  <button key={length} type="button" className={minutes === length ? 'is-on' : undefined} aria-pressed={minutes === length}
                    aria-label={`${length} minutes`} onClick={() => onChange('durationMinutes', length)}>{length}</button>
                ))}
              </div>
              <Stepper id={`${idPrefix}-duration`} label="Length in minutes" hideLabel value={values.durationMinutes ?? ''} min={1} max={24 * 60} step={5} unit="min"
                onChange={(value) => onChange('durationMinutes', value)}/>
            </div>
            <div className="switch-list">
              <SwitchRow checked={values.endMode === 'each'} onChange={(on) => onChange('endMode', on ? 'each' : 'duration')}
                title="Full time for each student"
                description={values.endMode === 'each' ? 'From each student’s own Begin. Open until you close it.' : 'Off: one end for everyone, counted from the start.'}/>
            </div>
          </div>
        )}
      </div>

      {/* Only when something needs fixing: what is wrong, or a length shorter than the questions need. */}
      {(problem || short) && (
        <p className={`schedule-note${problem ? ' is-problem' : ' is-short'}`} role={problem ? 'alert' : undefined}>
          {problem || `Shorter than the ${durationLabel(estimatedSeconds)} the questions need.`}
        </p>
      )}
    </div>
  );
}
