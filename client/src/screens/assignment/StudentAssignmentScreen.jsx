import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ClipboardCheck } from 'lucide-react';
import { api } from '../../lib/api.js';
import { AuthForm } from '../../components/AuthForm.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { MY_ASSIGNMENTS_URL, studentAssignmentPath } from '../../lib/assignment-paths.js';
import { AssignmentAccess, AssignmentView } from './AssignmentView.jsx';

/**
 * An assignment on a page of its own - where its link and QR open: signing
 * in, asking to be let in (one outside their classroom), then the assignment
 * itself (AssignmentView, the same as the popup over a list).
 */
export function StudentAssignmentScreen({ code, auth, onSignedIn, go, showToast }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState(null);
  const [preview, setPreview] = useState(null);
  const path = studentAssignmentPath(code);
  const signedIn = Boolean(auth?.user && !auth.user.isGuest);

  const load = useCallback(async () => {
    try {
      setData(await api(path));
      setProblem(null);
    } catch (error) { setProblem(error); }
  }, [path]);
  useEffect(() => {
    if (signedIn) { void load(); return; }
    api(`/api/assignment-preview/${encodeURIComponent(code)}`).then((reply) => setPreview(reply.assignment), (error) => setProblem(error));
  }, [signedIn, load, code]);

  // Not signed in: what it is beside the login (one under the other on a phone), so the whole page fits on one screen.
  if (!signedIn) {
    return (
      <section className={`card cls-join-page${preview ? ' is-sign-in' : ''}`}>
        <div className="cls-join-intro">
          <span className="cls-empty-icon" aria-hidden="true"><ClipboardCheck size={26}/></span>
          <p className="cls-join-kicker">Assignment</p>
          <h1>{preview?.title || (problem ? problem.message : 'Loading…')}</h1>
          {preview?.ownerName && <p className="cls-join-teacher">{preview.ownerName}{preview.classTitle ? ` · ${preview.classTitle}` : ''}</p>}
          {preview && <p className="cls-join-prompt">Log in with your college account to open it.</p>}
        </div>
        {preview && (
          <div className="cls-join-auth">
            <AuthForm microsoft={auth?.microsoft} returnTo={`/?assignment=${encodeURIComponent(code)}`} onSignedIn={onSignedIn} showToast={showToast} compact sideBySide/>
          </div>
        )}
      </section>
    );
  }
  if (problem) {
    return (
      <section className="card cls-empty">
        <h1>{problem.status === 404 ? 'This assignment does not exist.' : problem.message}</h1>
        <p>{problem.status === 404 ? 'Check the link with your teacher. It may have been removed.' : ''}</p>
        <button className="button button-primary" type="button" onClick={() => go(MY_ASSIGNMENTS_URL)}>My assignments</button>
      </section>
    );
  }
  if (!data) return <Skeleton rows={4} label="Loading assignment"/>;

  if (!data.access.admitted) {
    return (
      <section className="card cls-join-page">
        <span className="cls-empty-icon" aria-hidden="true"><ClipboardCheck size={26}/></span>
        <p className="cls-join-kicker">Assignment</p>
        <h1>{data.assignment.title}</h1>
        {data.assignment.ownerName && <p className="cls-join-teacher">{data.assignment.ownerName}{data.assignment.classTitle ? ` · ${data.assignment.classTitle}` : ''}</p>}
        <div className="cls-join-body"><AssignmentAccess data={data} onReply={setData} showToast={showToast}/></div>
      </section>
    );
  }

  return (
    <section className="min-page cls-page asg-page">
      <div className="card asg-page-card">
        <AssignmentView data={data} onReply={setData} showToast={showToast} top={(
          <button className="dashboard-back" type="button" onClick={() => go(MY_ASSIGNMENTS_URL)} aria-label="Back to My assignments" title="Back to My assignments">
            <ArrowLeft size={14} aria-hidden="true"/>My assignments
          </button>
        )}/>
      </div>
    </section>
  );
}
