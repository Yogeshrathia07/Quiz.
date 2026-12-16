import { useCallback, useEffect, useState } from 'react';
import { Check, CheckCheck, Crown, Lock, MoreVertical, Pencil, Plus, Shuffle, Snowflake, Trash2, UserMinus, Users, X } from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { Stepper } from '../../components/FormControls.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { FORMED_BY, GROUP_STATUS, plural, teacherAssignmentPath } from '../../lib/assignment-paths.js';
import { StatusChip } from './HandIns.jsx';

/** A small window asking for one line of text: a group's new name, or why it is turned down. */
export function AskDialog({ title, label, value = '', confirmLabel, onConfirm, onClose, multiline = false }) {
  const [text, setText] = useState(value);
  return (
    <Modal onClose={onClose} label={title} className="cls-dialog asg-dialog asg-ask">
      <h2>{title}</h2>
      <form className="asg-form" onSubmit={(event) => { event.preventDefault(); onConfirm(text.trim()); }}>
        <label className="field-label" htmlFor="asg-ask">{label}</label>
        {multiline
          ? <textarea id="asg-ask" name="text" className="text-input" rows={3} maxLength={500} value={text} autoFocus onChange={(event) => setText(event.target.value)}/>
          : <input id="asg-ask" name="text" className="text-input" maxLength={60} value={text} autoFocus required onChange={(event) => setText(event.target.value)}/>}
        <div className="min-actions">
          <button className="button button-quiet" type="button" onClick={onClose}>Cancel</button>
          <button className="button button-primary" type="submit">{confirmLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The groups of an assignment done in groups: those frozen and waiting for
 * approval first, then every group with its people (its admin marked, and
 * who pressed Done), then everyone not in a group - put into a group by
 * hand, or into random groups of a chosen size. A frozen group can be
 * unfrozen, for its students to change it.
 */
export function TeacherGroups({ assignment, showToast, onChanged }) {
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState([]);
  const [size, setSize] = useState(assignment.groups?.max || 3);
  const [dialog, setDialog] = useState(null);
  const base = `${teacherAssignmentPath(assignment.code)}/groups`;

  const load = useCallback(async () => {
    try { setData(await api(base)); } catch (error) { showToast(error.message); }
  }, [base, showToast]);
  useEffect(() => { void load(); }, [load]);

  const run = async (action, done) => {
    try {
      const reply = await action();
      if (reply?.groups) setData(reply); else await load();
      await onChanged?.();
      if (done) showToast(typeof done === 'function' ? done(reply) : done, 'success');
      return reply;
    } catch (error) { showToast(error.message); return null; }
  };
  if (!data) return <Skeleton rows={4} label="Loading groups"/>;

  const waiting = data.groups.filter((group) => group.status === 'pending');
  const others = data.groups.filter((group) => group.status !== 'pending');
  const rules = FORMED_BY.find((entry) => entry.value === data.rules.formedBy);
  const togglePick = (email) => setPicked((current) => (current.includes(email) ? current.filter((entry) => entry !== email) : [...current, email]));

  const groupItem = (group) => (
    <li key={group.id} className={`cls-item asg-group is-${group.status}`}>
      <span className="cls-item-main">
        <strong>{group.name}</strong>
        {group.description && <small>{group.description}</small>}
        <span className="asg-row-tags">
          <StatusChip status={group.status} map={GROUP_STATUS}/>
          {!group.ready && group.status !== 'pending' && <span className="asg-tag is-warn">Cannot work yet</span>}
          {!group.frozen && !group.entryOpen && <span className="asg-tag"><Lock size={12} aria-hidden="true"/>Not taking requests</span>}
          {!group.frozen && group.asking > 0 && <span className="asg-tag is-gold">{plural(group.asking, 'student')} asking to join</span>}
          {group.work && <span className="asg-tag">{group.work.status === 'draft' ? `${plural(group.work.files, 'file')} uploaded` : 'Handed in'}</span>}
        </span>
        {group.note && <small>Turned down: {group.note}</small>}
        <ul className="asg-member-chips" aria-label={`${group.name}'s members`}>
          {group.members.map((member) => (
            <li key={member.email} className={member.done ? 'is-done' : undefined} title={member.sapId || member.email}>
              {group.leaderEmail === member.email && <Crown size={12} aria-label="Group admin"/>}
              {member.name}
              {member.done && <Check size={12} aria-label="done"/>}
            </li>
          ))}
        </ul>
      </span>
      <span className="cls-item-actions">
        {group.status === 'pending' && (
          <>
            <button className="button button-secondary button-small" type="button" onClick={() => setDialog({ kind: 'reject', group })}><X size={14} aria-hidden="true"/>Turn down</button>
            <button className="button button-primary button-small" type="button" onClick={() => run(() => post(`${base}/${group.id}/decision`, { action: 'approve' }), `${group.name} approved.`)}>
              <Check size={14} aria-hidden="true"/>Approve
            </button>
          </>
        )}
        <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${group.name}`}/>} trigger="icon" items={[
          group.status !== 'approved' && group.status !== 'pending' && { label: 'Approve', icon: Check, tone: 'ok', onSelect: () => run(() => post(`${base}/${group.id}/decision`, { action: 'approve' }), `${group.name} approved.`) },
          group.frozen && data.rules.formedBy !== 'teacher' && { label: 'Unfreeze: let students change it', icon: Snowflake, onSelect: () => run(() => post(`${base}/${group.id}/decision`, { action: 'reopen' }), `${group.name} unfrozen. Its admin can change it and freeze it again.`) },
          { label: 'Rename', icon: Pencil, onSelect: () => setDialog({ kind: 'rename', group }) },
          picked.length > 0 && { label: `Add ${plural(picked.length, 'chosen student')}`, icon: Plus, onSelect: () => run(() => api(`${base}/${group.id}`, { method: 'PATCH', body: JSON.stringify({ add: picked }) }), () => { setPicked([]); return 'Added to the group.'; }) },
          ...group.members.filter((member) => member.email !== group.leaderEmail).map((member) => ({ label: `Make ${member.name} group admin`, icon: Crown, onSelect: () => run(() => api(`${base}/${group.id}`, { method: 'PATCH', body: JSON.stringify({ leaderEmail: member.email }) }), `${member.name} is the group admin of ${group.name} now.`) })),
          ...group.members.map((member) => ({ label: `Take ${member.name} out`, icon: UserMinus, onSelect: () => run(() => api(`${base}/${group.id}`, { method: 'PATCH', body: JSON.stringify({ remove: [member.email] }) }), `${member.name} taken out of ${group.name}.`) })),
          { label: 'Delete group', icon: Trash2, danger: true, onSelect: () => setDialog({ kind: 'delete', group }) }
        ].filter(Boolean)}/>
      </span>
    </li>
  );

  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar">
        <p className="cls-panel-lead"><Users size={15} aria-hidden="true"/> {rules?.title}: groups of {data.rules.min === data.rules.max ? data.rules.min : `${data.rules.min} to ${data.rules.max}`}.</p>
        {waiting.length > 1 && (
          <span className="cls-bar-end">
            <button className="button button-secondary" type="button" onClick={() => run(() => post(`${base}/approve-all`), (reply) => `${plural(reply.approved, 'group')} approved.`)}>
              <CheckCheck size={16} aria-hidden="true"/>Approve all {waiting.length}
            </button>
          </span>
        )}
      </div>
      {waiting.length > 0 && (
        <section className="cls-section" aria-label="Waiting for approval">
          <h2 className="cls-section-title">Waiting for approval<span className="cls-section-count">{waiting.length}</span></h2>
          <ul className="cls-items">{waiting.map(groupItem)}</ul>
        </section>
      )}
      <section className="cls-section" aria-label="Groups">
        <h2 className="cls-section-title">Groups<span className="cls-section-count">{others.length}</span></h2>
        {others.length ? <ul className="cls-items">{others.map(groupItem)}</ul> : <p className="cls-panel-note">No groups yet.{data.rules.formedBy !== 'teacher' ? ' Students make them from the assignment\'s page.' : ''}</p>}
      </section>
      <section className="cls-section" aria-label="Not in a group">
        <h2 className="cls-section-title">Not in a group<span className="cls-section-count">{data.ungrouped.length}</span></h2>
        {data.ungrouped.length === 0 ? <p className="cls-panel-note">Everyone is in a group.</p> : (
          <>
            <div className="asg-ungrouped-tools">
              <button className="button button-secondary" type="button" disabled={!picked.length}
                onClick={() => run(() => post(base, { emails: picked }), () => { setPicked([]); return 'Group made.'; })}>
                <Plus size={16} aria-hidden="true"/>Make a group{picked.length ? ` of ${picked.length}` : ''}
              </button>
              <span className="asg-random">
                <Stepper id="asg-random-size" label="Random groups of" value={size} min={1} max={20} onChange={setSize}/>
                <button className="button button-secondary" type="button" onClick={() => run(() => post(`${base}/random`, { size: Number(size) }), (reply) => `${plural(reply.made, 'group')} made at random.`)}>
                  <Shuffle size={16} aria-hidden="true"/>Place everyone left
                </button>
              </span>
            </div>
            <ul className="asg-pick-list">
              {data.ungrouped.map((person) => (
                <li key={person.email}>
                  <label className="asg-pick">
                    <input type="checkbox" name="pick" checked={picked.includes(person.email)} onChange={() => togglePick(person.email)}/>
                    <span><strong>{person.name}</strong><small>{person.sapId || person.email}</small></span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {dialog?.kind === 'rename' && (
        <AskDialog title="Rename group" label="Name" value={dialog.group.name} confirmLabel="Rename" onClose={() => setDialog(null)}
          onConfirm={(name) => { const { group } = dialog; setDialog(null); void run(() => api(`${base}/${group.id}`, { method: 'PATCH', body: JSON.stringify({ name }) }), 'Group renamed.'); }}/>
      )}
      {dialog?.kind === 'reject' && (
        <AskDialog title={`Turn down ${dialog.group.name}?`} label="Why - its members see this (optional)" confirmLabel="Turn down" multiline onClose={() => setDialog(null)}
          onConfirm={(note) => { const { group } = dialog; setDialog(null); void run(() => post(`${base}/${group.id}/decision`, { action: 'reject', note }), `${group.name} turned down.`); }}/>
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog title={`Delete ${dialog.group.name}?`} confirmLabel="Delete" icon={Trash2} tone="danger" onCancel={() => setDialog(null)} onConfirm={() => {
          const { group } = dialog;
          setDialog(null);
          void run(() => api(`${base}/${group.id}`, { method: 'DELETE' }), `${group.name} deleted.`);
        }}>
          Its members are free to join another group. Files it uploaded and did not hand in are deleted; work it handed in stays, with its marks.
        </ConfirmDialog>
      )}
    </div>
  );
}
