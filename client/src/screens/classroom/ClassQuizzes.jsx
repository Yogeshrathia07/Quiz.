import { useMemo, useState } from 'react';
import {
  Archive, ArchiveRestore, ArrowDownAZ, ArrowRight, BarChart3, CalendarClock, CalendarDays, CircleCheck, CircleDot, ClipboardList, Clock, Flag, FolderOpen,
  Hourglass, LayoutGrid, Link2, MonitorPlay, MoreVertical, PenLine, Plus, Radio, School, Search, Unlink, Users
} from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { shortDateTime } from '../../lib/format.js';
import { applyFilters, sortBy } from '../../lib/filters.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { SwitchRow } from '../../components/FormControls.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { plural, TEACHER_CLASSES } from '../../lib/classroom-paths.js';
import { nextStepOf, statusOf } from '../admin/test-filters.js';
import { LinkDialog } from './LinkDialog.jsx';
import { SettingsGear } from './SettingsGear.jsx';

const TESTS = '/api/admin/tests';

/** Where a quiz stands, in a few words, and the dot beside it. */
function stateOf(test) {
  if (test.isClosed) return { tone: 'done', text: `Ended ${shortDateTime(test.closedAt)}` };
  if (test.isStarted) return { tone: 'live', text: 'Live now' };
  if (test.startMode === 'scheduled' && test.opensAt) return { tone: 'soon', text: `Starts ${shortDateTime(test.opensAt)}` };
  return { tone: 'soon', text: 'Not started' };
}

/** The class's quizzes: where each stands, and current or archived (left out until ticked). */
const CLASS_QUIZ_FILTERS = [
  { id: 'state', title: 'Status', options: [
    { id: 'live', label: 'Live', test: (test) => statusOf({ ...test, archivedAt: null }).id === 'live' },
    { id: 'scheduled', label: 'Scheduled', test: (test) => statusOf({ ...test, archivedAt: null }).id === 'scheduled' },
    { id: 'waiting', label: 'Not started', test: (test) => statusOf({ ...test, archivedAt: null }).id === 'waiting' },
    { id: 'ended', label: 'Ended', test: (test) => statusOf({ ...test, archivedAt: null }).id === 'completed' }
  ] },
  { id: 'show', title: 'Show', options: [
    { id: 'current', label: 'Current', test: (test) => !test.archivedAt },
    { id: 'archived', label: 'Archived', test: (test) => Boolean(test.archivedAt) }
  ] }
];
const CLASS_QUIZ_ICONS = {
  live: { icon: Radio, tone: 'ok' }, scheduled: { icon: CalendarClock, tone: 'info' }, waiting: { icon: Hourglass, tone: 'muted' },
  ended: { icon: CircleCheck, tone: 'muted' }, current: { icon: LayoutGrid, tone: 'info' }, archived: { icon: Archive, tone: 'muted' }
};
const CLASS_QUIZ_SORTS = [
  { id: 'created', label: 'Created', icon: CalendarDays, directions: [{ id: 'desc', label: 'Newest first' }, { id: 'asc', label: 'Oldest first' }] },
  { id: 'title', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] },
  { id: 'submitted', label: 'Handed in', icon: Users, directions: [{ id: 'desc', label: 'Most first' }, { id: 'asc', label: 'Fewest first' }] }
];
const CLASS_QUIZ_FIELDS = {
  created: (test) => Date.parse(test.createdAt) || 0,
  title: (test) => String(test.title || '').toLocaleLowerCase(),
  submitted: (test) => test.submittedCount || 0
};
const STEP_ICONS = { mark: PenLine, monitor: MonitorPlay, results: BarChart3, open: ArrowRight };

/**
 * One quiz's facts, only those that say something: when, then - once anyone
 * is in it - how many handed in, the average and requests waiting.
 */
function quizLine(test, state) {
  const registered = test.registrationCount || 0;
  return [
    test.archivedAt ? `Archived ${shortDateTime(test.archivedAt)}` : null,
    state.text,
    registered ? `${test.submittedCount || 0} of ${registered} handed in` : null,
    typeof test.averageScore === 'number' ? `average ${test.averageScore}%` : null,
    test.pendingCount ? `${test.pendingCount} waiting` : null
  ].filter(Boolean).join(' · ');
}

/** Current quizzes, or those put away in the archive (the Quizzes page's own Archive). */
const QUIZ_VIEWS = [
  { id: 'current', label: 'Current', test: (test) => !test.archivedAt },
  { id: 'archived', label: 'Archived', test: (test) => Boolean(test.archivedAt) }
];

/** Add existing: narrowed by where each quiz stands and whether another classroom has it. */
const PICK_GROUPS = [{
  id: 'state', title: 'Quiz', options: [
    { id: 'live', label: 'Live now', test: (test) => test.isStarted && !test.isClosed },
    { id: 'soon', label: 'Not started', test: (test) => !test.isStarted && !test.isClosed },
    { id: 'ended', label: 'Ended', test: (test) => Boolean(test.isClosed) }
  ]
}, {
  id: 'room', title: 'Classroom', options: [
    { id: 'free', label: 'In no classroom', test: (test) => !test.classCode },
    { id: 'other', label: 'In another classroom', test: (test) => Boolean(test.classCode) }
  ]
}];
const PICK_ICONS = {
  live: { icon: CircleDot, tone: 'ok' }, soon: { icon: Clock, tone: 'info' }, ended: { icon: Flag, tone: 'muted' },
  free: { icon: FolderOpen, tone: 'muted' }, other: { icon: School, tone: 'info' }
};

/**
 * The class's quizzes for its teacher: each opens its own dashboard as
 * before. Create quiz makes a new one already in the class; Add existing
 * gives it earlier ones - archived ones too. Search, Status and Show
 * (current or archived) narrow the list, and ⋮ archives a quiz or brings it
 * back. Each row says only what there is to say, shows how many handed in,
 * and offers the one thing to do next: open, monitor, mark or see results.
 */
export function TeacherQuizzes({ code, classroom, go, onChange, onSettings, showToast }) {
  const reply = useCached(TESTS);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(['current']);
  const [sort, setSort] = useState('created-desc');
  const tests = reply.data?.tests;
  const inClass = useMemo(() => (tests || []).filter((test) => test.classCode === code), [tests, code]);
  const text = search.trim().toLowerCase();
  const searched = useMemo(() => (text ? inClass.filter((test) => `${test.title} ${test.code}`.toLowerCase().includes(text)) : inClass), [inClass, text]);
  const shown = useMemo(() => sortBy(applyFilters(searched, CLASS_QUIZ_FILTERS, filters), sort, CLASS_QUIZ_FIELDS), [searched, filters, sort]);
  if (!tests) {
    if (reply.error) return <div className="card cls-empty is-small"><p>{reply.error.message}</p></div>;
    return <Skeleton rows={3} label="Loading quizzes"/>;
  }
  const others = tests.filter((test) => test.classCode !== code);
  const refresh = async () => {
    await loadCached(TESTS, { force: true }).catch(() => {});
    await onChange();
  };
  const run = async (action, done) => {
    try {
      await action();
      dropCached(TEACHER_CLASSES);
      await refresh();
      showToast(done, 'success');
    } catch (error) { showToast(error.message); }
  };
  const unlink = (test) => run(
    () => api(`/api/admin/classrooms/${encodeURIComponent(code)}/quizzes/${encodeURIComponent(test.code)}`, { method: 'DELETE' }),
    `${test.title} is no longer in this classroom.`
  );
  const archive = (test, archive) => run(
    () => post(`/api/admin/tests/${encodeURIComponent(test.code)}/archive`, { archived: archive }),
    archive ? `${test.title} archived. Students no longer see it.` : `${test.title} restored. Students see it again.`
  );
  const follow = (url) => (event) => { event.preventDefault(); go(url); };
  const onlyArchived = filters.length === 1 && filters[0] === 'archived';

  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar cls-quiz-bar">
        {inClass.length > 0 && (
          <>
            <label className="search-field">
              <Search size={16} aria-hidden="true"/>
              <input className="text-input" type="search" name="class-quiz-search" aria-label="Search this classroom's quizzes" placeholder="Search name or code…"
                value={search} onChange={(event) => setSearch(event.target.value)}/>
            </label>
            <FilterMenu groups={CLASS_QUIZ_FILTERS} rows={searched} selected={filters} onChange={setFilters} icons={CLASS_QUIZ_ICONS}
              title="Sort & filter quizzes" allLabel="All quizzes" total={searched.length} shown={shown.length}
              sorts={CLASS_QUIZ_SORTS} sort={sort} onSort={setSort}/>
          </>
        )}
        <span className="cls-bar-end">
          <button className="button button-secondary cls-add" type="button" onClick={() => setAdding(true)}><Link2 size={16} aria-hidden="true"/>Add existing</button>
          <button className="button button-primary" type="button" onClick={() => go(`/?admin=create&classroom=${encodeURIComponent(code)}`)}>
            <Plus size={16} aria-hidden="true"/>Create quiz
          </button>
          <SettingsGear label="Quiz settings" title="This classroom's quizzes">
            <SwitchRow checked={classroom.quizAutoApprove}
              onChange={(value) => onSettings({ quizAutoApprove: value }, value ? 'Class students are let into its quizzes at once.' : 'Class students now wait for your approval on each quiz.')}
              title="Let class students in without approval"
              description={classroom.quizAutoApprove ? 'Students in this classroom are in a quiz as soon as they open it.' : 'They wait for you on each quiz, as anyone else does.'}/>
          </SettingsGear>
        </span>
      </div>
      {onlyArchived && shown.length > 0 && <p className="cls-panel-note">Archived quizzes are hidden from students. Restore one (⋮) to show it again.</p>}
      {inClass.length === 0 ? (
        <div className="cls-panel-empty">
          <ClipboardList size={22} aria-hidden="true"/>
          <p>No quizzes in this classroom yet. Create one, or add a quiz you made before.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="cls-panel-empty">
          <p>{!text && filters.length === 1 && filters[0] === 'current' ? 'Every quiz in this classroom is archived.' : 'No quiz matches this search or filter.'}</p>
          <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Show all quizzes</button>
        </div>
      ) : (
        <ul className="cls-items">
          {shown.map((test) => {
            const state = stateOf(test);
            const status = statusOf(test).id;
            const step = nextStepOf(test);
            const StepIcon = STEP_ICONS[step.id];
            const registered = test.registrationCount || 0;
            const handedIn = Math.min(registered, test.submittedCount || 0);
            return (
              <li key={test.code} className={`cls-item cls-quiz is-${status}`}>
                <a className="cls-item-main cls-item-link" href={`/?admin=${encodeURIComponent(test.code)}`} onClick={follow(`/?admin=${encodeURIComponent(test.code)}`)}>
                  <strong>{test.title}</strong>
                  <small>{quizLine(test, state)}</small>
                  {/* How many of those in it handed in: a bar once anyone is in it. */}
                  {registered > 0 && (
                    <span className="cls-meter" role="img" aria-label={`${handedIn} of ${registered} handed in`}>
                      <span style={{ width: `${Math.round((handedIn / registered) * 100)}%` }}/>
                    </span>
                  )}
                </a>
                <span className="cls-item-actions">
                  <a className="button button-tinted button-small cls-step" href={step.url} onClick={follow(step.url)}>
                    <StepIcon size={14} aria-hidden="true"/>{step.label}<span className="sr-only"> {test.title}</span>
                  </a>
                  <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${test.title}`}/>} trigger="icon" items={[
                    test.archivedAt
                      ? { label: 'Restore from archive', icon: ArchiveRestore, tone: 'ok', onSelect: () => archive(test, false) }
                      : { label: 'Archive', icon: Archive, onSelect: () => archive(test, true) },
                    { label: 'Remove from classroom', icon: Unlink, onSelect: () => unlink(test) }
                  ]}/>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {adding && (
        <LinkDialog title="Add quizzes to this classroom" confirmLabel="Add" showToast={showToast} onClose={() => setAdding(false)}
          emptyText="Every quiz you have is already in this classroom."
          views={QUIZ_VIEWS} groups={PICK_GROUPS} filterIcons={PICK_ICONS}
          note={(current) => (current === 'archived' ? 'Archived quizzes stay archived when added: you see them under Archived here, students do not until you restore one.' : '')}
          items={others.map((test) => ({
            ...test,
            id: test.code,
            title: test.title,
            detail: [stateOf(test).text, test.archivedAt ? `archived ${shortDateTime(test.archivedAt)}` : null, test.classCode ? 'in another classroom' : null, test.code].filter(Boolean).join(' · ')
          }))}
          onConfirm={async (codes, picked) => {
            await post(`/api/admin/classrooms/${encodeURIComponent(code)}/quizzes`, { codes });
            dropCached(TEACHER_CLASSES);
            await refresh();
            setAdding(false);
            const old = picked.filter((test) => test.archivedAt).length;
            showToast(`${plural(codes.length, 'quiz', 'quizzes')} added${old ? `, ${old} of them archived` : ''}.`, 'success');
            if (old && old === codes.length) setFilters(['archived']);
          }}/>
      )}
    </div>
  );
}

const STUDENT_GROUPS = [
  { id: 'live', title: 'Open now' },
  { id: 'upcoming', title: 'Coming up' },
  { id: 'closed', title: 'Finished' }
];

/** What a student does next with a quiz: start, carry on, see their result - or nothing (missed). */
function nextStep(quiz) {
  const handedIn = quiz.mine?.attempt === 'submitted';
  if (quiz.state === 'closed') return handedIn ? { label: 'See result', url: `/?result=${encodeURIComponent(quiz.code)}` } : { note: quiz.mine?.attempt ? 'Not handed in' : 'Missed' };
  if (handedIn) return { note: 'Handed in' };
  if (quiz.state === 'live') return { label: quiz.mine?.attempt === 'in_progress' ? 'Continue' : 'Start', url: `/?test=${encodeURIComponent(quiz.code)}`, primary: true };
  return { label: 'Open', url: `/?test=${encodeURIComponent(quiz.code)}` };
}

function whenOf(quiz) {
  if (quiz.state === 'closed') return `Ended ${shortDateTime(quiz.closedAt)}`;
  if (quiz.state === 'live') return quiz.endsAt ? `Ends ${shortDateTime(quiz.endsAt)}` : quiz.durationMinutes ? `${quiz.durationMinutes} min` : 'Open now';
  return quiz.opensAt ? `Starts ${shortDateTime(quiz.opensAt)}` : 'Your teacher starts it in class';
}

/** A student's quizzes in the class: open now, coming up, and finished - each with its next step. */
export function StudentQuizzes({ quizzes, go }) {
  if (!quizzes.length) {
    return <div className="card cls-panel"><div className="cls-panel-empty"><ClipboardList size={22} aria-hidden="true"/><p>No quizzes in this classroom yet.</p></div></div>;
  }
  const open = (url) => (event) => { event.preventDefault(); go(url); };
  return (
    <div className="card cls-panel">
      {STUDENT_GROUPS.map((group) => {
        const items = quizzes.filter((quiz) => quiz.state === group.id);
        if (!items.length) return null;
        return (
          <section key={group.id} className="cls-section" aria-label={group.title}>
            <h2 className="cls-section-title">{group.title}<span className="cls-section-count">{items.length}</span></h2>
            <ul className="cls-items">
              {items.map((quiz) => {
                const step = nextStep(quiz);
                return (
                  <li key={quiz.code} className="cls-item">
                    <span className={`cls-state-dot is-${quiz.state === 'live' ? 'live' : quiz.state === 'closed' ? 'done' : 'soon'}`} aria-hidden="true"/>
                    <span className="cls-item-main">
                      <strong>{quiz.title}</strong>
                      <small>{whenOf(quiz)}</small>
                    </span>
                    <span className="cls-item-actions">
                      {step.url ? (
                        <a className={`button button-small ${step.primary ? 'button-primary' : 'button-secondary'}`} href={step.url} onClick={open(step.url)}>
                          {step.label}<span className="sr-only"> {quiz.title}</span>
                        </a>
                      ) : <span className="cls-item-note">{step.note}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
