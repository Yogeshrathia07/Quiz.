import { useEffect, useId, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { api, post } from '../lib/api.js';
import { Modal } from './Modal.jsx';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** A pause in the typing before the search is asked for. */
const TYPING_PAUSE_MS = 250;

/**
 * Adding students to a classroom or an assignment: found by typing part of
 * a name, college email or SAP ID and ticked in the list - or, for a whole
 * roster (or students without an account yet), pasted as a list of emails
 * and SAP IDs. Those already in are shown ticked, not offered again; those
 * ticked stay chosen while the teacher searches for the next.
 *
 * `path` takes `{ text }`: the chosen students' emails and the pasted list,
 * one a line (classroom-service addMembers, assignment-service addPeople).
 * What could not be added is listed back, never guessed.
 */
export function AddStudentsDialog({ path, existing = [], onClose, onAdded, showToast }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState({ query: '', students: [], error: '' });
  const [chosen, setChosen] = useState([]);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const latest = useRef('');
  const inside = new Set(existing);
  const typed = query.trim();

  // Asked after a pause in the typing; an answer to an older search than the box now holds is dropped.
  useEffect(() => {
    latest.current = typed;
    if (typed.length < 2) return undefined;
    const timer = window.setTimeout(async () => {
      try {
        const reply = await api(`/api/admin/students?q=${encodeURIComponent(typed)}`);
        if (latest.current === typed) setFound({ query: typed, students: reply.students, error: '' });
      } catch (error) {
        if (latest.current === typed) setFound({ query: typed, students: [], error: error.message });
      }
    }, TYPING_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const ready = typed.length >= 2 && found.query === typed;
  const isChosen = (email) => chosen.some((student) => student.email === email);
  const toggle = (student) => setChosen((current) => (current.some((entry) => entry.email === student.email)
    ? current.filter((entry) => entry.email !== student.email)
    : [...current, student]));
  // Enter picks the one student found (or does nothing): it never sends the form half-chosen.
  const onFindKey = (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const open = ready ? found.students.filter((student) => !inside.has(student.email)) : [];
    if (open.length === 1 && !isChosen(open[0].email)) { toggle(open[0]); setQuery(''); }
  };

  const list = [...chosen.map((student) => student.email), text.trim()].filter(Boolean).join('\n');
  const add = async (event) => {
    event.preventDefault();
    if (!list) return;
    setBusy(true);
    try {
      const reply = await post(path, { text: list });
      await onAdded(reply);
      if (reply.added) showToast(`${plural(reply.added, 'student')} added.`, 'success');
      if (!reply.notFound.length && !reply.notStudents.length && !reply.unreadable.length) { onClose(); return; }
      setResult(reply);
      setChosen([]);
      setText('');
      setBusy(false);
    } catch (error) {
      showToast(error.message);
      setBusy(false);
    }
  };
  const label = busy ? 'Adding…' : chosen.length && !text.trim() ? `Add ${plural(chosen.length, 'student')}` : 'Add students';

  return (
    <Modal onClose={busy ? () => {} : onClose} label="Add students" className="cls-dialog add-students">
      <h2>Add students</h2>
      <form className="cls-form" onSubmit={add}>
        {!pasting ? (
          <>
            <label className="field-label" htmlFor={`${id}-find`}>Find students</label>
            <div className="search-field">
              <Search size={16} aria-hidden="true"/>
              <input id={`${id}-find`} className="text-input" type="search" name="find-student" autoComplete="off" spellCheck={false} autoFocus
                placeholder="Name, college email or SAP ID…" aria-describedby={`${id}-found`} value={query}
                onChange={(event) => setQuery(event.target.value)} onKeyDown={onFindKey}/>
            </div>
            <div id={`${id}-found`} className="add-found" aria-live="polite">
              {typed.length < 2 ? <p className="help">Type at least two letters of a name, or part of a college email or SAP ID.</p>
                : !ready ? <p className="help">Searching…</p>
                  : found.error ? <p className="help is-warning">{found.error}</p>
                    : !found.students.length ? <p className="help">No student matches “{typed}”. Someone without an account yet can be added by their college email - paste a list.</p>
                      : <p className="sr-only">{plural(found.students.length, 'student')} found.</p>}
            </div>
            {ready && found.students.length > 0 && (
              <ul className="add-results" aria-label="Students found">
                {found.students.map((student) => {
                  const already = inside.has(student.email);
                  const on = already || isChosen(student.email);
                  return (
                    <li key={student.email}>
                      <label className={`filter-option add-result${on ? ' is-on' : ''}${already ? ' is-in' : ''}`}>
                        <input type="checkbox" checked={on} disabled={already} onChange={() => toggle(student)}/>
                        <span className="filter-box" aria-hidden="true">{on && <Check size={13} strokeWidth={3.2}/>}</span>
                        <span className="add-result-words">
                          <strong>{student.name}</strong>
                          <small>{[student.sapId, student.email].filter(Boolean).join(' · ')}</small>
                        </span>
                        {already && <span className="add-result-tag">Already in</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : (
          <>
            <label className="field-label" htmlFor={`${id}-list`}>College emails or SAP IDs</label>
            <textarea id={`${id}-list`} name="students" className="text-area cls-add-list" spellCheck={false} autoCapitalize="none" autoFocus value={text}
              onChange={(event) => setText(event.target.value)} placeholder={'One a line, or separated by commas - for example\na student\'s college email\n590010001'}/>
            <p className="help">A column copied from a spreadsheet works. A student without an account yet finds the class when they sign up; a SAP ID works once the student has given it on the portal.</p>
          </>
        )}
        {chosen.length > 0 && (
          <div className="add-chosen">
            <span className="field-label" id={`${id}-chosen`}>Chosen<span className="cls-section-count">{chosen.length}</span></span>
            <ul aria-labelledby={`${id}-chosen`}>
              {chosen.map((student) => (
                <li key={student.email} className="add-chosen-chip">
                  <span title={student.email}>{student.name}</span>
                  <button type="button" className="add-chosen-remove" aria-label={`Remove ${student.name}`} onClick={() => toggle(student)}><X size={13} aria-hidden="true"/></button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <button type="button" className="link-button add-mode" onClick={() => setPasting((current) => !current)}>
          {pasting ? 'Find students by name instead' : 'Paste a list instead'}
        </button>
        {result && (result.notFound.length > 0 || result.notStudents.length > 0 || result.unreadable.length > 0) && (
          <div className="notice cls-add-result" role="status">
            <strong>{plural(result.added, 'student')} added{result.already ? `, ${result.already} already in` : ''}. Not added:</strong>
            <ul>
              {result.notFound.length > 0 && <li>No student has given these SAP IDs yet: {result.notFound.join(', ')}</li>}
              {result.notStudents.length > 0 && <li>Not student accounts: {result.notStudents.join(', ')}</li>}
              {result.unreadable.length > 0 && <li>Not an email or SAP ID: {result.unreadable.join(', ')}</li>}
            </ul>
          </div>
        )}
        <div className="min-actions">
          <button className="button button-quiet" type="button" onClick={onClose} disabled={busy}>{result ? 'Done' : 'Cancel'}</button>
          <button className="button button-primary" type="submit" disabled={busy || !list}>{label}</button>
        </div>
      </form>
    </Modal>
  );
}
