import { useMemo, useState } from 'react';
import { ClipboardCheck, FolderOpen, Link2, Plus, School, Search } from 'lucide-react';
import { post } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { applyFilters, sortBy } from '../../lib/filters.js';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { MY_ASSIGNMENTS, TEACHER_ASSIGNMENTS, assignmentPopupLinks, dueLine, plural, teacherAssignmentUrl } from '../../lib/assignment-paths.js';
import { TEACHER_CLASSES, classroomUrl } from '../../lib/classroom-paths.js';
import { ASSIGNMENT_FILTERS, ASSIGNMENT_ICONS, ASSIGNMENT_SORTS, AssignmentRow, useAssignmentActions } from '../assignment/AssignmentsScreen.jsx';
import { AssignmentForm } from '../assignment/AssignmentForm.jsx';
import { AssignmentPopup } from '../assignment/AssignmentView.jsx';
import { StudentAssignmentList } from '../assignment/MyAssignmentsScreen.jsx';
import { LinkDialog } from './LinkDialog.jsx';

const CLASS_FILTERS = ASSIGNMENT_FILTERS.filter((group) => group.id !== 'where');
const FIELDS = {
  due: (row) => Date.parse(row.dueAt) || 0,
  created: (row) => Date.parse(row.createdAt) || 0,
  title: (row) => String(row.title || '').toLocaleLowerCase(),
  mark: (row) => row.counts?.toMark || 0
};
const PICK_GROUPS = [{
  id: 'room', title: 'Classroom', options: [
    { id: 'free', label: 'In no classroom', test: (row) => !row.classCode },
    { id: 'other', label: 'In another classroom', test: (row) => Boolean(row.classCode) }
  ]
}];
const PICK_ICONS = { free: { icon: FolderOpen, tone: 'muted' }, other: { icon: School, tone: 'info' } };

/**
 * The class's assignments for its teacher: each opens its own page. New
 * makes one already in the class (everyone in it may hand in); Add existing
 * gives it ones made before. Taking one out of the class leaves it whole,
 * with its own link.
 */
export function TeacherAssignments({ code, go, onChange, showToast }) {
  const reply = useCached(TEACHER_ASSIGNMENTS);
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(['current']);
  const [sort, setSort] = useState('due-asc');
  const refresh = async () => {
    await loadCached(TEACHER_ASSIGNMENTS, { force: true }).catch(() => {});
    dropCached(TEACHER_CLASSES);
    await onChange?.();
  };
  const actions = useAssignmentActions({ showToast, onChanged: refresh });
  const rows = reply.data?.assignments;
  const inClass = useMemo(() => (rows || []).filter((row) => row.classCode === code), [rows, code]);
  const text = search.trim().toLowerCase();
  const searched = useMemo(() => (text ? inClass.filter((row) => `${row.title} ${row.code}`.toLowerCase().includes(text)) : inClass), [inClass, text]);
  const shown = useMemo(() => sortBy(applyFilters(searched, CLASS_FILTERS, filters), sort, FIELDS), [searched, filters, sort]);
  if (!rows) return reply.error ? <div className="card cls-empty is-small"><p>{reply.error.message}</p></div> : <Skeleton rows={3} label="Loading assignments"/>;

  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar cls-quiz-bar">
        {inClass.length > 0 && (
          <>
            <label className="search-field">
              <Search size={16} aria-hidden="true"/>
              <input className="text-input" type="search" name="class-assignment-search" aria-label="Search this classroom's assignments" placeholder="Search name or code…"
                value={search} onChange={(event) => setSearch(event.target.value)}/>
            </label>
            <FilterMenu groups={CLASS_FILTERS} rows={searched} selected={filters} onChange={setFilters} icons={ASSIGNMENT_ICONS}
              title="Sort & filter assignments" allLabel="All assignments" total={searched.length} shown={shown.length} iconOnly
              sorts={ASSIGNMENT_SORTS} sort={sort} onSort={setSort}/>
          </>
        )}
        <span className="cls-bar-end">
          <button className="button button-secondary cls-add" type="button" onClick={() => setAdding(true)}><Link2 size={16} aria-hidden="true"/>Add existing</button>
          <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true"/>New assignment</button>
        </span>
      </div>
      {inClass.length === 0 ? (
        <div className="cls-panel-empty">
          <ClipboardCheck size={22} aria-hidden="true"/>
          <p>No assignments in this classroom yet. Make one - everyone in the class can hand in - or add one you made before.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="cls-panel-empty">
          <p>No assignment matches this search or filter.</p>
          <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Show all assignments</button>
        </div>
      ) : (
        <ul className="cls-items asg-rows">{shown.map((row) => <AssignmentRow key={row.code} row={row} go={go} items={actions.items(row)} withClass={false}/>)}</ul>
      )}
      {creating && (
        <AssignmentForm classCode={code} showToast={showToast} onClose={() => setCreating(false)} onSaved={async ({ assignment }) => {
          setCreating(false);
          await refresh();
          showToast('Assignment created in this classroom.', 'success');
          go(teacherAssignmentUrl(assignment.code));
        }}/>
      )}
      {adding && (
        <LinkDialog title="Add assignments to this classroom" confirmLabel="Add" showToast={showToast} onClose={() => setAdding(false)}
          emptyText="Every assignment you have is already in this classroom." groups={PICK_GROUPS} filterIcons={PICK_ICONS}
          items={rows.filter((row) => row.classCode !== code).map((row) => ({
            ...row, id: row.code, detail: [dueLine(row), row.classCode ? `in ${row.classTitle || 'another classroom'}` : null, row.code].filter(Boolean).join(' · ')
          }))}
          onConfirm={async (codes) => {
            await post(`/api/admin/classrooms/${encodeURIComponent(code)}/assignments`, { codes });
            await refresh();
            setAdding(false);
            showToast(`${plural(codes.length, 'assignment')} added.`, 'success');
          }}/>
      )}
      {actions.dialogs}
    </div>
  );
}

/** A student's assignments in the class: to do, handed in, returned - each opening in a popup over the list (`open`: the one open). */
export function StudentAssignments({ code, go, showToast, open = null }) {
  const reply = useCached(MY_ASSIGNMENTS);
  const rows = (reply.data?.assignments || []).filter((row) => row.classCode === code);
  const popup = assignmentPopupLinks(go, classroomUrl(code, 'assignments'));
  const list = !reply.data ? (reply.error ? <div className="card cls-empty is-small"><p>{reply.error.message}</p></div> : <Skeleton rows={3} label="Loading assignments"/>)
    : !rows.length ? <div className="card cls-panel"><div className="cls-panel-empty"><ClipboardCheck size={22} aria-hidden="true"/><p>No assignments in this classroom yet.</p></div></div>
      : <div className="card cls-panel"><StudentAssignmentList rows={rows} popup={popup} withClass={false}/></div>;
  return (
    <>
      {list}
      {open && <AssignmentPopup key={open} code={open} onClose={popup.close} showToast={showToast}/>}
    </>
  );
}
