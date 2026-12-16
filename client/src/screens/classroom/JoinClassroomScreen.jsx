import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Hourglass, LogIn, School } from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { dropCached } from '../../lib/cache.js';
import { AuthForm } from '../../components/AuthForm.jsx';
import { CLASSROOMS_URL, classroomUrl, STUDENT_CLASSES } from '../../lib/classroom-paths.js';
import { JoinCodeForm } from './JoinCodeForm.jsx';

/**
 * What a classroom's join link and QR open: the class's name and teacher,
 * then - signed in with a student account - Join. Someone already in it goes
 * straight in; a request waiting for the teacher says so.
 */
export function JoinClassroomScreen({ joinCode, auth, onSignedIn, go, showToast }) {
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const who = auth?.user?.email || '';

  const load = useCallback(async () => {
    try {
      setPreview(await api(`/api/classroom-join/${encodeURIComponent(joinCode)}`));
      setProblem('');
    } catch (error) {
      setPreview(null);
      setProblem(error.message);
    }
  }, [joinCode]);
  // Asked again once someone signs in: where they stand in the class is theirs.
  useEffect(() => { void load(); }, [load, who]);

  const join = async () => {
    setBusy(true);
    try {
      const reply = await post(`/api/classroom-join/${encodeURIComponent(joinCode)}`);
      dropCached(STUDENT_CLASSES);
      if (reply.membership.status === 'active') {
        showToast('You joined the classroom.', 'success');
        go(classroomUrl(reply.classroom.code));
      } else {
        await load();
      }
    } catch (error) { showToast(error.message); } finally { setBusy(false); }
  };

  if (problem) {
    return (
      <section className="card cls-join-page">
        <span className="cls-empty-icon" aria-hidden="true"><School size={26}/></span>
        <h1>Join a classroom</h1>
        <p className="cls-join-problem">{problem}</p>
        {auth?.user?.role === 'student' && <JoinCodeForm onJoined={(reply) => { dropCached(STUDENT_CLASSES); go(classroomUrl(reply.classroom.code)); }} showToast={showToast}/>}
      </section>
    );
  }
  if (!preview) return <section className="card cls-join-page"><p className="help">Loading…</p></section>;

  const { classroom, membership, open, isOwner } = preview;
  const status = membership?.status;
  // Not signed in: what it is beside the login (one under the other on a phone), so the whole page fits on one screen.
  if (!auth?.user) {
    return (
      <section className="card cls-join-page is-sign-in">
        <div className="cls-join-intro">
          <span className="cls-empty-icon" aria-hidden="true"><School size={26}/></span>
          <p className="cls-join-kicker">Join a classroom</p>
          <h1>{classroom.title}</h1>
          {classroom.ownerName && <p className="cls-join-teacher">{classroom.ownerName}</p>}
          <p className="cls-join-prompt">Log in with your college account to join.</p>
        </div>
        <div className="cls-join-auth">
          <AuthForm microsoft={auth?.microsoft} returnTo={`/?join=${encodeURIComponent(joinCode)}`} onSignedIn={onSignedIn} showToast={showToast} compact sideBySide/>
        </div>
      </section>
    );
  }
  let body;
  if (isOwner) {
    body = (
      <>
        <p>This is your classroom. Students who open this link join it.</p>
        <button className="button button-primary" type="button" onClick={() => go(classroomUrl(classroom.code, 'students'))}>Open classroom</button>
      </>
    );
  } else if (auth.user.role !== 'student' || auth.user.isGuest) {
    body = <p>Classrooms are joined with a student college account.</p>;
  } else if (status === 'active') {
    body = (
      <>
        <p className="cls-join-state is-ok"><CheckCircle2 size={18} aria-hidden="true"/>You are in this classroom.</p>
        <button className="button button-primary" type="button" onClick={() => go(classroomUrl(classroom.code))}>Open classroom</button>
      </>
    );
  } else if (status === 'pending') {
    body = (
      <>
        <p className="cls-join-state is-warn"><Hourglass size={18} aria-hidden="true"/>Asked to join. Your teacher will let you in.</p>
        <button className="button button-secondary" type="button" onClick={() => go(CLASSROOMS_URL)}>My classrooms</button>
      </>
    );
  } else if (!open) {
    body = <p>This classroom is not taking new students. Ask your teacher.</p>;
  } else {
    body = (
      <button className="button button-primary cls-join-button" type="button" disabled={busy} onClick={join}>
        <LogIn size={17} aria-hidden="true"/>{busy ? 'Joining…' : 'Join classroom'}
      </button>
    );
  }

  return (
    <section className="card cls-join-page">
      <span className="cls-empty-icon" aria-hidden="true"><School size={26}/></span>
      <p className="cls-join-kicker">Join a classroom</p>
      <h1>{classroom.title}</h1>
      {classroom.ownerName && <p className="cls-join-teacher">{classroom.ownerName}</p>}
      <div className="cls-join-body">{body}</div>
    </section>
  );
}
