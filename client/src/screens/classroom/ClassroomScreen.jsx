import { useEffect, useState } from 'react';
import {
  Archive, ArchiveRestore, ArrowLeft, BookOpen, CalendarClock, CalendarX, ClipboardCheck, ClipboardList, Hourglass, LogOut, MoreVertical, Pencil, QrCode, RefreshCw, Trash2,
  UserCheck, Users
} from 'lucide-react';
import { EXPIRY_SOON_DAYS, daysUntil, expiresIn, longDay } from '../../lib/expiry.js';
import { api, post } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { copyText } from '../../lib/format.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { CLASSROOMS_URL, classroomUrl, plural, STUDENT_CLASSES, studentClassPath, TEACHER_CLASSES, teacherClassPath } from '../../lib/classroom-paths.js';
import { ClassroomForm } from './ClassroomForm.jsx';
import { JoinQrDialog } from './JoinQrDialog.jsx';
import { MaterialsPanel } from './MaterialsPanel.jsx';
import { MembersPanel } from './MembersPanel.jsx';
import { StudentQuizzes, TeacherQuizzes } from './ClassQuizzes.jsx';
import { StudentAttendance, TeacherAttendance } from './ClassAttendance.jsx';
import { StudentAssignments, TeacherAssignments } from './ClassAssignments.jsx';

/** One class from inside: its teacher's view, or a student's. */
export function ClassroomScreen({ code, tab, open = null, auth, go, showToast }) {
  return auth.user.role === 'admin'
    ? <TeacherClassroom code={code} tab={tab} go={go} showToast={showToast}/>
    : <StudentClassroom code={code} tab={tab} open={open} go={go} showToast={showToast}/>;
}

const TEACHER_TABS = [
  { id: 'materials', label: 'Materials', icon: BookOpen },
  { id: 'students', label: 'Students', icon: Users },
  { id: 'quizzes', label: 'Quizzes', icon: ClipboardList },
  { id: 'assignments', label: 'Assignments', icon: ClipboardCheck },
  { id: 'attendance', label: 'Attendance', icon: UserCheck }
];
const STUDENT_TABS = TEACHER_TABS.filter((entry) => entry.id !== 'students');

/**
 * The class's parts, one at a time; the open one is in the address, so Back
 * and a shared link agree. A Google-style button group, as the Analysis
 * tab's view switch (classroom.css): the open part opens out in teal to show
 * its name, the others fold to their icons (the name their tip, and what a
 * screen reader says), and choosing another slides one shut and the other
 * open. Pressing one squeezes the row: it widens and squares off while the
 * ones beside it give way. Under each face, unseen, the same with the
 * longest name: every open part is that wide, so the row never jumps.
 */
function Tabs({ tabs, active, onChoose, counts = {} }) {
  const longest = tabs.reduce((word, entry) => (entry.label.length > word.length ? entry.label : word), '');
  return (
    <nav className="cls-tabs" aria-label="Classroom sections">
      {tabs.map((entry) => {
        const open = active === entry.id;
        const count = counts[entry.id] > 0 ? <span className="cls-tab-count" aria-label={`${counts[entry.id]} waiting`}>{counts[entry.id]}</span> : null;
        return (
          <button key={entry.id} type="button" aria-current={open ? 'page' : undefined} data-tip={open ? undefined : entry.label} onClick={() => onChoose(entry.id)}>
            <span className="cls-face"><entry.icon size={16} aria-hidden="true"/><span className="cls-word"><span>{entry.label}</span></span>{count}</span>
            <span className="cls-face cls-face-sizer" aria-hidden="true"><entry.icon size={16}/><span className="cls-word"><span>{longest}</span></span></span>
          </button>
        );
      })}
    </nav>
  );
}

function BackLink({ go }) {
  return (
    <button className="dashboard-back" type="button" onClick={() => go(CLASSROOMS_URL)} aria-label="Back to Classrooms" title="Back to Classrooms">
      <ArrowLeft size={14} aria-hidden="true"/>Classrooms
    </button>
  );
}

function NotFound({ go, message }) {
  return (
    <section className="card cls-empty">
      <h1>{message || 'This classroom does not exist.'}</h1>
      <p>It may have been deleted, or you are not in it.</p>
      <button className="button button-primary" type="button" onClick={() => go(CLASSROOMS_URL)}>Back to Classrooms</button>
    </section>
  );
}

/**
 * The teacher's classroom: its name and how students join it on top, then
 * Materials, Students, Quizzes and Attendance. More (⋮) holds editing it, its
 * QR, a new join code, archiving and deleting.
 */
function TeacherClassroom({ code, tab, go, showToast }) {
  const path = teacherClassPath(code);
  const reply = useCached(path);
  const [dialog, setDialog] = useState(null);
  const active = TEACHER_TABS.some((entry) => entry.id === tab) ? tab : 'materials';
  const failed = !reply.data && reply.error;
  if (failed) return failed.status === 404 ? <NotFound go={go}/> : <section className="card cls-empty"><p>{failed.message}</p></section>;
  if (!reply.data) return <Skeleton rows={4} label="Loading classroom"/>;
  const { classroom, joinUrl } = reply.data;

  const refresh = () => {
    dropCached(TEACHER_CLASSES);
    return loadCached(path, { force: true }).catch(() => {});
  };
  const change = async (body, done) => {
    try {
      await api(path, { method: 'PATCH', body: JSON.stringify(body) });
      await refresh();
      if (done) showToast(done, 'success');
    } catch (error) { showToast(error.message); }
  };
  const copy = async (text, what) => {
    try { await copyText(text); showToast(`${what} copied.`, 'success'); } catch (error) { showToast(error.message); }
  };

  const pending = classroom.counts.pending;
  const expiresSoon = classroom.expiresAt && !classroom.expired && daysUntil(classroom.expiresAt) <= EXPIRY_SOON_DAYS;

  return (
    <section className="min-page cls-page">
      <header className="cls-head">
        {/* One small line: the way back, then the class's facts - how many, who is waiting, how to join. */}
        <div className="dashboard-topline cls-topline">
          <BackLink go={go}/>
          <span className="dashboard-topline-sep" aria-hidden="true"/>
          <span className="cls-fact"><Users size={14} aria-hidden="true"/>{plural(classroom.counts.active, 'student')}</span>
          {pending > 0 && (
            <button type="button" className="cls-waiting" onClick={() => go(classroomUrl(code, 'students'))}>
              <Hourglass size={13} aria-hidden="true"/>{pending} waiting<span className="sr-only"> to join: review</span>
            </button>
          )}
          {/* How students join, as one icon: it opens the QR, the code (a tap copies it) and the link. */}
          {classroom.archivedAt ? <span className="cls-pill">Archived</span> : classroom.joinOpen ? (
            <button type="button" className="cls-invite" onClick={() => setDialog('qr')} aria-label="Invite students: join code, link and QR"
              data-tip="Invite students: code, link and QR">
              <QrCode size={15} aria-hidden="true"/>
            </button>
          ) : <span className="cls-fact">Joining closed</span>}
          {expiresSoon && (
            <button type="button" className="cls-expiring" onClick={() => setDialog('edit')} title={`Expires ${longDay(classroom.expiresAt)}: change in Edit classroom`}>
              <CalendarClock size={13} aria-hidden="true"/>{expiresIn(classroom.expiresAt)}<span className="sr-only">: change</span>
            </button>
          )}
        </div>
        <div className="cls-head-main">
          <div className="cls-head-copy">
            <h1>{classroom.title}</h1>
            {classroom.description && <p className="cls-head-text" title={classroom.description}>{classroom.description}</p>}
          </div>
          <Tabs tabs={TEACHER_TABS} active={active} onChoose={(id) => go(classroomUrl(code, id))} counts={{ students: pending }}/>
          <ActionMenu label={<MoreVertical size={18} aria-label="Classroom actions"/>} trigger="icon" items={[
            { label: 'Edit classroom', icon: Pencil, onSelect: () => setDialog('edit') },
            { label: 'Show join QR', icon: QrCode, onSelect: () => setDialog('qr') },
            { label: 'New join code', icon: RefreshCw, tone: 'warn', onSelect: () => setDialog('code') },
            classroom.archivedAt
              ? { label: 'Restore classroom', icon: ArchiveRestore, tone: 'ok', onSelect: () => change({ archived: false }, 'Classroom restored.') }
              : { label: 'Archive classroom', icon: Archive, onSelect: () => setDialog('archive') },
            { label: 'Delete classroom', icon: Trash2, danger: true, onSelect: () => setDialog('delete') }
          ]}/>
        </div>
      </header>

      {/* Its expiry came: archived, and nothing is deleted until the teacher says so. */}
      {classroom.expired && (
        <div className="cls-notice" role="status">
          <CalendarX size={18} aria-hidden="true"/>
          <p><strong>This classroom expired on {longDay(classroom.expiresAt)}</strong>
            <span>It is archived. Delete it for good, or keep it - you can set a new expiry in Edit.</span></p>
          <button className="button button-secondary button-small" type="button"
            onClick={() => change({ archived: false }, 'Classroom kept. Set a new expiry in Edit if you need one.')}>
            <ArchiveRestore size={15} aria-hidden="true"/>Keep
          </button>
          <button className="button button-danger button-small" type="button" onClick={() => setDialog('delete')}>
            <Trash2 size={15} aria-hidden="true"/>Delete…
          </button>
        </div>
      )}

      {active === 'materials' && <MaterialsPanel code={code} teacher classroom={classroom} onSettings={change} showToast={showToast}/>}
      {active === 'students' && <MembersPanel code={code} classroom={classroom} onChange={refresh} onSettings={change} showToast={showToast}/>}
      {active === 'quizzes' && <TeacherQuizzes code={code} classroom={classroom} go={go} onChange={refresh} onSettings={change} showToast={showToast}/>}
      {active === 'assignments' && <TeacherAssignments code={code} go={go} onChange={refresh} showToast={showToast}/>}
      {active === 'attendance' && <TeacherAttendance code={code} classroom={classroom} go={go} onChange={refresh} onSettings={change} showToast={showToast}/>}

      {dialog === 'edit' && (
        <Modal onClose={() => setDialog(null)} label="Edit classroom" className="cls-dialog">
          <h2>Edit classroom</h2>
          <ClassroomForm classroom={classroom} submitLabel="Save changes" onCancel={() => setDialog(null)} showToast={showToast}
            onSave={async (body) => {
              await api(path, { method: 'PATCH', body: JSON.stringify(body) });
              // Letting students in without approval lets those waiting in too: the student list is asked for again.
              if (body.autoApprove && !classroom.autoApprove) await loadCached(`${path}/members`, { force: true }).catch(() => {});
              await refresh();
              setDialog(null);
              showToast('Classroom saved.', 'success');
            }}/>
        </Modal>
      )}
      {dialog === 'qr' && <JoinQrDialog classroom={classroom} joinUrl={joinUrl} onClose={() => setDialog(null)} onCopy={copy}/>}
      {dialog === 'code' && (
        <ConfirmDialog title="Make a new join code?" confirmLabel="New code" icon={RefreshCw} onCancel={() => setDialog(null)} onConfirm={async () => {
          setDialog(null);
          try {
            await post(`${path}/join-code`);
            await refresh();
            showToast('New join code made. The old code, link and QR no longer work.', 'success');
          } catch (error) { showToast(error.message); }
        }}>
          The code {classroom.joinCode}, its link and its QR stop working at once. Students already in the class stay in it.
        </ConfirmDialog>
      )}
      {dialog === 'archive' && (
        <ConfirmDialog title="Archive this classroom?" confirmLabel="Archive" icon={Archive} onCancel={() => setDialog(null)} onConfirm={() => {
          setDialog(null);
          change({ archived: true }, 'Classroom archived.');
        }}>
          It moves to Archived, and nobody new can join. Students keep reading its materials, and you can restore it at any time.
        </ConfirmDialog>
      )}
      {dialog === 'delete' && (
        <ConfirmDialog title="Delete this classroom?" confirmLabel="Delete" icon={Trash2} tone="danger" onCancel={() => setDialog(null)} onConfirm={async () => {
          setDialog(null);
          try {
            await api(path, { method: 'DELETE' });
            dropCached(TEACHER_CLASSES);
            dropCached('/api/admin/tests');
            dropCached('/api/admin/attendance');
            go(CLASSROOMS_URL);
            showToast('Classroom deleted.', 'success');
          } catch (error) { showToast(error.message); }
        }}>
          Its student list and every note, file and link in it are deleted for good. Its quizzes and attendance sessions stay, with their marks, outside any classroom.
        </ConfirmDialog>
      )}
    </section>
  );
}

/**
 * A student's classroom: what the teacher shared, the class's quizzes with
 * where they stand on each, and their own attendance. A request the teacher
 * has not answered shows only that.
 */
function StudentClassroom({ code, tab, open, go, showToast }) {
  const path = studentClassPath(code);
  const reply = useCached(path);
  const [leaving, setLeaving] = useState(false);
  const active = STUDENT_TABS.some((entry) => entry.id === tab) ? tab : 'materials';
  const failed = !reply.data && reply.error;
  useEffect(() => { if (failed && failed.status !== 404) showToast(failed.message); }, [failed, showToast]);
  if (failed) return failed.status === 404 ? <NotFound go={go} message="You are not in this classroom."/> : <section className="card cls-empty"><p>{failed.message}</p></section>;
  if (!reply.data) return <Skeleton rows={4} label="Loading classroom"/>;
  const { classroom, membership, quizzes, attendance } = reply.data;
  const waiting = membership?.status === 'pending';

  return (
    <section className="min-page cls-page">
      <header className="cls-head">
        <div className="dashboard-topline cls-topline">
          <BackLink go={go}/>
          {classroom.ownerName && <><span className="dashboard-topline-sep" aria-hidden="true"/><span className="cls-fact">{classroom.ownerName}</span></>}
          {classroom.archivedAt && <span className="cls-pill">Archived</span>}
        </div>
        <div className="cls-head-main">
          <div className="cls-head-copy">
            <h1>{classroom.title}</h1>
            {classroom.description && <p className="cls-head-text" title={classroom.description}>{classroom.description}</p>}
          </div>
          {!waiting && <Tabs tabs={STUDENT_TABS} active={active} onChoose={(id) => go(classroomUrl(code, id))}/>}
          <ActionMenu label={<MoreVertical size={18} aria-label="Classroom actions"/>} trigger="icon" items={[
            { label: waiting ? 'Cancel my request' : 'Leave classroom', icon: LogOut, danger: true, onSelect: () => setLeaving(true) }
          ]}/>
        </div>
      </header>

      {waiting ? (
        <div className="card cls-empty">
          <span className="cls-empty-icon is-warn" aria-hidden="true"><Hourglass size={24}/></span>
          <h2>Waiting for your teacher</h2>
          <p>You asked to join this classroom. Its materials, quizzes and attendance appear here once your teacher lets you in.</p>
        </div>
      ) : (
        <>
          {active === 'materials' && <MaterialsPanel code={code} teacher={false} showToast={showToast}/>}
          {active === 'quizzes' && <StudentQuizzes quizzes={quizzes} go={go}/>}
          {active === 'assignments' && <StudentAssignments code={code} go={go} showToast={showToast} open={open}/>}
          {active === 'attendance' && <StudentAttendance attendance={attendance} short={classroom.shortPercent}/>}
        </>
      )}

      {leaving && (
        <ConfirmDialog title={waiting ? 'Cancel your request?' : 'Leave this classroom?'} confirmLabel={waiting ? 'Cancel request' : 'Leave'} icon={LogOut} tone="danger"
          onCancel={() => setLeaving(false)} onConfirm={async () => {
            setLeaving(false);
            try {
              await post(`${path}/leave`);
              dropCached(STUDENT_CLASSES);
              go(CLASSROOMS_URL);
              showToast(waiting ? 'Request cancelled.' : 'You left the classroom.', 'success');
            } catch (error) { showToast(error.message); }
          }}>
          {waiting ? 'Your teacher will not see your request any more.' : 'Its materials and quizzes are no longer yours to open. Your marks and attendance stay with your teacher. You can join again with the code.'}
        </ConfirmDialog>
      )}
    </section>
  );
}
