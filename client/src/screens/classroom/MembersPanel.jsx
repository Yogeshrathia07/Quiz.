import { useEffect, useMemo, useState } from 'react';
import { ArrowDownAZ, CalendarDays, Check, Hourglass, MoreVertical, Percent, Search, UserMinus, UserPlus, UserRoundCheck, UserX, Users, X } from 'lucide-react';
import { post } from '../../lib/api.js';
import { loadCached, useCached } from '../../lib/cache.js';
import { shortDateTime } from '../../lib/format.js';
import { applyFilters, sortBy } from '../../lib/filters.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Modal } from '../../components/Modal.jsx';
import { PersonLink } from '../../components/PersonLink.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { plural } from '../../lib/classroom-paths.js';
import { SwitchRow } from '../../components/FormControls.jsx';
import { SettingsGear } from './SettingsGear.jsx';

/** Filter's groups; `short` is the class's own short-attendance line (Attendance ⚙). */
const groupsFor = (short) => [{
  id: 'status', title: 'Show', options: [
    { id: 'active', label: 'In the class', test: (member) => member.status === 'active' },
    { id: 'removed', label: 'Left or removed', test: (member) => member.status === 'removed' }
  ]
}, {
  id: 'attendance', title: 'Attendance', options: [
    { id: 'short', label: `Under ${short}%`, test: (member) => member.attendance.percent !== null && member.attendance.percent < short },
    { id: 'fine', label: `${short}% or more`, test: (member) => member.attendance.percent !== null && member.attendance.percent >= short },
    { id: 'none', label: 'No sessions yet', test: (member) => member.attendance.percent === null }
  ]
}];
const ICONS = { active: { icon: UserRoundCheck, tone: 'ok' }, removed: { icon: UserX, tone: 'muted' }, short: { icon: Percent, tone: 'warn' }, fine: { icon: Percent, tone: 'ok' } };
const SORTS = [
  { id: 'name', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] },
  { id: 'attendance', label: 'Attendance', icon: Percent, directions: [{ id: 'asc', label: 'Lowest first' }, { id: 'desc', label: 'Highest first' }] },
  { id: 'joined', label: 'Joined', icon: CalendarDays, directions: [{ id: 'desc', label: 'Newest first' }, { id: 'asc', label: 'Oldest first' }] }
];
const SORT_FIELDS = {
  name: (member) => member.name.toLowerCase(),
  attendance: (member) => member.attendance.percent,
  joined: (member) => member.joinedAt || ''
};

/**
 * The class's people for its teacher: anyone waiting to be let in, and
 * everyone in the class with their attendance share and quizzes handed in.
 * The gear opens or closes joining; whether students wait for approval is set
 * in Edit classroom. Add students puts people in from a pasted list.
 */
export function MembersPanel({ code, classroom, onChange, onSettings, showToast }) {
  const path = `/api/admin/classrooms/${encodeURIComponent(code)}/members`;
  const reply = useCached(path);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(['active']);
  const [sort, setSort] = useState('name-asc');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  // Removing a student is asked first: they lose the class's material and its quizzes let them in no longer.
  const [removing, setRemoving] = useState(null);
  const short = classroom.shortPercent;
  const groups = useMemo(() => groupsFor(short), [short]);
  const failed = !reply.data && reply.error;
  useEffect(() => { if (failed) showToast(failed.message); }, [failed, showToast]);
  const data = reply.data;
  if (!data) return <Skeleton rows={4} label="Loading students"/>;

  const decide = async (action, emails, done) => {
    setBusy(true);
    try {
      const result = await post(`${path}/decision`, { action, emails });
      await loadCached(path, { force: true }).catch(() => {});
      await onChange();
      if (done) showToast(done(result.changed), 'success');
    } catch (error) { showToast(error.message); } finally { setBusy(false); }
  };

  // A setting changed: the list is asked for again.
  const settings = async (body, done) => {
    await onSettings(body, done);
    await loadCached(path, { force: true }).catch(() => {});
  };

  const pending = data.members.filter((member) => member.status === 'pending');
  const others = data.members.filter((member) => member.status !== 'pending');
  const text = search.trim().toLowerCase();
  const searched = text ? others.filter((member) => `${member.name} ${member.email} ${member.sapId || ''}`.toLowerCase().includes(text)) : others;
  const shown = sortBy(applyFilters(searched, groups, filters), sort, SORT_FIELDS);
  const { sessions, openSessions = 0, quizzes } = data.totals;

  return (
    <div className="cls-members">
      {pending.length > 0 && (
        <section className="card cls-pending" aria-label="Waiting to join">
          <header className="cls-pending-head">
            <h2><Hourglass size={16} aria-hidden="true"/>Waiting to join<span className="cls-section-count">{pending.length}</span></h2>
            <button className="button button-primary button-small" type="button" disabled={busy}
              onClick={() => decide('approve', pending.map((member) => member.email), (n) => `${plural(n, 'student')} let in.`)}>
              <Check size={15} aria-hidden="true"/>Approve all
            </button>
          </header>
          <ul className="cls-people">
            {pending.map((member) => (
              <li key={member.email} className="cls-person">
                <span className="cls-person-main">
                  <strong><PersonLink email={member.email}>{member.name}</PersonLink></strong>
                  <small>{[member.sapId, member.email, `asked ${shortDateTime(member.requestedAt)}`].filter(Boolean).join(' · ')}</small>
                </span>
                <span className="cls-person-actions">
                  <button className="button button-secondary button-small" type="button" disabled={busy}
                    onClick={() => decide('approve', [member.email], () => `${member.name} let in.`)}><Check size={14} aria-hidden="true"/>Approve</button>
                  <button className="button button-quiet button-small" type="button" disabled={busy}
                    onClick={() => decide('reject', [member.email], () => `${member.name} turned away.`)}><X size={14} aria-hidden="true"/>Reject</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="card cls-panel">
        <div className="cls-panel-bar">
          <label className="search-field">
            <Search size={16} aria-hidden="true"/>
            <input className="text-input" type="search" name="member-search" aria-label="Search students" placeholder="Search name, SAP ID or email…" spellCheck={false}
              value={search} onChange={(event) => setSearch(event.target.value)}/>
          </label>
          <FilterMenu groups={groups} rows={searched} selected={filters} onChange={setFilters} icons={ICONS} title="Filter students" allLabel="Everyone"
            total={searched.length} shown={shown.length} sorts={SORTS} sort={sort} onSort={setSort}/>
          <button className="button button-primary cls-add" type="button" onClick={() => setAdding(true)}><UserPlus size={16} aria-hidden="true"/>Add students</button>
          {/* Letting students in without approval is set in Edit classroom (⋮), and only there. */}
          <SettingsGear label="Student settings" title="How students join">
            <SwitchRow checked={classroom.joinOpen} onChange={(value) => settings({ joinOpen: value }, value ? 'Students can join again.' : 'Joining closed.')}
              title="Students can join" description={classroom.joinOpen ? 'The code, link and QR work.' : 'Nobody new can join; those in it stay.'}/>
          </SettingsGear>
        </div>
        <p className="cls-panel-note">
          {plural(others.filter((member) => member.status === 'active').length, 'student')} in the class{sessions ? ` · attendance over ${plural(sessions, 'session')}` : ''}{openSessions ? ` (${openSessions} still open, counted once marked)` : ''}{quizzes ? ` · ${plural(quizzes, 'quiz', 'quizzes')}` : ''}
        </p>
        {others.length === 0 ? (
          <div className="cls-panel-empty">
            <Users size={22} aria-hidden="true"/>
            <p>No students yet. Share the join code or QR in class, or add students from a list.</p>
          </div>
        ) : shown.length === 0 ? (
          <div className="cls-panel-empty">
            <p>No student matches this search or filter.</p>
            <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Show everyone</button>
          </div>
        ) : (
          <table className="cls-table">
            <thead>
              <tr>
                <th scope="col">Student</th>
                <th scope="col" className="cls-col-num">Attendance</th>
                <th scope="col" className="cls-col-num">Quizzes</th>
                <th scope="col" className="cls-col-joined">Joined</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((member) => {
                const percent = member.attendance.percent;
                const isShort = percent !== null && percent < short;
                return (
                  <tr key={member.email} className={member.status === 'removed' ? 'is-removed' : undefined}>
                    <td>
                      <span className="cls-person-main">
                        <strong><PersonLink email={member.email}>{member.name}</PersonLink></strong>
                        <small>{[member.sapId, member.email].filter(Boolean).join(' · ')}</small>
                        {member.status === 'removed' && <small className="cls-removed-note">{member.removedBy === 'self' ? 'Left' : 'Removed'} {shortDateTime(member.removedAt)}</small>}
                      </span>
                    </td>
                    <td className="cls-col-num" data-label="Attendance">
                      {percent === null ? <span className="cls-dim">—</span> : (
                        <span className={isShort ? 'cls-share is-short' : 'cls-share'} title={`${member.attendance.present} of ${member.attendance.total} sessions`}>
                          {percent}%<small>{member.attendance.present}/{member.attendance.total}</small>
                        </span>
                      )}
                    </td>
                    <td className="cls-col-num" data-label="Quizzes">{quizzes ? <span className="cls-share">{member.quizzesDone}<small>/{quizzes}</small></span> : <span className="cls-dim">—</span>}</td>
                    <td className="cls-col-joined">{member.joinedAt ? shortDateTime(member.joinedAt) : '—'}{member.addedBy === 'teacher' && <small>added by you</small>}</td>
                    <td className="cls-col-actions">
                      <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${member.name}`}/>} trigger="icon" items={[
                        member.status === 'active' && { label: 'Remove from class', icon: UserMinus, danger: true, onSelect: () => setRemoving(member) },
                        member.status === 'removed' && { label: 'Bring back', icon: UserRoundCheck, tone: 'ok', onSelect: () => decide('restore', [member.email], () => `${member.name} is back in the class.`) }
                      ]}/>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {removing && (
        <ConfirmDialog title={`Remove ${removing.name} from the class?`} confirmLabel="Remove" icon={UserMinus} tone="danger"
          onCancel={() => setRemoving(null)} onConfirm={() => {
            const member = removing;
            setRemoving(null);
            decide('remove', [member.email], () => `${member.name} removed.`);
          }}>
          They stop seeing the class and its material. You can bring them back from Filter → Left or removed.
        </ConfirmDialog>
      )}
      {adding && <AddMembersDialog path={path} onClose={() => setAdding(false)} onAdded={async () => { await loadCached(path, { force: true }).catch(() => {}); await onChange(); }} showToast={showToast}/>}
    </div>
  );
}

/**
 * Students in at once from a list: college emails or 9-digit SAP IDs, one a
 * line or separated by commas - a column copied from a spreadsheet works.
 * What could not be added is listed back, never guessed.
 */
function AddMembersDialog({ path, onClose, onAdded, showToast }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const add = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      const reply = await post(path, { text });
      setResult(reply);
      await onAdded();
      if (reply.added) showToast(`${plural(reply.added, 'student')} added.`, 'success');
      if (!reply.notFound.length && !reply.notStudents.length && !reply.unreadable.length) onClose();
      else setText('');
    } catch (error) { showToast(error.message); } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Add students" className="cls-dialog">
      <h2>Add students</h2>
      <form className="cls-form" onSubmit={add}>
        <label className="field-label" htmlFor="cls-add-list">College emails or SAP IDs</label>
        <textarea id="cls-add-list" name="students" className="text-area cls-add-list" required spellCheck={false} autoCapitalize="none" value={text} onChange={(event) => setText(event.target.value)}
          placeholder={'One a line, or separated by commas - for example\na student\'s college email\n590010001'}/>
        <p className="help">They are in the class at once. A student without an account yet finds the class when they sign up. A SAP ID works once the student has given it on the portal.</p>
        {result && (result.notFound.length > 0 || result.notStudents.length > 0 || result.unreadable.length > 0) && (
          <div className="notice cls-add-result" role="status">
            <strong>{plural(result.added, 'student')} added{result.already ? `, ${result.already} already in the class` : ''}. Not added:</strong>
            <ul>
              {result.notFound.length > 0 && <li>No student has given these SAP IDs yet: {result.notFound.join(', ')}</li>}
              {result.notStudents.length > 0 && <li>Not student accounts: {result.notStudents.join(', ')}</li>}
              {result.unreadable.length > 0 && <li>Not an email or SAP ID: {result.unreadable.join(', ')}</li>}
            </ul>
          </div>
        )}
        <div className="min-actions">
          <button className="button button-quiet" type="button" onClick={onClose}>{result ? 'Done' : 'Cancel'}</button>
          <button className="button button-primary" type="submit" disabled={busy || !text.trim()}>{busy ? 'Adding…' : 'Add students'}</button>
        </div>
      </form>
    </Modal>
  );
}
