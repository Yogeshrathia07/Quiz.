import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { QUESTION_LAYOUTS } from '../lib/quiz.js';
import { HoverText, useHoverHint } from './useHoverHint.jsx';

/**
 * The clickable controls the test forms are built from, so the create form,
 * "Edit test setup" and "Edit running test" all look and behave alike.
 */

/** What each option does, as an (i) lists it - the one chosen now marked - and `more`, a last line. */
export function OptionNotes({ options, value, more = null }) {
  return (
    <span className="info-tip-list">
      {options.filter((option) => option.description).map((option) => (
        <span key={String(option.value)} className={option.value === value ? 'is-on' : undefined}>
          <strong>{option.title}</strong>{option.description}
        </span>
      ))}
      {more && <span>{more}</span>}
    </span>
  );
}

/**
 * One choice out of a few, as a segmented control. What each option does
 * shows when its label is pointed at, tapped or reached with Tab - never as a
 * line under it, never an icon. `info={false}`: nothing here, where a section
 * heading above says it; without a label, `ariaLabel` names the choice for a
 * screen reader.
 */
export function ChoiceCards({ label, value, options, onChange, idPrefix, more = null, disabled = false, info = true, ariaLabel }) {
  const labelId = `${idPrefix}-label`;
  const notes = info && (more || options.some((option) => option.description))
    ? <OptionNotes options={options} value={value} more={more}/> : null;
  const segments = (
    <div className="segmented choice-segments" role="radiogroup" aria-labelledby={label ? labelId : undefined} aria-label={label ? undefined : ariaLabel}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={option.value === value ? 'is-on' : ''}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.title}
        </button>
      ))}
    </div>
  );
  return (
    <div className="choice-field">
      {label && <span className="field-label" id={labelId}><HoverText info={notes}>{label}</HoverText></span>}
      {segments}
    </div>
  );
}

/** 1st, 2nd, 3rd, 4th ... 11th, 12th, 13th, 21st. */
const ordinal = (n) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${suffix}`;
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * A number with − and + buttons, plus one-tap presets. The field still accepts
 * typing, so an unusual value is one edit away. `info`: what it does, shown when
 * the label is pointed at or tapped, and read out with the number.
 */
export function Stepper({ id, label, value, min = 0, max = 100, step = 1, onChange, unit, presets = [], info = null, disabled = false, hideLabel = false }) {
  const number = Number(value) || 0;
  const set = (next) => onChange(clamp(Math.round(Number(next) || 0), min, max));
  const about = useHoverHint(info && !hideLabel ? info : null);
  return (
    <div className="stepper-field">
      {/* `hideLabel`: named for screen readers only, where the group around it already says what it is. */}
      {label && (
        <label className={hideLabel ? 'sr-only' : 'field-label'} htmlFor={id}>
          {about.hint ? <span {...about.anchor} className="hover-text">{label}</span> : label}
        </label>
      )}
      {/* Disabled, the whole control says so - its unit word too, which fades with it. */}
      {/* The number and its unit stay together ("4 of 8"), centred between the two round buttons; the number's box is as wide as its digits. */}
      <div className={`stepper${disabled ? ' is-disabled' : ''}`} aria-disabled={disabled || undefined}>
        <button type="button" aria-label={`Decrease ${label || ''}`} disabled={disabled || number <= min} onClick={() => set(number - step)}>
          <Minus size={16} strokeWidth={2.5} aria-hidden="true"/>
        </button>
        <span className="stepper-value">
          <input
            id={id}
            name={id}
            aria-describedby={about.describedBy}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            disabled={disabled}
            value={value}
            style={{ width: `calc(${Math.max(1, String(value ?? '').length)}ch + var(--space-3))` }}
            onChange={(event) => onChange(event.target.value === '' ? '' : clamp(Number(event.target.value), min, max))}
            onBlur={() => set(value)}
          />
          {unit && <span className="stepper-unit">{unit}</span>}
        </span>
        <button type="button" aria-label={`Increase ${label || ''}`} disabled={disabled || number >= max} onClick={() => set(number + step)}>
          <Plus size={16} strokeWidth={2.5} aria-hidden="true"/>
        </button>
      </div>
      {about.hint}
      {presets.length > 0 && (
        <div className="quick-picks stepper-presets" role="group" aria-label={`${label || 'Value'} presets`}>
          {presets.map(([preset, text]) => (
            <button key={preset} type="button" disabled={disabled} className={Number(preset) === number ? 'is-on' : ''} onClick={() => set(preset)}>
              {text ?? preset}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------ choices shared by forms */

export const LAYOUT_OPTIONS = QUESTION_LAYOUTS.map(([value, title, description]) => ({ value, title, description }));

/** Which devices may sit a test (src/domain/device.js decides what a device is). */
export const DEVICE_OPTIONS = [
  { value: 'any', title: 'Phone or laptop', description: 'Any device. Each student’s device is still shown to you.' },
  { value: 'phone', title: 'Phones only', description: 'Phones and tablets. A laptop or desktop cannot begin - unless you allow that student’s device.' },
  { value: 'laptop', title: 'Laptops only', description: 'Laptops and desktop computers. A phone or tablet cannot begin - unless you allow that student’s device.' }
];

export const MARKS_OPTIONS = [
  { value: 'instant', title: 'On submit', description: 'Each student sees their marks as soon as they submit.' },
  { value: 'after_quiz', title: 'When the test closes', description: 'Everyone sees marks together once the test is closed.' },
  { value: 'admin', title: 'When I release them', description: 'Hidden until you press Release marks on the dashboard.' }
];

/** The two switches, and the stored value each combination makes. */
const MODE_OF = { 'false,false': 'record', 'true,false': 'warn', 'false,true': 'lock', 'true,true': 'warn_lock' };

/** The leaving settings as numbers: the mode, exits and time away allowed, warnings before the lock. */
function leavingOf(values) {
  const exits = Number(values.fullscreenExitLimit) || 0;
  const away = Number(values.fullscreenAbsenceLimitSeconds) || 0;
  const mode = ['record', 'warn', 'lock', 'warn_lock'].includes(values.violationAction) ? values.violationAction : 'lock';
  const warnings = mode === 'warn_lock' ? Math.max(1, Number(values.warningsBeforeLock) || 0) : 0;
  return { mode, exits, away, warnings };
}

/** What leaving the test does with these settings, in one sentence - said in the Leaving the test (i). */
export function leavingLine(values) {
  const { mode, exits, away, warnings } = leavingOf(values);
  return leavingSummary(mode, exits, away, warnings);
}

/** One plain sentence: what is allowed, and what happens after. */
function leavingSummary(mode, exits, away, warnings) {
  if (mode === 'record') return 'No warning and no lock: every exit and the time away are only recorded for you.';
  const limits = [exits > 0 && `${exits} exit${exits === 1 ? '' : 's'}`, away > 0 && `${away >= 60 && away % 60 === 0 ? `${away / 60} min` : `${away} s`} away in total`].filter(Boolean);
  if (!limits.length) return 'No limits: every exit is only recorded.';
  const after = {
    record: 'after that it is only recorded.',
    warn: 'every exit shows a warning, and going past is flagged.',
    lock: 'going past locks the paper at once, with no warning.',
    warn_lock: `going past gives ${warnings} warning${warnings === 1 ? '' : 's'}, then the next time locks the paper.`
  }[mode];
  return `Allowed: ${limits.join(' and ')}; ${after}`;
}

/**
 * What leaving the test does. Two switches, Warn and Lock, so all four
 * combinations are there, and three numbers: exits allowed, total time away
 * allowed, and - with Lock on - warnings before the lock (0 locks straight
 * away). Every exit is recorded whatever is chosen; 0 exits or 0 seconds
 * means that limit is off. No label of its own - it sits under the Leaving the
 * test heading - and what the settings add up to is in that heading's (i)
 * (leavingLine).
 */
export function IntegrityFields({ values, onChange, idPrefix }) {
  const { mode, exits, warnings } = leavingOf(values);
  const warns = mode === 'warn' || mode === 'warn_lock';
  const locks = mode === 'lock' || mode === 'warn_lock';
  const setMode = (nextWarns, nextLocks) => {
    onChange('violationAction', MODE_OF[`${nextWarns},${nextLocks}`]);
    // Warn and Lock together need at least one warning to give.
    if (nextWarns && nextLocks) onChange('warningsBeforeLock', Math.max(1, Number(values.warningsBeforeLock) || 0) || 1);
  };
  // With Lock on, the number decides: 0 is "lock with no warning".
  const setWarnings = (value) => {
    const count = Number(value) || 0;
    onChange('warningsBeforeLock', value);
    if (value !== '') onChange('violationAction', count > 0 ? 'warn_lock' : 'lock');
  };
  return (
    <div className="form-wide leave-settings" role="group" aria-label="When a student leaves the test">
      <div className="leave-switch-pair pill-switches">
        <SwitchRow checked={warns} onChange={(on) => setMode(on, locks)} title="Warn"/>
        <SwitchRow checked={locks} onChange={(on) => setMode(warns, on)} title="Lock"/>
      </div>
      {/* Both switches off: nothing happens on screen, so there are no limits to set. */}
      {mode !== 'record' && <div className="leave-limits dependent-fields">
        <Stepper id={`${idPrefix}-exits`} label="Exits allowed" unit={exits === 0 ? 'no limit' : 'exits'} value={values.fullscreenExitLimit} min={0} max={20}
          onChange={(value) => onChange('fullscreenExitLimit', value)}/>
        <TimeStepper id={`${idPrefix}-away`} label="Total time away" seconds={values.fullscreenAbsenceLimitSeconds} secondStep={10}
          onChange={(value) => onChange('fullscreenAbsenceLimitSeconds', value)}/>
        {locks && (
          <Stepper id={`${idPrefix}-warnings`} label="Warnings before lock" unit={warnings === 0 ? 'lock at once' : 'warnings'} value={mode === 'warn_lock' ? values.warningsBeforeLock : 0} min={0} max={20}
            onChange={setWarnings}/>
        )}
      </div>}
    </div>
  );
}

/**
 * A length of time, counted in seconds or minutes - the admin picks which in
 * the box itself. It is always stored in seconds.
 */
export function TimeStepper({ id, label, seconds, onChange, maxSeconds = 3600, secondStep = 15 }) {
  const raw = seconds === '' || seconds === undefined || seconds === null ? '' : Number(seconds) || 0;
  const [unit, setUnit] = useState(() => (raw >= 60 && raw % 60 === 0 ? 'min' : 'sec'));
  const perUnit = unit === 'min' ? 60 : 1;
  const switchUnit = (next) => {
    setUnit(next);
    // The number stays as typed - 30 sec becomes 30 min, never 1 min, and back -
    // so what is shown is what is set (up to the most allowed). No conversion.
    if (raw === '') return;
    const shown = unit === 'min' ? Math.round(raw / 60) : raw;
    onChange(Math.min(maxSeconds, shown * (next === 'min' ? 60 : 1)));
  };
  return (
    <Stepper
      id={id}
      label={label}
      value={raw === '' ? '' : unit === 'min' ? Math.round(raw / 60) : raw}
      min={0}
      max={Math.floor(maxSeconds / perUnit)}
      step={unit === 'min' ? 1 : secondStep}
      onChange={(value) => onChange(value === '' ? '' : value * perUnit)}
      unit={(
        <select className="stepper-unit-select" value={unit} onChange={(event) => switchUnit(event.target.value)} aria-label={`${label} in seconds or minutes`}>
          <option value="sec">sec</option>
          <option value="min">min</option>
        </select>
      )}
    />
  );
}

/**
 * An on/off setting, drawn as a switch on a clickable row. What it does
 * (`description`) shows when its title is pointed at, when the switch has
 * keyboard focus, or on a tap - no icon, nothing under the title. Disabled,
 * it is shown as it stands, and the row itself takes focus so why it cannot
 * change can still be read.
 */
export function SwitchRow({ checked, onChange, title, description, disabled = false }) {
  const hover = useHoverHint(description || null);
  const text = (
    <span className="switch-row-text">
      <strong {...hover.anchor} className={description ? 'hover-text' : undefined}>{title}</strong>
    </span>
  );
  return (
    <>
      <label {...hover.focus} tabIndex={description && disabled ? 0 : undefined}
        aria-describedby={description && disabled ? hover.describedBy : undefined}
        className={`toggle-option switch-row${checked ? ' is-on' : ''}${disabled ? ' is-disabled' : ''}${description ? ' has-hover-hint' : ''}`}>
        <input type="checkbox" role="switch" name={String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-')} aria-describedby={hover.describedBy} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)}/>
        <span className="switch" aria-hidden="true"/>
        {text}
      </label>
      {hover.hint}
    </>
  );
}
