import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { ChoiceCards, SwitchRow } from '../../components/FormControls.jsx';
import { EXPIRY_UNITS, dayAfter, dayValue, expiryChoiceOf, expiryMoment, longDay } from '../../lib/expiry.js';

const EXPIRY_MODES = [
  { value: 'none', title: 'No expiry' },
  { value: 'date', title: 'On a date' },
  { value: 'after', title: 'After' }
];
const UNIT_OPTIONS = EXPIRY_UNITS.map((unit) => ({ value: unit.id, title: unit.label }));
const MAX_YEARS = EXPIRY_UNITS.find((unit) => unit.id === 'years').max;

/** The moment a choice expires, if it is one the server takes: from tomorrow up to ten years ahead. */
function validMoment(choice) {
  const moment = expiryMoment(choice);
  const latest = expiryMoment({ mode: 'after', amount: MAX_YEARS, unit: 'years' });
  return moment && moment > new Date() && moment <= latest ? moment : null;
}

/**
 * When the class expires: never, on a day, or after some days, months or
 * years. On that day it is archived, and its teacher decides then whether to
 * delete it - nothing is deleted by itself. A class already expired shows
 * when it did until the teacher picks another day.
 */
function ExpiryField({ idPrefix, choice, onChange, expiredAt }) {
  const set = (patch) => onChange({ ...choice, ...patch });
  const unit = EXPIRY_UNITS.find((entry) => entry.id === choice.unit) || EXPIRY_UNITS[1];
  const moment = validMoment(choice);
  const pickMode = (mode) => set({ mode, day: mode === 'date' && !choice.day ? dayValue(dayAfter(6, 'months')) : choice.day });
  return (
    <fieldset className="cls-expiry">
      <legend className="field-label">Expiry <span className="field-optional">optional</span></legend>
      <ChoiceCards value={choice.mode} options={EXPIRY_MODES} onChange={pickMode} idPrefix={`${idPrefix}-expiry`}/>
      {choice.mode === 'date' && (
        <input id={`${idPrefix}-expiry-day`} name="expiry-day" type="date" className="text-input cls-expiry-day" aria-label="Expiry date" required
          min={dayValue(dayAfter(1, 'days'))} max={dayValue(dayAfter(MAX_YEARS, 'years'))} value={choice.day} onChange={(event) => set({ day: event.target.value })}/>
      )}
      {choice.mode === 'after' && (
        <div className="cls-expiry-after">
          <input id={`${idPrefix}-expiry-amount`} name="expiry-amount" type="number" inputMode="numeric" className="text-input" required
            aria-label={`Number of ${unit.label}`} min="1" max={unit.max} value={choice.amount}
            onChange={(event) => set({ amount: event.target.value === '' ? '' : Math.min(unit.max, Math.max(1, Math.round(Number(event.target.value) || 1))) })}/>
          <ChoiceCards value={unit.id} options={UNIT_OPTIONS} idPrefix={`${idPrefix}-expiry-unit`}
            onChange={(next) => set({ unit: next, amount: Math.min(Number(choice.amount) || 1, EXPIRY_UNITS.find((entry) => entry.id === next).max) })}/>
        </div>
      )}
      {choice.mode !== 'none' && (
        <p className={`cls-expiry-note${moment ? '' : ' is-warn'}`} role="status">
          <CalendarClock size={15} aria-hidden="true"/>
          {moment ? <span>Archived on <strong>{longDay(moment)}</strong>. You decide then whether to delete it.</span>
            : expiredAt ? <span>Expired on {longDay(expiredAt)}. Pick a new day to keep it going.</span>
              : <span>Choose a day from tomorrow up to {MAX_YEARS} years ahead.</span>}
        </p>
      )}
    </fieldset>
  );
}

/**
 * A classroom's name and description, and when it expires. Editing it also
 * holds how students get in: whether they can join, and whether they are let
 * in without the teacher's approval (off for a new class).
 */
export function ClassroomForm({ classroom = null, submitLabel = 'Save', onSave, onCancel, showToast }) {
  const [title, setTitle] = useState(classroom?.title || '');
  const [description, setDescription] = useState(classroom?.description || '');
  const [autoApprove, setAutoApprove] = useState(classroom ? classroom.autoApprove : false);
  const [joinOpen, setJoinOpen] = useState(classroom ? classroom.joinOpen : true);
  const [initialExpiry] = useState(() => expiryChoiceOf(classroom?.expiresAt));
  const [expiry, setExpiry] = useState(initialExpiry);
  const [busy, setBusy] = useState(false);
  const idPrefix = classroom ? 'cls-edit' : 'cls-new';
  // Sent only when changed: an expired class left as it is stays expired.
  const expiryChanged = expiry.mode !== initialExpiry.mode || (expiry.mode === 'date' && expiry.day !== initialExpiry.day) || expiry.mode === 'after';

  const save = async (event) => {
    event.preventDefault();
    const moment = validMoment(expiry);
    if (expiryChanged && expiry.mode !== 'none' && !moment) { showToast(`Choose an expiry from tomorrow up to ${MAX_YEARS} years ahead.`); return; }
    const expiresAt = expiry.mode === 'none' ? null : moment?.toISOString();
    setBusy(true);
    try {
      await onSave({
        title, description,
        ...(classroom ? { joinOpen, autoApprove } : {}),
        ...(classroom ? (expiryChanged ? { expiresAt } : {}) : (expiresAt ? { expiresAt } : {}))
      });
    } catch (error) {
      showToast(error.message);
      setBusy(false);
    }
  };

  return (
    <form className="cls-form" onSubmit={save}>
      <label className="field-label" htmlFor={`${idPrefix}-title`}>Class name</label>
      <input id={`${idPrefix}-title`} name="title" className="text-input" required minLength="2" maxLength="120" autoFocus value={title}
        onChange={(event) => setTitle(event.target.value)} placeholder="e.g. DBMS · CSE-B · Sem 5"/>
      <label className="field-label" htmlFor={`${idPrefix}-description`}>Description <span className="field-optional">optional</span></label>
      <textarea id={`${idPrefix}-description`} name="description" className="text-area cls-form-text" maxLength="1000" value={description}
        onChange={(event) => setDescription(event.target.value)} placeholder="What students should know about this class…"/>
      {classroom && (
        <div className="cls-form-switches">
          <SwitchRow checked={joinOpen} onChange={setJoinOpen} title="Students can join"
            description={joinOpen ? 'The code, link and QR work.' : 'Nobody new can join; those in it stay.'}/>
          <SwitchRow checked={autoApprove} onChange={setAutoApprove} title="Let students in without approval"
            description={autoApprove ? 'Anyone with the code is in at once, and those waiting are let in.' : 'Each student waits until you approve them.'}/>
        </div>
      )}
      <ExpiryField idPrefix={idPrefix} choice={expiry} onChange={setExpiry} expiredAt={classroom?.expired ? classroom.expiresAt : null}/>
      <div className="min-actions">
        {onCancel && <button className="button button-quiet" type="button" onClick={onCancel}>Cancel</button>}
        <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
      </div>
    </form>
  );
}
