import { useMemo, useState } from 'react';
import {
  Archive, ArchiveRestore, ArrowDownAZ, CalendarClock, CalendarDays, CircleCheck, Copy, FilePlus2, FolderOpen, Hourglass, LayoutGrid, MoreVertical, PenLine,
  Pencil, Plus, Radio, School, Search, Trash2
} from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { applyFilters, sortBy } from '../../lib/filters.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { shortDateTime } from '../../lib/format.js';
import { STATE_WORDS, TEACHER_ASSIGNMENTS, plural, teacherAssignmentPath, teacherAssignmentUrl } from '../../lib/assignment-paths.js';
import { AssignmentForm } from './AssignmentForm.jsx';

/**
 * Editing: the lists leave each assignment's instructions out (they can be
 * long), so the form waits for the whole assignment - saving it must never
 * send its instructions back empty.
 */
function EditAssignment({ code, onClose, onSaved, showToast }) {
  const reply = useCached(teacherAssignmentPath(code));
  if (!reply.data) return reply.error ? null : <Skeleton rows={2} label="Loading assignment"/>;
  return <AssignmentForm assignment={reply.data.assignment} showToast={showToast} onClose={onClose} onSaved={onSaved}/>;
}

export const ASSIGNMENT_FILTERS = [
  { id: 'state', title: 'Status', options: [
    { id: 'open', label: 'Open', test: (row) => row.state === 'open' },
    { id: 'late', label: 'Taking late work', test: (row) => row.state === 'late' },
    { id: 'scheduled', label: 'Scheduled', test: (row) => row.state === 'scheduled' },
    { id: 'closed', label: 'Closed', test: (row) => row.state === 'closed' }
  ] },
  { id: 'where', title: 'Classroom', options: [
    { id: 'class', label: 'In a classroom', test: (row) => Boolean(row.classCode) },
    { id: 'free', label: 'In no classroom', test: (row) => !row.classCode }
  ] },
  { id: 'show', title: 'Show', options: [
    { id: 'current', label: 'Current', test: (row) => !row.archivedAt },
    { id: 'archived', label: 'Archived', test: (row) => Boolean(row.archivedAt) }
  ] }
];
export const ASSIGNMENT_ICONS = {
  open: { icon: Radio, tone: 'ok' }, late: { icon: Hourglass, tone: 'warn' }, scheduled: { icon: CalendarClock, tone: 'info' }, closed: { icon: CircleCheck, tone: 'muted' },
  class: { icon: School, tone: 'info' }, free: { icon: FolderOpen, tone: 'muted' }, current: { icon: LayoutGrid, tone: 'info' }, archived: { icon: Archive, tone: 'muted' }
};
export const ASSIGNMENT_SORTS = [
  { id: 'due', label: 'Due', icon: CalendarClock, directions: [{ id: 'asc', label: 'Soonest first' }, { id: 'desc', label: 'Latest first' }] },
  { id: 'created', label: 'Created', icon: CalendarDays, directions: [{ id: 'desc', label: 'Newest first' }, { id: 'asc', label: 'Oldest first' }] },
  { id: 'title', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] },
  { id: 'mark', label: 'To mark', icon: PenLine, directions: [{ id: 'desc', label: 'Most first' }, { id: 'asc', label: 'Fewest first' }] }
];
const FIELDS = {
  due: (row) => Date.parse(row.dueAt) || 0,
  created: (row) => Date.parse(row.createdAt) || 0,
  title: (row) => String(row.title || '').toLocaleLowerCase(),
  mark: (row) => row.counts?.toMark || 0
};

/** A row's actions: edit, copy, archive or restore, delete. */
export function useAssignmentActions({ showToast, onChanged, onDeleted }) {
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const run = async (action, done) => {
    try {
      await action();
      dropCached(TEACHER_ASSIGNMENTS);
      await loadCached(TEACHER_ASSIGNMENTS, { force: true }).catch(() => {});
      await onChanged?.();
      showToast(done, 'success');
    } catch (error) { showToast(error.message); }
  };
  const items = (row) => [
    { label: 'Edit', icon: Pencil, onSelect: () => setEditing(row) },
    { label: 'Duplicate', icon: Copy, onSelect: () => run(() => post(`${teacherAssignmentPath(row.code)}/duplicate`, {}), `${row.title} copied.`) },
    row.archivedAt
      ? { label: 'Restore from archive', icon: ArchiveRestore, tone: 'ok', onSelect: () => run(() => post(`${teacherAssignmentPath(row.code)}/archive`, { archived: false }), `${row.title} restored.`) }
      : { label: 'Archive', icon: Archive, onSelect: () => run(() => post(`${teacherAssignmentPath(row.code)}/archive`, { archived: true }), `${row.title} archived. Students no longer see it.`) },
    { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setDeleting(row) }
  ];
  const dialogs = (
    <>
      {editing && (
        <EditAssignment code={editing.code} showToast={showToast} onClose={() => setEditing(null)} onSaved={async () => {
          setEditing(null);
          dropCached((url) => url.startsWith(teacherAssignmentPath(editing.code)));
          await run(async () => {}, 'Assignment saved.');
        }}/>
      )}
      {deleting && (
        <ConfirmDialog title="Delete this assignment?" confirmLabel="Delete" icon={Trash2} tone="danger" onCancel={() => setDeleting(null)} onConfirm={() => {
          const row = deleting;
          setDeleting(null);
          if (onDeleted) {
            api(teacherAssignmentPath(row.code), { method: 'DELETE' }).then(() => {
              dropCached(TEACHER_ASSIGNMENTS);
              showToast(`${row.title} deleted.`, 'success');
              onDeleted(row);
            }, (error) => showToast(error.message));
            return;
          }
          void run(() => api(teacherAssignmentPath(row.code), { method: 'DELETE' }), `${row.title} deleted.`);
        }}>
          Every hand-in, every file in them, its groups and its marks are deleted for good.
        </ConfirmDialog>
      )}
    </>
  );
  return { items, dialogs, edit: setEditing };
}

/** A row's one date: when it opens (not open yet), is due, or was due. */
function rowDate(row) {
  if (row.state === 'scheduled' && row.opensAt) return `Opens ${shortDateTime(row.opensAt)}`;
  return `${['late', 'closed'].includes(row.state) ? 'Was due' : 'Due'} ${shortDateTime(row.dueAt)}`;
}

/** Everything else about it, in one line, read out to a screen reader: where it stands, its hand-ins, what is waiting. */
function rowInfo(row, withClass) {
  const counts = row.counts || {};
  return [
    row.archivedAt ? 'Archived' : STATE_WORDS[row.state]?.label,
    row.state === 'scheduled' && `due ${shortDateTime(row.dueAt)}`,
    row.state === 'late' && row.lateMode === 'until' && `until ${shortDateTime(row.lateUntil)}`,
    counts.people ? `${counts.handedIn || 0} of ${counts.people} handed in` : plural(counts.handedIn || 0, 'hand-in'),
    counts.toMark > 0 && `${counts.toMark} to mark`,
    counts.pendingPeople > 0 && `${counts.pendingPeople} waiting to be let in`,
    counts.pendingGroups > 0 && `${plural(counts.pendingGroups, 'group')} waiting for approval`,
    row.mode === 'group' && 'in groups',
    row.classWork && 'class work',
    withClass && (row.classTitle || 'joined by link or code')
  ].filter(Boolean).join(' · ');
}

/**
 * One of the teacher's assignments: its name, its date under it, and a ⋮
 * menu (`items`: Edit, Duplicate, Archive, Delete). The rest - where it
 * stands, its hand-ins, what is waiting - is not shown, only read out to a
 * screen reader with it. The row opens the assignment. `withClass`: say
 * which classroom it is in (not inside a classroom's own list).
 */
export function AssignmentRow({ row, go, items, withClass = true }) {
  const url = teacherAssignmentUrl(row.code);
  const info = rowInfo(row, withClass);
  return (
    <li className={`cls-item asg-row${row.archivedAt ? ' is-archived' : ''}`}>
      <a className="cls-item-main cls-item-link asg-row-link" href={url} onClick={(event) => { event.preventDefault(); go(url); }}>
        <strong>{row.title}</strong>
        <span className="asg-row-date">{rowDate(row)}</span>
        <span className="sr-only">. {info}</span>
      </a>
      <span className="cls-item-actions">
        <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${row.title}`}/>} trigger="icon" items={items}/>
      </span>
    </li>
  );
}

/** Assignments, for the teacher: every one they made, in a classroom or not. */
export function AssignmentsScreen({ go, showToast }) {
  const reply = useCached(TEACHER_ASSIGNMENTS);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(['current']);
  const [sort, setSort] = useState('due-asc');
  const actions = useAssignmentActions({ showToast });
  const rows = reply.data?.assignments;
  const text = search.trim().toLowerCase();
  const searched = useMemo(() => (rows || []).filter((row) => !text || `${row.title} ${row.code} ${row.classTitle || ''}`.toLowerCase().includes(text)), [rows, text]);
  const shown = useMemo(() => sortBy(applyFilters(searched, ASSIGNMENT_FILTERS, filters), sort, FIELDS), [searched, filters, sort]);

  return (
    <section className="min-page cls-page asg-page">
      <header className="asg-list-head">
        <div>
          <h1>Assignments</h1>
          <p className="help">Work students hand in as files - in a classroom, or with its own link and code.</p>
        </div>
        <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true"/>New assignment</button>
      </header>
      {!rows ? (reply.error ? <div className="card cls-empty is-small"><p>{reply.error.message}</p></div> : <Skeleton rows={4} label="Loading assignments"/>) : (
        <div className="card cls-panel">
          {rows.length > 0 && (
            <div className="cls-panel-bar cls-quiz-bar">
              <label className="search-field">
                <Search size={16} aria-hidden="true"/>
                <input className="text-input" type="search" name="assignment-search" aria-label="Search assignments" placeholder="Search name, code or classroom…"
                  value={search} onChange={(event) => setSearch(event.target.value)}/>
              </label>
              <FilterMenu groups={ASSIGNMENT_FILTERS} rows={searched} selected={filters} onChange={setFilters} icons={ASSIGNMENT_ICONS}
                title="Sort & filter assignments" allLabel="All assignments" total={searched.length} shown={shown.length} iconOnly
                sorts={ASSIGNMENT_SORTS} sort={sort} onSort={setSort}/>
            </div>
          )}
          {rows.length === 0 ? (
            <div className="cls-panel-empty">
              <FilePlus2 size={22} aria-hidden="true"/>
              <p>No assignments yet. Make one for a classroom, or one students join with its link.</p>
              <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true"/>New assignment</button>
            </div>
          ) : shown.length === 0 ? (
            <div className="cls-panel-empty">
              <p>No assignment matches this search or filter.</p>
              <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Show all assignments</button>
            </div>
          ) : (
            <ul className="cls-items asg-rows">{shown.map((row) => <AssignmentRow key={row.code} row={row} go={go} items={actions.items(row)}/>)}</ul>
          )}
        </div>
      )}
      {creating && (
        <AssignmentForm showToast={showToast} onClose={() => setCreating(false)} onSaved={async ({ assignment }) => {
          setCreating(false);
          dropCached(TEACHER_ASSIGNMENTS);
          showToast('Assignment created.', 'success');
          go(teacherAssignmentUrl(assignment.code));
        }}/>
      )}
      {actions.dialogs}
    </section>
  );
}
