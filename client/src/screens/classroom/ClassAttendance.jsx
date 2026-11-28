import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, Link2, MoreVertical, QrCode, Unlink, UserCheck } from 'lucide-react';
import { api, downloadFile, post } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { shortDateTime } from '../../lib/format.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { Stepper } from '../../components/FormControls.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { plural, TEACHER_CLASSES } from '../../lib/classroom-paths.js';
import { sessionUrl } from '../attendance/attendance-paths.js';
import { LinkDialog } from './LinkDialog.jsx';
import { SettingsGear } from './SettingsGear.jsx';
import { SHORT_PERCENT_MAX, SHORT_PERCENT_MIN } from '../../../../src/domain/classroom.js';

const SESSIONS = '/api/admin/attendance';

/** Where short attendance starts: saved a moment after the last change, not on every tap. */
function ShortPercentField({ value, onSave }) {
  const [draft, setDraft] = useState(value);
  const save = useRef(onSave);
  save.current = onSave;
  useEffect(() => { setDraft(value); }, [value]);
  useEffect(() => {
    if (draft === '' || Number(draft) === value) return undefined;
    const timer = window.setTimeout(() => save.current(Number(draft)), 600);
    return () => window.clearTimeout(timer);
  }, [draft, value]);
  return (
    <Stepper id="cls-short-percent" label="Short attendance below" value={draft} min={SHORT_PERCENT_MIN} max={SHORT_PERCENT_MAX} step={5} unit="%"
      presets={[[60, '60%'], [70, '70%'], [75, '75%'], [80, '80%']]} onChange={setDraft}
      info="Students under it show in amber, in the Students filter, on their own page and in the register."/>
  );
}

/**
 * The class's attendance sessions for its teacher. Take attendance opens a
 * session already in the class: its absent list is everyone in the class who
 * did not mark. Add earlier sessions brings in ones taken before the class
 * existed; the register downloads them all as one sheet.
 */
export function TeacherAttendance({ code, classroom, go, onChange, onSettings, showToast }) {
  const reply = useCached(SESSIONS);
  const [adding, setAdding] = useState(false);
  const sessions = reply.data?.sessions;
  if (!sessions) {
    if (reply.error) return <div className="card cls-empty is-small"><p>{reply.error.message}</p></div>;
    return <Skeleton rows={3} label="Loading attendance"/>;
  }
  const inClass = sessions.filter((session) => session.classCode === code);
  const others = sessions.filter((session) => session.classCode !== code);
  const refresh = async () => {
    await loadCached(SESSIONS, { force: true }).catch(() => {});
    await onChange();
  };
  const unlink = async (session) => {
    try {
      await api(`/api/admin/classrooms/${encodeURIComponent(code)}/sessions/${encodeURIComponent(session.code)}`, { method: 'DELETE' });
      await refresh();
      showToast(`${session.title} (${shortDateTime(session.createdAt)}) is no longer in this classroom.`, 'success');
    } catch (error) { showToast(error.message); }
  };
  const register = async () => {
    try {
      const query = new URLSearchParams({ codes: inClass.map((session) => session.code).join(','), min: String(classroom.shortPercent) });
      await downloadFile(`/api/admin/attendance-register.xlsx?${query}`, `${classroom.title}-attendance.xlsx`);
    } catch (error) { showToast(error.message); }
  };
  const open = (session) => (event) => { event.preventDefault(); go(sessionUrl(session.code)); };

  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar">
        <p className="cls-panel-lead">Each session&apos;s absent list is everyone in the class who did not mark. Short attendance: under {classroom.shortPercent}%.</p>
        {inClass.length > 0 && <button className="button button-secondary" type="button" onClick={register}><Download size={16} aria-hidden="true"/>Register</button>}
        <button className="button button-secondary" type="button" onClick={() => setAdding(true)}><Link2 size={16} aria-hidden="true"/>Add earlier</button>
        <button className="button button-primary cls-add" type="button" onClick={() => go(`/?admin=attendance&new=1&classroom=${encodeURIComponent(code)}`)}>
          <QrCode size={16} aria-hidden="true"/>Take attendance
        </button>
        <SettingsGear label="Attendance settings" title="This classroom's attendance">
          <ShortPercentField value={classroom.shortPercent} onSave={(value) => onSettings({ shortPercent: value }, `Short attendance is now under ${value}%.`)}/>
        </SettingsGear>
      </div>
      {inClass.length === 0 ? (
        <div className="cls-panel-empty">
          <UserCheck size={22} aria-hidden="true"/>
          <p>No attendance in this classroom yet. Take attendance to show a QR in class.</p>
        </div>
      ) : (
        <ul className="cls-items">
          {inClass.map((session) => (
            <li key={session.code} className="cls-item">
              <span className={`cls-state-dot is-${session.isOpen ? 'live' : 'done'}`} aria-hidden="true"/>
              <a className="cls-item-main cls-item-link" href={sessionUrl(session.code)} onClick={open(session)}>
                <strong>{session.title}</strong>
                <small>{[shortDateTime(session.createdAt), session.isOpen ? 'Open now' : null, `${session.presentCount} present`, session.pendingCount ? `${session.pendingCount} pending` : null].filter(Boolean).join(' · ')}</small>
              </a>
              <span className="cls-item-actions">
                <a className="button button-secondary button-small" href={sessionUrl(session.code)} onClick={open(session)}>Open<ArrowRight size={14} aria-hidden="true"/><span className="sr-only"> {session.title}</span></a>
                <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${session.title}`}/>} trigger="icon" items={[
                  { label: 'Remove from classroom', icon: Unlink, onSelect: () => unlink(session) }
                ]}/>
              </span>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <LinkDialog title="Add earlier sessions" confirmLabel="Add" showToast={showToast} onClose={() => setAdding(false)}
          emptyText="Every attendance session you have is already in this classroom."
          items={others.map((session) => ({ id: session.code, title: session.title, detail: [shortDateTime(session.createdAt), `${session.presentCount} present`, session.classCode ? 'in another classroom' : null].filter(Boolean).join(' · ') }))}
          onConfirm={async (codes) => {
            await post(`/api/admin/classrooms/${encodeURIComponent(code)}/sessions`, { codes });
            dropCached(TEACHER_CLASSES);
            await refresh();
            setAdding(false);
            showToast(`${plural(codes.length, 'session')} added.`, 'success');
          }}/>
      )}
    </div>
  );
}

const STATUS_WORDS = { present: 'Present', pending: 'Marked', absent: 'Absent', open: 'Not marked yet' };

/** A student's own attendance in the class: their share, and each session marked or missed. */
export function StudentAttendance({ attendance, short }) {
  if (!attendance || !attendance.total) {
    return <div className="card cls-panel"><div className="cls-panel-empty"><UserCheck size={22} aria-hidden="true"/><p>No attendance taken in this classroom yet.</p></div></div>;
  }
  const isShort = attendance.percent < short;
  return (
    <div className="card cls-panel">
      <div className={`cls-share-hero${isShort ? ' is-short' : ''}`}>
        <strong>{attendance.percent}%</strong>
        <span>Present in {attendance.present} of {plural(attendance.total, 'session')}{isShort ? ` · below ${short}%` : ''}</span>
      </div>
      <ul className="cls-items">
        {attendance.sessions.map((session) => (
          <li key={session.code} className="cls-item">
            <span className={`cls-state-dot is-${session.status === 'absent' ? 'missed' : session.status === 'open' ? 'soon' : 'live'}`} aria-hidden="true"/>
            <span className="cls-item-main">
              <strong>{session.title}</strong>
              <small>{shortDateTime(session.createdAt)}{session.isOpen ? ' · open now' : ''}</small>
            </span>
            <span className={`cls-mark is-${session.status}`}>{STATUS_WORDS[session.status] || session.status}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
