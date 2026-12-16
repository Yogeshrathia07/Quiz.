import { useEffect, useMemo, useState } from 'react';
import {
  Archive, ArrowDownAZ, ArrowRight, BookOpen, CalendarClock, CalendarDays, CalendarX, ClipboardList, Hourglass, Infinity as Endless,
  LayoutGrid, Lock, Plus, QrCode, Search, UserCheck, Users
} from 'lucide-react';
import { post } from '../../lib/api.js';
import { dropCached, useCached } from '../../lib/cache.js';
import { applyFilters, sortBy } from '../../lib/filters.js';
import { EXPIRY_SOON_DAYS, daysUntil, expiresIn } from '../../lib/expiry.js';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { InfoTip } from '../../components/InfoTip.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { Modal } from '../../components/Modal.jsx';
import { classroomUrl, plural, STUDENT_CLASSES, TEACHER_CLASSES } from '../../lib/classroom-paths.js';
import { ClassroomForm } from './ClassroomForm.jsx';
import { JoinCodeForm } from './JoinCodeForm.jsx';

/** Faculty see their own classes; a student, the classes they are in. */
export function ClassroomsScreen({ auth, go, showToast }) {
  return auth.user.role === 'admin' ? <TeacherClassrooms go={go} showToast={showToast}/> : <StudentClassrooms go={go} showToast={showToast}/>;
}

const link = (go, url) => (event) => { event.preventDefault(); go(url); };

/** Where a class's expiry stands: 'expired', 'soon' (within EXPIRY_SOON_DAYS), 'later' or 'none'. */
function expiryState(entry) {
  if (entry.expired) return 'expired';
  if (!entry.expiresAt) return 'none';
  return daysUntil(entry.expiresAt) <= EXPIRY_SOON_DAYS ? 'soon' : 'later';
}

/**
 * The teacher's filter: current or archived, students waiting to be let in,
 * and where each expiry stands. Each group's options cover every class, so
 * Select all still shows them all.
 */
const CLASS_FILTERS = [
  { id: 'show', title: 'Show', options: [
    { id: 'current', label: 'Current', test: (entry) => !entry.archivedAt },
    { id: 'archived', label: 'Archived', test: (entry) => Boolean(entry.archivedAt) }
  ] },
  { id: 'requests', title: 'Join requests', options: [
    { id: 'waiting', label: 'Students waiting', test: (entry) => entry.counts.pending > 0 },
    { id: 'none-waiting', label: 'None waiting', test: (entry) => !(entry.counts.pending > 0) }
  ] },
  { id: 'expiry', title: 'Expiry', options: [
    { id: 'expired', label: 'Expired', test: (entry) => expiryState(entry) === 'expired' },
    { id: 'soon', label: `Within ${EXPIRY_SOON_DAYS} days`, test: (entry) => expiryState(entry) === 'soon' },
    { id: 'later', label: 'Later', test: (entry) => expiryState(entry) === 'later' },
    { id: 'no-expiry', label: 'No expiry', test: (entry) => expiryState(entry) === 'none' }
  ] }
];
const CLASS_FILTER_ICONS = {
  current: { icon: LayoutGrid, tone: 'info' }, archived: { icon: Archive, tone: 'muted' },
  waiting: { icon: Hourglass, tone: 'warn' }, 'none-waiting': { icon: UserCheck, tone: 'muted' },
  expired: { icon: CalendarX, tone: 'warn' }, soon: { icon: CalendarClock, tone: 'warn' },
  later: { icon: CalendarDays, tone: 'muted' }, 'no-expiry': { icon: Endless, tone: 'muted' }
};
const CLASS_SORTS = [
  { id: 'created', label: 'Created', icon: CalendarDays, directions: [{ id: 'desc', label: 'Newest first' }, { id: 'asc', label: 'Oldest first' }] },
  { id: 'name', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] },
  { id: 'students', label: 'Students', icon: Users, directions: [{ id: 'desc', label: 'Most first' }, { id: 'asc', label: 'Fewest first' }] },
  { id: 'expiry', label: 'Expiry', icon: CalendarClock, directions: [{ id: 'asc', label: 'Soonest first' }, { id: 'desc', label: 'Latest first' }] }
];
const CLASS_SORT_FIELDS = {
  created: (entry) => Date.parse(entry.createdAt) || 0,
  name: (entry) => entry.title.toLocaleLowerCase(),
  students: (entry) => entry.counts.active,
  // No expiry: last either way round.
  expiry: (entry) => (entry.expiresAt ? Date.parse(entry.expiresAt) : null)
};

/** Up to two letters for a class's tile: its first two words' first letters ("DBMS · CSE-B" → "DC"). */
const initialsOf = (title) => (String(title).match(/[\p{L}\p{N}]+/gu) || ['?']).slice(0, 2).map((word) => word[0]).join('').toUpperCase();

/**
 * A teacher's classes as cards: how many students, what has been shared with
 * and given to the class (only what there is), and what needs the teacher -
 * students waiting, an expiry close or come. Archived classes are left out
 * until Show → Archived is ticked; expired ones are asked about on top.
 */
function TeacherClassrooms({ go, showToast }) {
  const list = useCached('/api/admin/classrooms');
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(['current']);
  const [sort, setSort] = useState('created-desc');
  const failed = !list.data && list.error;
  useEffect(() => { if (failed) showToast(failed.message); }, [failed, showToast]);
  const classes = list.data?.classrooms;
  const text = search.trim().toLowerCase();
  const searched = useMemo(() => (classes || []).filter((entry) => !text || `${entry.title} ${entry.description} ${entry.joinCode}`.toLowerCase().includes(text)), [classes, text]);
  const shown = useMemo(() => sortBy(applyFilters(searched, CLASS_FILTERS, filters), sort, CLASS_SORT_FIELDS), [searched, filters, sort]);
  if (!classes) return <Skeleton rows={3} label="Loading classrooms"/>;

  const expired = classes.filter((entry) => entry.expired);
  const reviewing = filters.length === 1 && filters[0] === 'expired';
  const create = async (body) => {
    const created = await post('/api/admin/classrooms', body);
    dropCached(TEACHER_CLASSES);
    go(classroomUrl(created.classroom.code, 'students'));
  };

  return (
    <section className="min-page cls-page">
      <header className="min-head">
        <div className="page-heading">
          <h1>Classrooms</h1>
          <InfoTip label="About classrooms">
            A class in one place: students join it once with its code, and you share notes and files with them and give them quizzes and attendance.
          </InfoTip>
        </div>
        <div className="min-head-actions">
          <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true"/>New classroom</button>
        </div>
      </header>

      {classes.length === 0 ? (
        <div className="card cls-empty">
          <span className="cls-empty-icon" aria-hidden="true"><Users size={26}/></span>
          <h2>Make your first classroom</h2>
          <p>Students join it once with a code or QR. Then share notes and files with them, and give them quizzes and attendance without approving anyone again.</p>
          <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true"/>New classroom</button>
        </div>
      ) : (
        <>
          {expired.length > 0 && !reviewing && (
            <div className="cls-notice" role="status">
              <CalendarX size={18} aria-hidden="true"/>
              <p><strong>{expired.length === 1 ? '1 classroom has expired' : `${expired.length} classrooms have expired`}</strong>
                <span>{expired.length === 1 ? 'It is archived. Open it to delete it or keep it.' : 'They are archived. Open each to delete it or keep it.'}</span></p>
              <button className="button button-secondary button-small" type="button" onClick={() => { setSearch(''); setFilters(['expired']); }}>Review</button>
            </div>
          )}
          <div className="cls-toolbar">
            <label className="search-field">
              <Search size={16} aria-hidden="true"/>
              <input className="text-input" type="search" name="classroom-search" aria-label="Search classrooms" placeholder="Search name or code…"
                value={search} onChange={(event) => setSearch(event.target.value)}/>
            </label>
            <FilterMenu groups={CLASS_FILTERS} rows={searched} selected={filters} onChange={setFilters} icons={CLASS_FILTER_ICONS}
              title="Sort & filter classrooms" allLabel="All classrooms" total={searched.length} shown={shown.length}
              sorts={CLASS_SORTS} sort={sort} onSort={setSort}/>
          </div>
          {shown.length === 0 ? (
            <div className="card cls-empty is-small">
              <p>{!text && filters.length === 1 && filters[0] === 'current' ? 'Every classroom is archived.' : 'No classroom matches this search or filter.'}</p>
              <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Show all classrooms</button>
            </div>
          ) : (
            <ul className="cls-grid">
              {shown.map((entry) => {
                const expiry = expiryState(entry);
                return (
                  <li key={entry.code}>
                    <a className={`card cls-card${entry.archivedAt ? ' is-archived' : ''}`} href={classroomUrl(entry.code)} onClick={link(go, classroomUrl(entry.code))}>
                      <span className="cls-card-top">
                        <span className="cls-mono" aria-hidden="true">{initialsOf(entry.title)}</span>
                        <span className="cls-card-name">
                          <strong className="cls-card-title">{entry.title}</strong>
                          <span className="cls-card-code" translate="no"><span className="sr-only">Join code </span>{entry.joinCode}</span>
                        </span>
                        <ArrowRight className="cls-card-go" size={16} aria-hidden="true"/>
                      </span>
                      {entry.description && <span className="cls-card-text">{entry.description}</span>}
                      {/* What the class has - only what there is: an empty class says just that. */}
                      <span className="cls-card-facts">
                        <span><Users size={14} aria-hidden="true"/>{entry.counts.active ? plural(entry.counts.active, 'student') : 'No students yet'}</span>
                        {entry.counts.materials > 0 && <span><BookOpen size={14} aria-hidden="true"/>{plural(entry.counts.materials, 'item')}</span>}
                        {entry.counts.quizzes > 0 && <span><ClipboardList size={14} aria-hidden="true"/>{plural(entry.counts.quizzes, 'quiz', 'quizzes')}</span>}
                        {entry.counts.sessions > 0 && <span><QrCode size={14} aria-hidden="true"/>{plural(entry.counts.sessions, 'session')}</span>}
                      </span>
                      {/* What needs the teacher, as chips: nothing at all, no row. */}
                      {(entry.counts.pending > 0 || expiry === 'expired' || expiry === 'soon' || !entry.joinOpen || entry.archivedAt) && (
                        <span className="cls-card-chips">
                          {entry.counts.pending > 0 && <span className="cls-chip is-warn"><Hourglass size={13} aria-hidden="true"/>{entry.counts.pending} waiting</span>}
                          {expiry === 'expired' && <span className="cls-chip is-gold"><CalendarX size={13} aria-hidden="true"/>Expired · decide</span>}
                          {expiry === 'soon' && <span className="cls-chip is-gold"><CalendarClock size={13} aria-hidden="true"/>{expiresIn(entry.expiresAt)}</span>}
                          {entry.archivedAt && expiry !== 'expired' && <span className="cls-chip"><Archive size={13} aria-hidden="true"/>Archived</span>}
                          {!entry.joinOpen && !entry.archivedAt && <span className="cls-chip"><Lock size={13} aria-hidden="true"/>Joining closed</span>}
                        </span>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {creating && (
        <Modal onClose={() => setCreating(false)} label="New classroom" className="cls-dialog">
          <h2>New classroom</h2>
          <ClassroomForm submitLabel="Create classroom" onCancel={() => setCreating(false)} onSave={create} showToast={showToast}/>
        </Modal>
      )}
    </section>
  );
}

/**
 * A student's classes, newest first, and the box to join one with the code
 * the teacher gave. A request the teacher has not answered yet says so.
 */
function StudentClassrooms({ go, showToast }) {
  const list = useCached('/api/classrooms');
  const failed = !list.data && list.error;
  useEffect(() => { if (failed) showToast(failed.message); }, [failed, showToast]);
  const classes = list.data?.classrooms;
  const joined = (reply) => {
    dropCached(STUDENT_CLASSES);
    go(classroomUrl(reply.classroom.code));
  };

  return (
    <section className="min-page cls-page">
      <header className="min-head">
        <div className="page-heading">
          <h1>My classrooms</h1>
          <InfoTip label="About classrooms">Your teacher&apos;s notes and files, and the quizzes and attendance for each of your classes.</InfoTip>
        </div>
      </header>
      <div className="card cls-join-card">
        <div>
          <h2>Join a classroom</h2>
          <p>Type the code your teacher gave you, or scan their QR.</p>
        </div>
        <JoinCodeForm onJoined={joined} showToast={showToast}/>
      </div>
      {!classes ? <Skeleton rows={3} label="Loading classrooms"/> : classes.length === 0 ? (
        <div className="card cls-empty is-small"><p>You are not in any classroom yet.</p></div>
      ) : (
        <ul className="cls-grid">
          {classes.map((entry) => {
            const waiting = entry.membership.status === 'pending';
            return (
              <li key={entry.code}>
                <a className={`card cls-card${waiting ? ' is-waiting' : ''}`} href={classroomUrl(entry.code)} onClick={link(go, classroomUrl(entry.code))}>
                  <span className="cls-card-top">
                    <span className="cls-mono" aria-hidden="true">{initialsOf(entry.title)}</span>
                    <span className="cls-card-name">
                      <strong className="cls-card-title">{entry.title}</strong>
                      {entry.ownerName && <span className="cls-card-code">{entry.ownerName}</span>}
                    </span>
                    <ArrowRight className="cls-card-go" size={16} aria-hidden="true"/>
                  </span>
                  <span className="cls-card-facts">
                    {waiting ? <span className="is-warn"><Hourglass size={14} aria-hidden="true"/>Waiting for your teacher</span> : (
                      <>
                        <span><BookOpen size={14} aria-hidden="true"/>{plural(entry.counts.materials, 'item')}</span>
                        <span className={entry.counts.openQuizzes ? 'is-info' : undefined}><ClipboardList size={14} aria-hidden="true"/>{plural(entry.counts.openQuizzes, 'quiz', 'quizzes')} open</span>
                      </>
                    )}
                    {entry.archivedAt && <span>Archived</span>}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
