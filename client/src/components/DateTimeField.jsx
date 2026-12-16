import { useState } from 'react';
import { Plus } from 'lucide-react';
import { localDateTime } from '../lib/format.js';

/** "Now", rounded down to the minute, as the datetime-local input wants it. */
export function nowValue(offsetMinutes = 0) {
  const at = new Date(Date.now() + offsetMinutes * 60_000);
  at.setSeconds(0, 0);
  return localDateTime(at);
}

/** `minutes` after a datetime-local value (or after now, with none), rounded to the minute. */
export function minutesAfter(value, minutes) {
  const ms = new Date(value).getTime();
  const at = new Date((Number.isFinite(ms) ? ms : Date.now()) + minutes * 60_000);
  at.setSeconds(0, 0);
  return localDateTime(at);
}

const valid = (value) => Number.isFinite(new Date(value).getTime());
const UNITS = [{ id: 'min', label: 'min', minutes: 1 }, { id: 'h', label: 'h', minutes: 60 }];

/**
 * A date and a time in one box, and only what helps beside it: "Now" where
 * that makes sense (a start, not an end), and one way to add time - a
 * number, minutes or hours, Add. Switching between minutes and hours keeps
 * the number as typed: 15 min becomes 15 h, never 0.25 h, so what is shown is
 * what is added. Add counts from the time chosen, or - with none yet - from
 * `addFrom()` (the start, for an end) or now. `adder={false}`: the date box
 * alone, for a form where days ahead are picked from the calendar anyway.
 */
export function DateTimeField({ id, label, value, onChange, showNow = false, addFrom = null, defaultAmount = 15, adder = true }) {
  const [amount, setAmount] = useState(defaultAmount);
  const [unit, setUnit] = useState('min');
  const past = valid(value) && new Date(value).getTime() < Date.now() - 60_000;
  const step = UNITS.find((entry) => entry.id === unit);
  const add = () => {
    const count = Number(amount);
    if (!Number.isInteger(count) || count < 1) return;
    onChange(minutesAfter(valid(value) ? value : (addFrom?.() || nowValue()), count * step.minutes));
  };

  return (
    <div className="datetime-field">
      <input id={id} name={id} aria-label={label} className="text-input datetime-input" type="datetime-local" required value={value}
        onChange={(event) => onChange(event.target.value)}/>
      {showNow && <button type="button" className="datetime-now" onClick={() => onChange(nowValue())}>Now</button>}
      {adder && <div className="time-adder" role="group" aria-label={`Add time to the ${label.toLowerCase()}`}>
        <input className="time-adder-amount" type="number" inputMode="numeric" min="1" max="999" aria-label="How much to add" value={amount}
          onChange={(event) => setAmount(event.target.value === '' ? '' : Math.min(999, Math.max(1, Math.round(Number(event.target.value) || 1))))}
          // Enter adds the time here; it never sends the whole form.
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}/>
        <div className="time-adder-unit" role="radiogroup" aria-label="Minutes or hours">
          {UNITS.map((entry) => (
            <button key={entry.id} type="button" role="radio" aria-checked={unit === entry.id} className={unit === entry.id ? 'is-on' : undefined}
              aria-label={entry.id === 'min' ? 'minutes' : 'hours'} onClick={() => setUnit(entry.id)}>{entry.label}</button>
          ))}
        </div>
        <button type="button" className="time-adder-add" onClick={add} disabled={!(Number(amount) >= 1)}>
          <Plus size={14} strokeWidth={2.75} aria-hidden="true"/>Add
        </button>
      </div>}
      {past && <p className="help is-warning">{label} is in the past.</p>}
    </div>
  );
}
