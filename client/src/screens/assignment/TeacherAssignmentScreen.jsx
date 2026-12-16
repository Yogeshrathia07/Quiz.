import { useState } from 'react';
import {
  ArrowLeft, Check, ClipboardList, Copy, Download, FileText, MapPin, MoreVertical, QrCode, School, UserPlus, Users, X
} from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { copyText, shortDateTime } from '../../lib/format.js';
import { sizeLabel } from '../../lib/image-compress.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { InfoTip } from '../../components/InfoTip.jsx';
import { AddStudentsDialog } from '../../components/AddStudentsDialog.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { FILE_KIND_IDS, kindsSentence } from '../../../../src/domain/file-types.js';
import {
  ASSIGNMENTS_URL, STATE_WORDS, TEACHER_ASSIGNMENTS, attachmentUrl, dateFacts, dueLine, plural, teacherAssignmentPath, teacherAssignmentUrl
} from '../../lib/assignment-paths.js';
import { classroomUrl } from '../../lib/classroom-paths.js';
import { MaterialText } from '../classroom/MaterialText.jsx';
import { HandInsPanel } from './HandIns.jsx';
import { TeacherGroups } from './TeacherGroups.jsx';
import { useAssignmentActions } from './AssignmentsScreen.jsx';
import { FileDrop, FileKindIcon, UploadRows, useUploads } from './uploads.jsx';

/**
 * The assignment's link and QR - for one outside a classroom, the only way
 * students reach it (there is no typing in a code): the QR, then the link.
 */
function InviteDialog({ assignment, link, onClose, onCopy }) {
  return (
    <Modal onClose={onClose} label={`Share ${assignment.title}`} className="cls-dialog cls-qr-dialog">
      <h2>Share this assignment</h2>
      <p className="cls-qr-help">Students scan it, or open the link, and sign in with their college account.</p>
      <img className="cls-qr" src={`${teacherAssignmentPath(assignment.code)}/qr.svg`} alt={`QR code that opens ${assignment.title}`} width="320" height="320"/>
      <div className="cls-qr-link">
        <span title={link}>{link}</span>
        <button className="button button-secondary button-small" type="button" onClick={() => onCopy(link, 'Link')}><Copy size={15} aria-hidden="true"/>Copy link</button>
      </div>
      {!assignment.autoApprove && <p className="cls-qr-note">Students who open it wait until you let them in (Students tab).</p>}
    </Modal>
  );
}

/** Who may hand in to an assignment outside a classroom: those waiting for the teacher, those let in, and adding them by name or from a list. */
function PeoplePanel({ assignment, showToast, onChanged }) {
  const path = `${teacherAssignmentPath(assignment.code)}/people`;
  const reply = useCached(path);
  const [adding, setAdding] = useState(false);
  const people = reply.data?.people;
  const decide = async (action, emails, done) => {
    try {
      await post(`${path}/decision`, { action, emails });
      await loadCached(path, { force: true });
      await onChanged();
      showToast(done, 'success');
    } catch (error) { showToast(error.message); }
  };
  if (!people) return reply.error ? <div className="card cls-empty is-small"><p>{reply.error.message}</p></div> : <Skeleton rows={3} label="Loading students"/>;
  const waiting = people.filter((person) => person.status === 'pending');
  const inside = people.filter((person) => person.status === 'approved');
  const row = (person, actions) => (
    <li key={person.email} className="cls-item">
      <span className="cls-item-main"><strong>{person.name}</strong><small>{person.sapId || person.email}{person.addedBy === 'teacher' ? ' · added by you' : ''}</small></span>
      <span className="cls-item-actions">{actions}</span>
    </li>
  );
  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar">
        <p className="cls-panel-lead">{assignment.autoApprove ? 'Students who open the link are let in at once.' : 'Students who open the link wait for you here.'}</p>
        <span className="cls-bar-end">
          {waiting.length > 1 && <button className="button button-secondary" type="button" onClick={() => decide('approve', waiting.map((person) => person.email), `${plural(waiting.length, 'student')} let in.`)}><Check size={16} aria-hidden="true"/>Let all in</button>}
          <button className="button button-secondary" type="button" onClick={() => setAdding(true)}><UserPlus size={16} aria-hidden="true"/>Add students</button>
        </span>
      </div>
      {waiting.length > 0 && (
        <section className="cls-section" aria-label="Waiting">
          <h2 className="cls-section-title">Waiting<span className="cls-section-count">{waiting.length}</span></h2>
          <ul className="cls-items">{waiting.map((person) => row(person, (
            <>
              <button className="button button-secondary button-small" type="button" onClick={() => decide('reject', [person.email], `${person.name} turned away.`)}><X size={14} aria-hidden="true"/>Reject</button>
              <button className="button button-primary button-small" type="button" onClick={() => decide('approve', [person.email], `${person.name} let in.`)}><Check size={14} aria-hidden="true"/>Let in</button>
            </>
          )))}</ul>
        </section>
      )}
      <section className="cls-section" aria-label="Let in">
        <h2 className="cls-section-title">Let in<span className="cls-section-count">{inside.length}</span></h2>
        {inside.length ? <ul className="cls-items">{inside.map((person) => row(person, (
          <button className="button button-danger button-small" type="button" onClick={() => decide('remove', [person.email], `${person.name} taken out. Their work stays.`)}>Take out</button>
        )))}</ul> : <p className="cls-panel-note">Nobody yet. Share the link, or add students.</p>}
      </section>
      {adding && (
        <AddStudentsDialog path={path} existing={inside.map((person) => person.email)} showToast={showToast} onClose={() => setAdding(false)}
          onAdded={async () => { await loadCached(path, { force: true }).catch(() => {}); await onChanged(); }}/>
      )}
    </div>
  );
}

/** What students read: the instructions, the teacher's own files (added and removed here), and the rules. */
function BriefPanel({ assignment, showToast, onChanged }) {
  const base = teacherAssignmentPath(assignment.code);
  const uploads = useUploads({
    urlFor: () => `${base}/attachments`,
    method: 'POST',
    onSent: async () => { await onChanged(); showToast('File added.', 'success'); },
    showToast
  });
  const remove = async (file) => {
    try {
      await api(`${base}/attachments/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
      await onChanged();
      showToast(`${file.name} removed.`, 'success');
    } catch (error) { showToast(error.message); }
  };
  const room = 10 - assignment.attachments.length - uploads.items.length;
  return (
    <div className="card cls-panel asg-brief">
      <section className="asg-brief-part" aria-label="Instructions">
        <h2 className="asg-sub">Instructions</h2>
        {assignment.instructions ? <MaterialText text={assignment.instructions}/> : <p className="help">No instructions. Add them in Edit.</p>}
      </section>
      <section className="asg-brief-part" aria-label="Your files">
        <h2 className="asg-sub">Your files</h2>
        <p className="help">A question sheet or a template: students download them from the assignment.</p>
        {assignment.attachments.length > 0 && (
          <ul className="asg-files">
            {assignment.attachments.map((file) => (
              <li key={file.id} className="asg-file">
                <FileKindIcon name={file.name}/>
                <span className="asg-file-main">
                  <a className="asg-file-name" href={attachmentUrl(assignment.code, file.id)} target="_blank" rel="noopener noreferrer">{file.name}</a>
                  <small>{file.label} · {sizeLabel(file.bytes)}</small>
                </span>
                <span className="asg-file-actions">
                  <a className="icon-button" href={attachmentUrl(assignment.code, file.id, { download: true })} aria-label={`Download ${file.name}`} data-tip="Download"><Download size={15} aria-hidden="true"/></a>
                  <button type="button" className="icon-button asg-file-remove" aria-label={`Remove ${file.name}`} data-tip="Remove" onClick={() => remove(file)}><X size={15} aria-hidden="true"/></button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <UploadRows uploads={uploads}/>
        {room > 0 && <FileDrop accept={FILE_KIND_IDS} maxMB={25} maxFiles={room} onFiles={uploads.add} showToast={showToast} title="Add your files" camera={false}/>}
      </section>
      <section className="asg-brief-part" aria-label="Rules">
        <h2 className="asg-sub">Rules</h2>
        <ul className="asg-rules">
          <li>{dueLine(assignment)}</li>
          <li>Takes {kindsSentence(assignment.accept)} · as many files as fit in {assignment.spaceMB} MB</li>
          <li>{assignment.marks ? `Marked out of ${assignment.marks}` : 'Not marked'}</li>
          {assignment.mode === 'group' && <li>In groups of {assignment.groups.min === assignment.groups.max ? assignment.groups.min : `${assignment.groups.min} to ${assignment.groups.max}`}; groups close {shortDateTime(assignment.groupsCloseAt)}</li>}
          {assignment.classWork && <li>Class work: handed in from within {assignment.classWork.radiusM} m of the classroom{assignment.classWork.attendance ? ', by students marked present' : ''}</li>}
        </ul>
      </section>
    </div>
  );
}

/** One assignment, for its teacher: its hand-ins, its groups, who may hand in, and the brief. */
export function TeacherAssignmentScreen({ code, tab, go, showToast }) {
  const path = teacherAssignmentPath(code);
  const reply = useCached(path);
  const [sharing, setSharing] = useState(false);
  const refresh = async () => {
    dropCached(TEACHER_ASSIGNMENTS);
    await loadCached(path, { force: true }).catch(() => {});
  };
  const actions = useAssignmentActions({ showToast, onChanged: refresh, onDeleted: () => go(ASSIGNMENTS_URL) });
  const failed = !reply.data && reply.error;
  if (failed) {
    return (
      <section className="card cls-empty">
        <h1>{failed.status === 404 ? 'This assignment does not exist.' : failed.message}</h1>
        <button className="button button-primary" type="button" onClick={() => go(ASSIGNMENTS_URL)}>Back to Assignments</button>
      </section>
    );
  }
  if (!reply.data) return <Skeleton rows={4} label="Loading assignment"/>;
  const { assignment, link } = reply.data;
  const tabs = [
    { id: 'hand-ins', label: 'Hand-ins', icon: ClipboardList },
    assignment.mode === 'group' && { id: 'groups', label: 'Groups', icon: Users, count: assignment.counts.pendingGroups },
    !assignment.classCode && { id: 'people', label: 'Students', icon: UserPlus, count: assignment.counts.pendingPeople },
    { id: 'brief', label: 'Brief', icon: FileText }
  ].filter(Boolean);
  const active = tabs.some((entry) => entry.id === tab) ? tab : 'hand-ins';
  const state = STATE_WORDS[assignment.state];
  const copy = async (text, what) => {
    try { await copyText(text); showToast(`${what} copied.`, 'success'); } catch (error) { showToast(error.message); }
  };
  const longest = tabs.reduce((word, entry) => (entry.label.length > word.length ? entry.label : word), '');

  return (
    <section className="min-page cls-page asg-page">
      <header className="cls-head">
        <div className="dashboard-topline cls-topline">
          <button className="dashboard-back" type="button" onClick={() => go(ASSIGNMENTS_URL)} aria-label="Back to Assignments" title="Back to Assignments">
            <ArrowLeft size={14} aria-hidden="true"/>Assignments
          </button>
          <span className="dashboard-topline-sep" aria-hidden="true"/>
          {assignment.classCode ? (
            <a className="cls-fact asg-class-link" href={classroomUrl(assignment.classCode, 'assignments')} onClick={(event) => { event.preventDefault(); go(classroomUrl(assignment.classCode, 'assignments')); }}>
              <School size={14} aria-hidden="true"/>{assignment.classTitle || 'Classroom'}
            </a>
          ) : (
            <button type="button" className="cls-invite" onClick={() => setSharing(true)} aria-label="Share: link and QR" data-tip="Share: link and QR"><QrCode size={15} aria-hidden="true"/></button>
          )}
          {assignment.classWork && <span className="cls-fact"><MapPin size={14} aria-hidden="true"/>Class work</span>}
          {assignment.archivedAt && <span className="cls-pill">Archived</span>}
        </div>
        <div className="cls-head-main">
          {/* Its title; where it stands, its dates and its hand-ins are behind the (i) beside it. */}
          <div className="cls-head-copy asg-head-title">
            <h1>{assignment.title}</h1>
            <InfoTip label="About this assignment">
              <span className="info-tip-list">
                <span><strong>{state.label}</strong>{dateFacts(assignment)}</span>
                <span>{assignment.counts.people ? `${assignment.counts.handedIn} of ${assignment.counts.people} handed in` : plural(assignment.counts.handedIn, 'hand-in')}{assignment.counts.toMark ? ` · ${assignment.counts.toMark} to mark` : ''}</span>
              </span>
            </InfoTip>
          </div>
          <nav className="cls-tabs" aria-label="Assignment sections">
            {tabs.map((entry) => {
              const open = active === entry.id;
              return (
                <button key={entry.id} type="button" aria-current={open ? 'page' : undefined} data-tip={open ? undefined : entry.label} onClick={() => go(teacherAssignmentUrl(code, entry.id))}>
                  <span className="cls-face"><entry.icon size={16} aria-hidden="true"/><span className="cls-word"><span>{entry.label}</span></span>
                    {entry.count > 0 && <span className="cls-tab-count" aria-label={`${entry.count} waiting`}>{entry.count}</span>}</span>
                  <span className="cls-face cls-face-sizer" aria-hidden="true"><entry.icon size={16}/><span className="cls-word"><span>{longest}</span></span></span>
                </button>
              );
            })}
          </nav>
          <ActionMenu label={<MoreVertical size={18} aria-label="Assignment actions"/>} trigger="icon" items={[
            !assignment.classCode && { label: 'Share link and QR', icon: QrCode, onSelect: () => setSharing(true) },
            { label: 'Copy students\' link', icon: Copy, onSelect: () => copy(link, 'Link') },
            ...actions.items(assignment)
          ].filter(Boolean)}/>
        </div>
      </header>

      {active === 'hand-ins' && <HandInsPanel assignment={assignment} showToast={showToast} onChanged={refresh}/>}
      {active === 'groups' && <TeacherGroups assignment={assignment} showToast={showToast} onChanged={refresh}/>}
      {active === 'people' && <PeoplePanel assignment={assignment} showToast={showToast} onChanged={refresh}/>}
      {active === 'brief' && <BriefPanel assignment={assignment} showToast={showToast} onChanged={refresh}/>}

      {sharing && <InviteDialog assignment={assignment} link={link} onClose={() => setSharing(false)} onCopy={copy}/>}
      {actions.dialogs}
    </section>
  );
}
