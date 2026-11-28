import { useEffect, useRef, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Modal } from '../../components/Modal.jsx';
import { InfoTip } from '../../components/InfoTip.jsx';
import { apiPath, plural } from './attendance-paths.js';
import { personKey } from './useMarkQueue.js';

const sapDigits = (value) => value.replace(/\D/g, '').slice(0, 9);
const ADD_KINDS = [['registered', 'Registered user'], ['guest', 'Guest']];
/** The most people listed for one search. */
const SHOWN = 10;
/** How long typing must pause before the server is asked. What is already known shows at once. */
const SEARCH_PAUSE_MS = 150;

const matcher = (text) => (person) => [person.name, person.sapId, person.email].some((value) => value && value.toLowerCase().includes(text));
/** Closest first, as the server ranks them: an exact SAP ID or email, then a name starting with what was typed. */
const rankOf = (text) => (person) => (person.sapId === text || person.email === text ? 0 : String(person.name || '').toLowerCase().startsWith(text) ? 1 : 2);

/**
 * Adding someone whose phone would not scan, or who has none. A registered
 * user is found by name, SAP ID or email and brings their own details; a
 * guest is added with a name and SAP ID. It stays open for the next one.
 *
 * Nothing here waits on the server. People this class already knows (the
 * roster) are matched as each letter is typed; the server's search for
 * everyone else follows a moment later and adds to the list. Adding someone
 * puts them in the session's queue (useMarkQueue) and clears the box for the
 * next one at once - `taken` says who is marked, or on the way.
 */
export function AddStudentDialog({ code, roster, taken, onAdd, waiting, retrying, onClose }) {
  const [kind, setKind] = useState('registered');
  const [query, setQuery] = useState('');
  // The server's latest answer: what it was for, who it found, or why it failed.
  const [answer, setAnswer] = useState({ text: '', people: [], error: null });
  const answers = useRef(new Map());
  const [sapId, setSapId] = useState('');
  const [name, setName] = useState('');
  const searchInput = useRef(null);
  const sapInput = useRef(null);

  const text = query.trim().toLowerCase();
  const searchable = text.length >= 2;

  // The server, a moment after typing stops - unless this text was asked before.
  // A newer search cancels the one still out.
  useEffect(() => {
    if (!searchable) return undefined;
    const known = answers.current.get(text);
    if (known) { setAnswer({ text, people: known, error: null }); return undefined; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api(apiPath(code, `/people?q=${encodeURIComponent(text)}`), { signal: controller.signal })
        .then((data) => {
          answers.current.set(text, data.people);
          setAnswer({ text, people: data.people, error: null });
        })
        .catch((error) => { if (!controller.signal.aborted) setAnswer((last) => ({ ...last, text, error: error.message })); });
    }, SEARCH_PAUSE_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [code, searchable, text]);

  // This class's own students first - found without asking - then the server's
  // answer: for this text, or the last one narrowed to it until that arrives.
  const matches = matcher(text);
  const rank = rankOf(text);
  const known = searchable
    ? (roster?.people || []).filter((person) => !person.isGuest && person.email && matches(person))
      .sort((a, b) => rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || '')))
    : [];
  const found = searchable ? answer.people.filter(matches) : [];
  const people = [];
  const listed = new Set();
  for (const person of [...known, ...found]) {
    if (listed.has(person.email) || people.length >= SHOWN) continue;
    listed.add(person.email);
    people.push(person);
  }
  const answered = answer.text === text;

  const addPerson = (person) => {
    onAdd([{ key: personKey(person), name: person.name, sapId: person.sapId || null, email: person.email, isGuest: false, body: { as: 'college', lookup: person.email } }]);
    setQuery('');
    searchInput.current?.focus();
  };

  const guestKey = personKey({ isGuest: true, sapId });
  const guestTaken = sapId.length === 9 ? taken.get(guestKey) : null;
  const addGuest = (event) => {
    event.preventDefault();
    onAdd([{ key: guestKey, name: name.trim(), sapId, email: null, isGuest: true, body: { as: 'guest', sapId, name } }]);
    setSapId('');
    setName('');
    sapInput.current?.focus();
  };

  return (
    <Modal label="Add a student" onClose={onClose} className="att-add-dialog">
      <div className="page-heading">
        <h1>Add a student</h1>
        <InfoTip label="About adding a student">For someone whose phone would not scan, or who has none. They are marked present straight away.</InfoTip>
      </div>
      <div className="segmented" role="group" aria-label="Add a">
        {ADD_KINDS.map(([id, label]) => (
          <button key={id} type="button" className={kind === id ? 'is-on' : ''} aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>
        ))}
      </div>

      {/* One fixed height for both, so switching between them does not resize the dialog. */}
      <div className="att-add-body">
      {kind === 'registered' ? (
        <div className="att-add-registered">
          <label className="search-field">
            <Search size={16} aria-hidden="true"/>
            <input ref={searchInput} className="text-input" type="search" aria-label="Search registered users" autoFocus
              placeholder="Search by name, SAP ID or email" value={query} onChange={(event) => setQuery(event.target.value)}/>
          </label>
          {!searchable ? <p className="help">Type at least two letters or digits.</p>
            : people.length > 0 ? (
              <ul className="att-people">
                {people.map((person) => {
                  const state = taken.get(personKey(person)) || (person.marked ? 'marked' : null);
                  return (
                    <li key={person.email}>
                      <span className="att-person">
                        <strong>{person.name}</strong>
                        <small>{[person.sapId, person.email].filter(Boolean).join(' · ')}</small>
                      </span>
                      {state === 'marked' ? <span className="att-person-done"><Check size={15} aria-hidden="true"/>Marked</span>
                        : state === 'saving' ? <span className="att-person-done is-saving">Saving…</span>
                          : <button className="button button-secondary button-small" type="button" onClick={() => addPerson(person)}>Add</button>}
                    </li>
                  );
                })}
              </ul>
            )
              : !answered ? <p className="help">Searching…</p>
                : answer.error ? <p className="help att-search-error">Search failed: {answer.error}</p>
                  : <p className="help">No registered user matches. Add them as a guest instead.</p>}
        </div>
      ) : (
        <form className="att-add-guest" onSubmit={addGuest}>
          <label className="field-label" htmlFor="att-guest-sap">SAP ID</label>
          <input ref={sapInput} id="att-guest-sap" className="text-input" required autoFocus inputMode="numeric" pattern="[0-9]{9}" maxLength="9"
            placeholder="e.g. 500123456" value={sapId} onChange={(event) => setSapId(sapDigits(event.target.value))}
            aria-describedby={guestTaken ? 'att-guest-taken' : undefined}/>
          {guestTaken && (
            <p id="att-guest-taken" className="help">A guest with this SAP ID is {guestTaken === 'saving' ? 'being added' : 'already marked'}.</p>
          )}
          <label className="field-label" htmlFor="att-guest-name">Name</label>
          <input id="att-guest-name" className="text-input" required minLength="2" maxLength="120"
            placeholder="e.g. Asha Verma" value={name} onChange={(event) => setName(event.target.value)}/>
          <button className="button button-primary button-wide" type="submit" disabled={Boolean(guestTaken) || sapId.length !== 9 || name.trim().length < 2}>
            Add guest
          </button>
        </form>
      )}
      </div>

      <div className="min-actions">
        <p className={`att-queue-note${retrying ? ' is-retrying' : ''}`} role="status">
          {!waiting ? '' : retrying ? `No connection - still trying to save ${plural(waiting, 'student')}.` : `Saving ${plural(waiting, 'student')}…`}
        </p>
        <button className="button button-quiet" type="button" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
