import { useEffect, useId, useState } from 'react';
import { Check, Download, ExternalLink, Hourglass, LogIn, Send, Undo2, X } from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { loadCached } from '../../lib/cache.js';
import { dateTime, shortDateTime } from '../../lib/format.js';
import { getBrowserLocation } from '../../lib/geo.js';
import { sizeLabel } from '../../lib/image-compress.js';
import { InfoTip } from '../../components/InfoTip.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { MAX_HANDIN_FILES, kindOfName, kindsSentence } from '../../../../src/domain/file-types.js';
import {
  LOCATION_WORDS, MY_ASSIGNMENTS, MY_STATUS, STATE_WORDS, attachmentUrl, dateFacts, myFileUrl, studentAssignmentPath
} from '../../lib/assignment-paths.js';
import { MaterialText } from '../classroom/MaterialText.jsx';
import { StatusChip } from './HandIns.jsx';
import { GroupButton } from './StudentGroup.jsx';
import { FileDrop, FileKindIcon, UploadRows, useUploads } from './uploads.jsx';

const MB = 1024 * 1024;
const usedBytes = (files = []) => files.reduce((sum, file) => sum + (file.bytes || 0), 0);

/** My assignments asked again behind what shows - not dropped, which would leave the list under a popup empty. */
function refreshMyAssignments() {
  loadCached(MY_ASSIGNMENTS, { force: true }).catch(() => {});
}

/** What the student (or their group) can do with the work now, and whether there is any work to show. */
function workFacts(data) {
  const { assignment, submission, group, me } = data;
  const grouped = assignment.mode === 'group';
  const canWork = ['open', 'late'].includes(assignment.state) && (!grouped || Boolean(group?.ready));
  const draft = !submission || submission.status === 'draft';
  const done = grouped && (submission?.done || []).includes(me);
  const files = submission?.files || [];
  return {
    grouped, canWork, draft, done, files,
    canUpload: canWork && draft && !done,
    leader: grouped ? Boolean(group?.isLeader) : true,
    shows: assignment.state !== 'scheduled' && (canWork || files.length > 0 || submission?.status === 'returned')
  };
}

/** Where the work stands, as the student's own lists say it - only once there is something to say. */
function myStatus({ assignment, submission }) {
  if (submission?.status === 'returned') return 'returned';
  if (submission && submission.status !== 'draft') return submission.late ? 'late' : 'handed_in';
  if (assignment.state === 'closed') return 'missed';
  return submission?.files?.length ? 'draft' : null;
}

/** Where the work stands, in a sentence. */
function workLine(submission, assignment) {
  if (!submission || submission.status === 'draft') {
    if (assignment.state === 'closed') return 'Not handed in. The assignment is closed.';
    return submission?.files.length ? 'Uploaded, not handed in yet.' : 'Nothing handed in yet.';
  }
  if (submission.status === 'returned') return `Returned ${dateTime(submission.returnedAt)}.`;
  const when = submission.auto ? `Handed in for you when the assignment closed, ${dateTime(submission.submittedAt)}` : `Handed in ${dateTime(submission.submittedAt)}`;
  return `${when}${submission.late ? ' - late' : ''}.`;
}

/** What to do next, and why something is not there yet - for the (i), not the page. */
function nowNotes(data, work) {
  const { assignment, submission, group } = data;
  if (assignment.state === 'scheduled') return [`Opens ${dateTime(assignment.opensAt)}. Come back then to hand in.`];
  if (work.grouped && !group) return ['Create a group or join one first (the Group button): your group hands in together.'];
  if (work.grouped && !group.ready) {
    return [group.status === 'pending' ? 'Your group is frozen and waiting for your teacher\'s approval.'
      : group.isLeader ? 'Freeze your group (the Group button) once it is complete, to start uploading.'
        : 'Your group admin freezes the group once it is complete; then you can upload your part.'];
  }
  const notes = [workLine(submission, assignment)];
  if (work.canWork && work.grouped && work.draft) {
    if (!work.leader) notes.push('Your group admin hands in for everyone. Press Done when your part is ready.');
    else {
      const notDone = group.members.filter((member) => !(submission?.done || []).includes(member.email));
      if (notDone.length && work.files.length) notes.push(`Not done yet: ${notDone.map((member) => member.name).join(', ')}. You can still hand in; your teacher sees who was not done.`);
    }
  }
  if (work.canUpload && usedBytes(work.files) >= assignment.spaceMB * MB) notes.push(`The ${assignment.spaceMB} MB space is full: remove a file to add another.`);
  if (submission?.location) notes.push(`${LOCATION_WORDS[submission.location.result] || submission.location.result}.`);
  return notes;
}

/** Everything about the assignment that is not the brief or the work: where it is from, its dates and marks, what it takes, its groups, and what to do next. */
function aboutItems(data, work) {
  const { assignment } = data;
  const items = [];
  if (assignment.classTitle || assignment.ownerName) items.push({ title: assignment.classTitle || assignment.ownerName, text: assignment.classTitle ? assignment.ownerName : '' });
  items.push({ title: STATE_WORDS[assignment.state].label, text: `${dateFacts(assignment)}${assignment.marks ? ` · out of ${assignment.marks} marks` : ''}` });
  items.push({ title: 'Hand in', text: `${kindsSentence(assignment.accept)} · as many files as fit in ${assignment.spaceMB} MB` });
  if (work.grouped) {
    const rules = assignment.groups;
    const size = rules.min === rules.max ? `${rules.min}` : `${rules.min} to ${rules.max}`;
    const made = rules.formedBy === 'students_approve' ? ', approved by your teacher' : rules.formedBy === 'teacher' ? ', made by your teacher' : '';
    const closes = Date.now() <= Date.parse(assignment.groupsCloseAt) ? `close ${shortDateTime(assignment.groupsCloseAt)}` : 'closed';
    items.push({ title: 'Groups', text: `Of ${size}${made} · ${closes}` });
  }
  if (assignment.classWork && !data.locationExcepted) items.push({ title: 'Class work', text: 'Hand it in from the classroom: your location is checked when you press Hand in.' });
  const now = nowNotes(data, work);
  if (now.length) items.push({ title: work.grouped ? 'Your group\'s work' : 'Your work', text: now.join(' ') });
  return items;
}

/** The work: its files, those on their way, Done (in a group), Hand in and Take back - and, once returned, the marks. No sentences: those are in the (i). */
function WorkPanel({ data, work, onReply, showToast }) {
  const { assignment, submission, group, me } = data;
  const [busy, setBusy] = useState('');
  const code = assignment.code;
  const path = studentAssignmentPath(code);
  const { grouped, canWork, draft, done, canUpload, files, leader } = work;
  const uploads = useUploads({
    urlFor: (uploadId) => `${path}/files/${encodeURIComponent(uploadId)}`,
    onSent: async (reply) => { onReply(reply); refreshMyAssignments(); },
    showToast
  });
  // Any number of files, until the space is full - counting those on their way.
  const sending = uploads.items.filter((item) => item.state !== 'failed').reduce((sum, item) => sum + item.size, 0);
  const spaceLeft = Math.max(0, assignment.spaceMB * MB - usedBytes(files) - sending);
  const room = Math.max(0, MAX_HANDIN_FILES - files.length - uploads.items.length);
  const handsIn = leader && draft && files.length > 0;
  const takesBack = leader && submission?.status === 'submitted';
  const run = async (label, action, doneText) => {
    setBusy(label);
    try {
      onReply(await action());
      refreshMyAssignments();
      if (doneText) showToast(doneText, 'success');
    } catch (error) { showToast(error.message); } finally { setBusy(''); }
  };
  const handIn = async () => {
    let location;
    if (assignment.classWork && !data.locationExcepted) {
      setBusy('Checking your location…');
      try {
        const reading = await getBrowserLocation();
        location = { latitude: reading.latitude, longitude: reading.longitude, accuracyMeters: reading.accuracyMeters };
      } catch (error) {
        setBusy('');
        showToast(error.message);
        return;
      }
    }
    await run('Handing in…', () => post(`${path}/submit`, { location }), grouped ? 'Handed in for your group.' : 'Handed in.');
  };

  return (
    <section className="asg-view-work" aria-label={grouped ? 'Your group\'s work' : 'Your work'}>
      {submission?.status === 'returned' && (
        <div className="asg-returned">
          {submission.marks !== null && submission.marks !== undefined && <p className="asg-score"><strong>{submission.marks}</strong>{assignment.marks ? <span> / {assignment.marks}</span> : null}</p>}
          {submission.feedback && <p className="asg-feedback-text">{submission.feedback}</p>}
          {submission.note && <p className="asg-note">For you: {submission.note}</p>}
        </div>
      )}
      {files.length > 0 && (
        <ul className="asg-files">
          {files.map((file) => {
            const mine = !grouped || file.uploadedBy === me || group?.isLeader;
            return (
              <li key={file.id} className="asg-file">
                <FileKindIcon name={file.name}/>
                <span className="asg-file-main">
                  <a className="asg-file-name" href={myFileUrl(code, file.id)} target="_blank" rel="noopener noreferrer">{file.name}</a>
                  <small>{sizeLabel(file.bytes)}{grouped && file.uploaderName ? ` · ${file.uploaderName}` : ''}</small>
                </span>
                <span className="asg-file-actions">
                  <a className="icon-button" href={myFileUrl(code, file.id, { download: true })} aria-label={`Download ${file.name}`} data-tip="Download"><Download size={15} aria-hidden="true"/></a>
                  {canWork && draft && mine && !(grouped && (submission?.done || []).includes(file.uploadedBy) && !group?.isLeader) && (
                    <button type="button" className="icon-button asg-file-remove" aria-label={`Remove ${file.name}`} data-tip="Remove" disabled={Boolean(busy)}
                      onClick={() => run('Removing…', () => api(`${path}/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' }))}>
                      <X size={15} aria-hidden="true"/>
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <UploadRows uploads={uploads}/>
      {canUpload && room > 0 && spaceLeft > 0 && (
        <FileDrop accept={assignment.accept} spaceLeft={spaceLeft} maxFiles={room} onFiles={uploads.add} showToast={showToast}
          title={files.length ? 'Add more files' : grouped ? 'Add your part' : 'Add your work'}/>
      )}
      {canWork && ((grouped && draft) || handsIn || takesBack) && (
        <div className="asg-work-actions">
          {grouped && draft && (
            <button className={`button ${done ? 'button-secondary' : 'button-tinted'}`} type="button" disabled={Boolean(busy) || uploads.busy}
              onClick={() => run('Saving…', () => post(`${path}/done`, { done: !done }), done ? 'Marked as still working.' : 'Your part is done.')}>
              {done ? <><Undo2 size={15} aria-hidden="true"/>Not done yet</> : <><Check size={15} aria-hidden="true"/>Done with my part</>}
            </button>
          )}
          {handsIn && (
            <button className="button button-primary" type="button" disabled={Boolean(busy) || uploads.busy} onClick={handIn}>
              <Send size={15} aria-hidden="true"/>{busy || (grouped ? 'Hand in for the group' : 'Hand in')}
            </button>
          )}
          {takesBack && (
            <button className="button button-secondary" type="button" disabled={Boolean(busy)} onClick={() => run('Taking back…', () => post(`${path}/unsubmit`), 'Taken back. Change it and hand it in again.')}>
              <Undo2 size={15} aria-hidden="true"/>{busy || 'Take back'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One assignment for a student, kept minimal: its title with an (i) holding
 * everything else about it, one line of where it stands, the Group button
 * (done in groups), the brief, and the work at the bottom under it.
 * The same in the popup over a list and on the page its link opens (`top`:
 * that page's way back).
 */
export function AssignmentView({ data, onReply, showToast, inPopup = false, top = null }) {
  const { assignment } = data;
  const titleId = useId();
  const state = STATE_WORDS[assignment.state];
  const work = workFacts(data);
  const status = myStatus(data);
  const Title = inPopup ? 'h2' : 'h1';
  const groupButton = work.grouped && assignment.state !== 'scheduled' ? <GroupButton data={data} onReply={onReply} showToast={showToast}/> : null;
  const brief = Boolean(assignment.instructions || assignment.attachments.length);
  return (
    <article className={`asg-view ${inPopup ? 'is-popup' : 'is-page'}`} aria-labelledby={titleId}>
      <header className={`asg-view-head${groupButton ? ' has-action' : ''}`}>
        {top && <div className="asg-view-top">{top}</div>}
        <div className="asg-view-title">
          <Title id={titleId}>{assignment.title}</Title>
          <InfoTip label="About this assignment">
            <span className="info-tip-list">
              {aboutItems(data, work).map((item, index) => <span key={index}><strong>{item.title}</strong>{item.text}</span>)}
            </span>
          </InfoTip>
        </div>
        <p className="asg-due">
          <span className={`asg-state is-${state.tone}`}>{state.label}</span> · {dateFacts(assignment)}
          {status && <StatusChip status={status} map={MY_STATUS}/>}
        </p>
        {groupButton}
      </header>
      {(brief || work.shows) && (
        <div className="asg-view-body">
          {brief && (
            <section className="asg-view-brief" aria-label="Brief">
              {assignment.instructions && <MaterialText text={assignment.instructions}/>}
              {/* Pictures the teacher attached, seen in the brief itself; each one's row below opens or downloads it (so the picture is only a look). */}
              {assignment.attachments.some((file) => file.inline && kindOfName(file.name) === 'pictures') && (
                <div className="asg-brief-pictures">
                  {assignment.attachments.filter((file) => file.inline && kindOfName(file.name) === 'pictures').map((file) => (
                    <a key={file.id} className="asg-brief-picture" href={attachmentUrl(assignment.code, file.id)} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">
                      <img src={attachmentUrl(assignment.code, file.id)} alt="" loading="lazy"/>
                    </a>
                  ))}
                </div>
              )}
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
                        {file.inline && <a className="icon-button" href={attachmentUrl(assignment.code, file.id)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${file.name}`} data-tip="Open"><ExternalLink size={15} aria-hidden="true"/></a>}
                        <a className="icon-button" href={attachmentUrl(assignment.code, file.id, { download: true })} aria-label={`Download ${file.name}`} data-tip="Download"><Download size={15} aria-hidden="true"/></a>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {work.shows && <WorkPanel data={data} work={work} onReply={onReply} showToast={showToast}/>}
        </div>
      )}
    </article>
  );
}

/** Not let in yet: for a classroom they are not in, asked and waiting, or Ask to join. */
export function AssignmentAccess({ data, onReply, showToast }) {
  const [asking, setAsking] = useState(false);
  const path = studentAssignmentPath(data.assignment.code);
  if (data.access.classOnly) return <p>This assignment is for a classroom you are not in. Join the classroom with its code from your teacher, then open this again.</p>;
  if (data.access.status === 'pending') return <p className="cls-join-state is-warn"><Hourglass size={18} aria-hidden="true"/>Asked to join. Your teacher will let you in.</p>;
  return (
    <>
      {data.access.status === 'rejected' && <p className="help">Your teacher turned your last request down. You can ask once more.</p>}
      <button className="button button-primary cls-join-button" type="button" disabled={asking} onClick={async () => {
        setAsking(true);
        try {
          const reply = await post(`${path}/join`);
          onReply(reply);
          refreshMyAssignments();
          showToast(reply.access.admitted ? 'You are in. Hand in your work here.' : 'Asked to join. Your teacher will let you in.', 'success');
        } catch (error) { showToast(error.message); } finally { setAsking(false); }
      }}>
        <LogIn size={17} aria-hidden="true"/>{asking ? 'Asking…' : 'Ask to join'}
      </button>
    </>
  );
}

/** An assignment opened from a list: over it, as large as the screen allows - Back, Escape, the ✕ or a click beside it closes it. */
export function AssignmentPopup({ code, onClose, showToast }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState(null);
  const path = studentAssignmentPath(code);
  useEffect(() => {
    let live = true;
    api(path).then((reply) => { if (live) setData(reply); }, (error) => { if (live) setProblem(error); });
    return () => { live = false; };
  }, [path]);
  return (
    <Modal onClose={onClose} label={data?.assignment.title || 'Assignment'} className="asg-popup">
      {/* Only this scrolls: the ✕ stays in its corner however long the brief. */}
      <div className="asg-popup-scroll">
        {problem ? (
          <div className="asg-popup-note"><h2>{problem.status === 404 ? 'This assignment does not exist.' : problem.message}</h2></div>
        ) : !data ? <Skeleton rows={4} label="Loading assignment"/>
          : !data.access.admitted ? (
            <div className="asg-popup-note">
              <h2>{data.assignment.title}</h2>
              <AssignmentAccess data={data} onReply={setData} showToast={showToast}/>
            </div>
          ) : <AssignmentView data={data} onReply={setData} showToast={showToast} inPopup/>}
      </div>
    </Modal>
  );
}
