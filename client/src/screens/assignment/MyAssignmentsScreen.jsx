import { useMemo, useState } from 'react';
import {
  ArrowDownAZ, CalendarClock, CheckCircle2, CircleCheck, CircleDashed, CircleX, ClipboardCheck, Hourglass, Link2, MessageSquareText, Radio, School, Search, User, Users
} from 'lucide-react';
import { useCached } from '../../lib/cache.js';
import { applyFilters, sortBy } from '../../lib/filters.js';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { MY_ASSIGNMENTS, MY_ASSIGNMENTS_URL, MY_STATUS, STATE_WORDS, assignmentPopupLinks, dueLine } from '../../lib/assignment-paths.js';
import { AssignmentPopup } from './AssignmentView.jsx';

/** Where a student's own work on each stands - the choices under Your work in sort & filter. */
const SECTIONS = [
  { id: 'todo', title: 'To do', test: (row) => ['open', 'late'].includes(row.state) && ['to_do', 'draft'].includes(row.mine.status) && !row.waiting },
  { id: 'waiting', title: 'Waiting for your teacher', test: (row) => row.waiting },
  { id: 'soon', title: 'Coming up', test: (row) => row.state === 'scheduled' && !row.waiting },
  { id: 'done', title: 'Handed in', test: (row) => ['handed_in', 'late'].includes(row.mine.status) },
  { id: 'returned', title: 'Returned', test: (row) => row.mine.status === 'returned' },
  { id: 'missed', title: 'Missed', test: (row) => row.state === 'closed' && ['to_do', 'missed', 'draft'].includes(row.mine.status) && !row.waiting }
];

/**
 * Sort & filter for a student's list: the assignment's status (scheduled,
 * open, taking late work, closed), where the student's own work stands (the
 * list's sections), which classroom (only when there is more than one to
 * choose from), and alone or in a group. Classrooms come from the student's list.
 */
const SHORT = { waiting: 'Asked to join' };
function filterGroups(rows) {
  const classes = [...new Map(rows.filter((row) => row.classCode).map((row) => [row.classCode, row.classTitle || 'A classroom'])).entries()];
  const byLink = rows.some((row) => !row.classCode);
  const places = [
    ...classes.map(([code, title]) => ({ id: `class:${code}`, label: title, test: (row) => row.classCode === code })),
    ...(byLink ? [{ id: 'class:none', label: 'Opened from a link', test: (row) => !row.classCode }] : [])
  ];
  return [
    // Only what the student has (`rare`: a choice that matches nothing is left out, unless ticked).
    // The assignment's own status, by its dates: not open yet, open, past due but taking late work, closed.
    { id: 'status', title: 'Status', options: ['scheduled', 'open', 'late', 'closed'].map((state) => ({
      id: `state:${state}`, label: STATE_WORDS[state].label, test: (row) => row.state === state, rare: true
    })) },
    // Where the student's own work stands - the list's sections.
    { id: 'mine', title: 'Your work', options: SECTIONS.map((section) => ({ id: section.id, label: SHORT[section.id] || section.title, test: section.test, rare: true })) },
    ...(places.length > 1 ? [{ id: 'class', title: 'Classroom', options: places }] : []),
    { id: 'type', title: 'Type', options: [
      { id: 'alone', label: 'On my own', test: (row) => row.mode !== 'group', rare: true },
      { id: 'group', label: 'In a group', test: (row) => row.mode === 'group', rare: true }
    ] }
  ];
}
const FILTER_ICONS = {
  'state:scheduled': { icon: CalendarClock, tone: 'info' }, 'state:open': { icon: Radio, tone: 'ok' }, 'state:late': { icon: Hourglass, tone: 'warn' },
  'state:closed': { icon: CircleCheck, tone: 'muted' },
  todo: { icon: CircleDashed, tone: 'info' }, waiting: { icon: Hourglass, tone: 'warn' }, soon: { icon: CalendarClock, tone: 'info' },
  done: { icon: CheckCircle2, tone: 'ok' }, returned: { icon: MessageSquareText, tone: 'ok' }, missed: { icon: CircleX, tone: 'bad' },
  'class:none': { icon: Link2, tone: 'muted' }, alone: { icon: User, tone: 'muted' }, group: { icon: Users, tone: 'muted' }
};
const iconOf = (groups) => ({
  ...FILTER_ICONS,
  ...Object.fromEntries(groups.flatMap((group) => group.options).filter((option) => option.id.startsWith('class:') && option.id !== 'class:none')
    .map((option) => [option.id, { icon: School, tone: 'info' }]))
});
const MY_SORTS = [
  { id: 'due', label: 'Due', icon: CalendarClock, directions: [{ id: 'asc', label: 'Soonest first' }, { id: 'desc', label: 'Latest first' }] },
  { id: 'title', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] }
];
const FIELDS = {
  due: (row) => Date.parse(row.dueAt) || 0,
  title: (row) => String(row.title || '').toLocaleLowerCase()
};

/**
 * A list of assignments for a student, each just its name and its date (where it stands is for the
 * filter, and inside it); shared by My assignments and a classroom's tab.
 * The whole row opens it, in a popup over the list (`popup`: assignmentPopupLinks) - no button beside it; a click with Ctrl, ⌘ or Shift, or the middle
 * button, opens its link elsewhere as usual.
 */
export function StudentAssignmentList({ rows, popup, withClass = true }) {
  const open = (code) => (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    popup.open(code);
  };
  return (
    <ul className="cls-items asg-rows">
      {rows.map((row) => (
        <li key={row.code} className={`cls-item asg-row is-${row.state}`}>
          <a className="cls-item-main cls-item-link asg-row-link" href={popup.href(row.code)} onClick={open(row.code)}>
            <strong>{row.title}</strong>
            <span className="asg-row-date">{[dueLine(row), withClass ? row.classTitle : null].filter(Boolean).join(' · ')}</span>
            {/* Where it stands, for a screen reader only - the page shows just the name and the date. */}
            <span className="sr-only">. {[row.waiting ? 'Asked to join' : MY_STATUS[row.mine.status]?.label, row.mode === 'group' ? 'Group work' : null,
              row.classWork ? 'Class work' : null].filter(Boolean).join(', ')}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * A student's assignments: from every class they are in, and those opened
 * from a link their teacher shared (the only way into one outside a class) -
 * with a search of them, and sort & filter.
 * `open`: the one open in a popup over the list (?page=assignments&open=ASG-...).
 */
export function MyAssignmentsScreen({ go, showToast, open = null }) {
  const reply = useCached(MY_ASSIGNMENTS);
  const [search, setSearch] = useState('');
  const rows = reply.data?.assignments;
  const popup = assignmentPopupLinks(go, MY_ASSIGNMENTS_URL);
  // null: the usual - everything but the closed (its statuses the student has, ticked); Reset or Show all shows the closed too.
  const [chosen, setFilters] = useState(null);
  const [sort, setSort] = useState('due-asc');
  const groups = useMemo(() => filterGroups(rows || []), [rows]);
  const usual = useMemo(() => {
    const present = ['scheduled', 'open', 'late'].filter((state) => (rows || []).some((row) => row.state === state));
    return (present.length ? present : ['open']).map((state) => `state:${state}`);
  }, [rows]);
  const filters = chosen ?? usual;
  // By its name or its classroom's.
  const text = search.trim().toLowerCase();
  const searched = useMemo(() => (rows || []).filter((row) => !text || `${row.title} ${row.classTitle || ''}`.toLowerCase().includes(text)), [rows, text]);
  const shown = useMemo(() => sortBy(applyFilters(searched, groups, filters), sort, FIELDS), [searched, groups, filters, sort]);
  const showAll = () => { setSearch(''); setFilters([]); };
  return (
    <section className="min-page cls-page asg-page">
      <header className="asg-list-head">
        <h1>My assignments</h1>
        {/* A search of the student's own assignments, then sort & filter. */}
        {rows?.length > 0 && (
          <div className="asg-list-tools">
            <label className="search-field">
              <Search size={16} aria-hidden="true"/>
              <input className="text-input" type="search" name="assignment-search" aria-label="Search your assignments" placeholder="Search assignments…"
                value={search} onChange={(event) => setSearch(event.target.value)}/>
            </label>
            <FilterMenu groups={groups} rows={searched} selected={filters} onChange={setFilters} icons={iconOf(groups)} title="Sort & filter assignments"
              allLabel="All assignments" total={searched.length} shown={shown.length} iconOnly sorts={MY_SORTS} sort={sort} onSort={setSort} maxColumns={2}/>
          </div>
        )}
      </header>
      {!rows ? (reply.error ? <div className="card cls-empty is-small"><p>{reply.error.message}</p></div> : <Skeleton rows={4} label="Loading assignments"/>) : (
        <div className="card cls-panel">
          {rows.length === 0 ? (
            <div className="cls-panel-empty">
              <ClipboardCheck size={22} aria-hidden="true"/>
              <p>No assignments yet. Those your teachers set in your classrooms show here, and any you open from a link your teacher shares.</p>
            </div>
          ) : !shown.length ? (
            <div className="cls-panel-empty">
              <p>{chosen === null && !text ? 'Nothing open right now.' : 'No assignments match.'}</p>
              <button className="link-button" type="button" onClick={showAll}>{chosen === null && !text ? 'Show closed assignments' : 'Show all assignments'}</button>
            </div>
          ) : <StudentAssignmentList rows={shown} popup={popup}/>}
        </div>
      )}
      {open && <AssignmentPopup key={open} code={open} onClose={popup.close} showToast={showToast}/>}
    </section>
  );
}
