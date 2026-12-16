import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2, Crown, EyeOff, Hourglass, Lock, LogOut, MoreVertical, Pencil, Plus, Search, Snowflake, Trash2, UserMinus, UserPlus, Users, X
} from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { loadCached } from '../../lib/cache.js';
import { shortDateTime } from '../../lib/format.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { SwitchRow } from '../../components/FormControls.jsx';
import { Modal } from '../../components/Modal.jsx';
import { MY_ASSIGNMENTS, studentAssignmentPath } from '../../lib/assignment-paths.js';
import { StatusChip } from './HandIns.jsx';

/*
 * A student's group on an assignment done in groups, behind one button at the
 * top of the assignment's page - which shows the assignment and nothing else.
 * Not in a group: Create a group or Join a group (ask its admin). In one: its
 * people, and - for its admin - who is asking to join, adding a classmate,
 * taking requests or not, showing its members or not, and Freeze once the
 * group is complete (services/assignment-groups.js).
 */

/** A group's state in the student's words: "Final" once it may work. */
const STUDENT_STATUS = {
  forming: { label: 'Forming', tone: 'muted' },
  pending: { label: 'Frozen · waiting for approval', tone: 'gold' },
  approved: { label: 'Final', tone: 'ok' },
  rejected: { label: 'Turned down', tone: 'bad' }
};
const MEMBERS_HIDDEN_NOTE = 'Off: they see only its name, its description and how many places are taken.';

/** The button at the top of the page: "Group", or the group's name - with how many are asking to join, for its admin. */
export function GroupButton({ data, onReply, showToast }) {
  const [open, setOpen] = useState(false);
  const { assignment, group } = data;
  const asking = group?.isLeader ? group.requests.length : 0;
  // Not in a group yet - and able to make or join one: the next thing to do, so it stands out.
  const needed = !group && assignment.groups.formedBy !== 'teacher' && Date.now() <= Date.parse(assignment.groupsCloseAt) && assignment.state !== 'closed';
  return (
    <>
      <button type="button" className={`button ${needed ? 'button-primary' : 'button-secondary'} asg-group-button`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Users size={16} aria-hidden="true"/>
        <span className="asg-group-button-name">{group ? group.name : 'Group'}</span>
        {asking > 0 && <span className="cls-tab-count" aria-label={`, ${asking} asking to join`}>{asking}</span>}
      </button>
      {open && <GroupDialog data={data} onReply={onReply} showToast={showToast} onClose={() => setOpen(false)}/>}
    </>
  );
}

function GroupDialog({ data, onReply, showToast, onClose }) {
  const { assignment, group } = data;
  const rules = assignment.groups;
  const path = studentAssignmentPath(assignment.code);
  const open = Date.now() <= Date.parse(assignment.groupsCloseAt) && assignment.state !== 'closed' && rules.formedBy !== 'teacher';
  const [view, setView] = useState('home');
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (action, done) => {
    setBusy(true);
    try {
      const reply = await action();
      onReply(reply);
      // Asked again, not dropped: a list under the assignment's popup stays.
      loadCached(MY_ASSIGNMENTS, { force: true }).catch(() => {});
      if (done) showToast(done, 'success');
      return reply;
    } catch (error) {
      showToast(error.message);
      return null;
    } finally { setBusy(false); }
  }, [onReply, showToast]);
  const size = rules.min === rules.max ? `${rules.min}` : `${rules.min} to ${rules.max}`;
  const heading = group ? group.name : view === 'create' ? 'Create a group' : view === 'join' ? 'Join a group' : 'Group';

  return (
    <Modal onClose={busy ? () => {} : onClose} label={heading} className="cls-dialog asg-group-dialog">
      <h2>{heading}</h2>
      <p className="asg-group-rules">
        Groups of {size}{rules.formedBy === 'students_approve' ? ', approved by your teacher' : ''} · {open ? `groups close ${shortDateTime(assignment.groupsCloseAt)}` : 'groups are closed'}
      </p>
      {group ? <MyGroup data={data} path={path} run={run} busy={busy} open={open} onClose={onClose}/>
        // Created: the group shows; leaving or deleting it later comes back to the two choices, not this form.
        : view === 'create' ? <CreateGroup busy={busy} onBack={() => setView('home')}
          onCreate={async (body) => { if (await run(() => post(`${path}/group`, body), 'Group created. You are its admin.')) setView('home'); }}/>
          : view === 'join' ? <JoinGroup path={path} run={run} busy={busy} showToast={showToast} onBack={() => setView('home')} onCreate={() => setView('create')}/>
            : <NoGroup data={data} path={path} run={run} busy={busy} open={open} onChoose={setView}/>}
    </Modal>
  );
}

/** Not in a group: where a request stands, then Create a group or Join a group. */
function NoGroup({ data, path, run, busy, open, onChoose }) {
  const { assignment, joinRequest } = data;
  const clear = () => run(() => api(`${path}/group-request`, { method: 'DELETE' }), null);
  return (
    <div className="asg-group-view">
      {joinRequest?.status === 'pending' && (
        <div className="asg-request">
          <Hourglass size={18} aria-hidden="true"/>
          <p>You asked to join <strong>{joinRequest.groupName}</strong>. Its group admin will accept or decline.</p>
          <button className="button button-secondary button-small" type="button" disabled={busy} onClick={clear}>Cancel request</button>
        </div>
      )}
      {joinRequest?.status === 'declined' && (
        <div className="asg-request is-declined">
          <X size={18} aria-hidden="true"/>
          <p>Your request to join <strong>{joinRequest.groupName}</strong> was not accepted. Ask another group, or create your own.</p>
          <button className="icon-button asg-request-dismiss" type="button" aria-label="Dismiss" data-tip="Dismiss" disabled={busy} onClick={clear}><X size={15} aria-hidden="true"/></button>
        </div>
      )}
      {assignment.groups.formedBy === 'teacher' ? <p className="help">Your teacher puts you in a group. It shows here once they have.</p>
        : !open ? <p className="help">Groups are closed. Ask your teacher to put you in one.</p>
          : (
            <div className="asg-group-choices">
              <button type="button" className="asg-group-choice" onClick={() => onChoose('create')}>
                <Plus size={22} aria-hidden="true"/>
                <strong>Create a group</strong>
                <small>Name it, then accept classmates who ask to join.</small>
              </button>
              <button type="button" className="asg-group-choice" onClick={() => onChoose('join')}>
                <UserPlus size={22} aria-hidden="true"/>
                <strong>Join a group</strong>
                <small>Choose one and ask its admin to let you in.</small>
              </button>
            </div>
          )}
    </div>
  );
}

/** A group's name and short description - creating one, or its admin changing them. */
function GroupDetails({ initial = {}, withVisibility = false, submitLabel, busy, onBack, onSave }) {
  const [name, setName] = useState(initial.name || '');
  const [description, setDescription] = useState(initial.description || '');
  const [visible, setVisible] = useState(initial.membersVisible !== false);
  return (
    <form className="asg-form asg-group-form" onSubmit={(event) => { event.preventDefault(); onSave({ name: name.trim(), description: description.trim(), ...(withVisibility ? { membersVisible: visible } : {}) }); }}>
      <label className="field-label" htmlFor="grp-name">Group name</label>
      <input id="grp-name" name="group-name" className="text-input" required minLength={2} maxLength={60} autoComplete="off" autoFocus placeholder="Your group's name"
        value={name} onChange={(event) => setName(event.target.value)}/>
      <label className="field-label" htmlFor="grp-description">Short description <span className="field-optional">optional</span></label>
      <textarea id="grp-description" name="group-description" className="text-input asg-group-description" rows={2} maxLength={200} placeholder="What your group will work on…"
        value={description} onChange={(event) => setDescription(event.target.value)}/>
      {withVisibility && (
        <SwitchRow checked={visible} onChange={setVisible} title="Show members to students looking for a group" description={MEMBERS_HIDDEN_NOTE}/>
      )}
      <div className="min-actions">
        <button className="button button-quiet" type="button" onClick={onBack} disabled={busy}>Back</button>
        <button className="button button-primary" type="submit" disabled={busy}>{submitLabel}</button>
      </div>
    </form>
  );
}

const CreateGroup = ({ busy, onBack, onCreate }) => <GroupDetails withVisibility submitLabel="Create group" busy={busy} onBack={onBack} onSave={onCreate}/>;

/** The groups to choose from: each with its places, its members (where shown), and Ask to join. */
function JoinGroup({ path, run, busy, showToast, onBack, onCreate }) {
  const [list, setList] = useState(null);
  const load = useCallback(async () => {
    try { setList(await api(`${path}/groups`)); } catch (error) { showToast(error.message); setList({ groups: [], request: null }); }
  }, [path, showToast]);
  useEffect(() => { void load(); }, [load]);
  const ask = async (group) => { if (await run(() => post(`${path}/group-request`, { groupId: group.id }), `Asked to join ${group.name}.`)) await load(); };
  const cancel = async () => { if (await run(() => api(`${path}/group-request`, { method: 'DELETE' }), 'Request cancelled.')) await load(); };
  if (!list) return <p className="help">Loading groups…</p>;
  const groups = [...list.groups].sort((a, b) => Number(b.joinable || b.requested) - Number(a.joinable || a.requested));
  const unavailable = (group) => (group.frozen ? 'Frozen' : group.full ? 'Full' : !group.entryOpen ? 'Not taking requests' : 'Closed');
  return (
    <div className="asg-group-view">
      {groups.length === 0 ? (
        <div className="asg-group-empty">
          <p>No groups yet.</p>
          <button className="button button-primary" type="button" onClick={onCreate}><Plus size={16} aria-hidden="true"/>Create a group</button>
        </div>
      ) : (
        <ul className="asg-group-list" aria-label="Groups">
          {groups.map((group) => (
            <li key={group.id} className={`asg-group-card${group.joinable || group.requested ? '' : ' is-unavailable'}`}>
              <div className="asg-group-card-head">
                <strong>{group.name}</strong>
                <span className="asg-places">{group.size} of {group.max}</span>
              </div>
              {group.description && <p className="asg-group-card-text">{group.description}</p>}
              <p className="asg-group-card-members">
                {group.members ? group.members.join(', ') : <><EyeOff size={14} aria-hidden="true"/>Members hidden</>}
              </p>
              <div className="asg-group-card-foot">
                {group.requested ? (
                  <>
                    <span className="asg-tag is-gold"><Hourglass size={12} aria-hidden="true"/>Requested</span>
                    <button className="button button-quiet button-small" type="button" disabled={busy} onClick={cancel}>Cancel request</button>
                  </>
                ) : group.joinable ? (
                  <button className="button button-tinted button-small" type="button" disabled={busy} onClick={() => ask(group)}>
                    <UserPlus size={14} aria-hidden="true"/>Ask to join<span className="sr-only"> {group.name}</span>
                  </button>
                ) : <span className="asg-tag">{unavailable(group)}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="min-actions">
        <button className="button button-quiet" type="button" onClick={onBack}>Back</button>
      </div>
    </div>
  );
}

/** Classmates in no group, found by name, college email or SAP ID - added by the admin with one tap. */
function AddClassmate({ path, run, busy, onDone }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(null);
  const latest = useRef('');
  const typed = query.trim();
  useEffect(() => {
    latest.current = typed;
    const timer = window.setTimeout(async () => {
      try {
        const reply = await api(`${path}/group/candidates?q=${encodeURIComponent(typed)}`);
        if (latest.current === typed) setFound(reply.students);
      } catch { if (latest.current === typed) setFound([]); }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [path, typed]);
  return (
    <div className="asg-add-classmate">
      <div className="asg-add-classmate-bar">
        <div className="search-field">
          <Search size={16} aria-hidden="true"/>
          <input className="text-input" type="search" name="find-classmate" aria-label="Find a classmate" placeholder="Name, college email or SAP ID…" autoComplete="off" autoFocus
            value={query} onChange={(event) => setQuery(event.target.value)}/>
        </div>
        <button className="button button-quiet" type="button" onClick={onDone}>Done</button>
      </div>
      {found === null ? <p className="help">Loading classmates…</p>
        : found.length === 0 ? <p className="help">{typed ? `Nobody in no group matches "${typed}".` : 'Everyone is already in a group.'}</p>
          : (
            <ul className="asg-members" aria-label="Classmates in no group">
              {found.map((person) => (
                <li key={person.email} className="asg-member">
                  <span className="asg-member-main"><strong>{person.name}</strong><small>{person.sapId || person.email}</small></span>
                  {person.asked && <span className="asg-tag is-gold">Asked to join</span>}
                  <button className="button button-tinted button-small" type="button" disabled={busy}
                    onClick={() => run(() => post(`${path}/group/members`, { email: person.email }), `${person.name} added.`).then((reply) => { if (reply) setFound((current) => current.filter((entry) => entry.email !== person.email)); })}>
                    <Plus size={14} aria-hidden="true"/>Add<span className="sr-only"> {person.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
    </div>
  );
}

/** The student's own group: its state, its people - and, for its admin, everything that runs it until it is frozen. */
function MyGroup({ data, path, run, busy, open, onClose }) {
  const { assignment, group, submission } = data;
  const rules = assignment.groups;
  const admin = group.isLeader;
  const editable = open && !group.frozen && (!submission || submission.status === 'draft');
  const done = submission?.done || [];
  const full = group.members.length >= rules.max;
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(null);
  const groupPath = `${path}/group`;
  const patch = (body, doneText) => run(() => api(groupPath, { method: 'PATCH', body: JSON.stringify(body) }), doneText);
  const decide = (request, action) => run(() => post(`${groupPath}/requests/decision`, { email: request.email, action }), action === 'accept' ? `${request.name} joined.` : `${request.name}'s request declined.`);

  const statusLine = group.status === 'approved'
    ? `${group.createdBy === 'teacher' ? 'Made by your teacher. ' : ''}Your group is final: upload your parts on the assignment page.`
    : group.status === 'pending' ? 'Frozen and sent to your teacher for approval.'
      : group.status === 'rejected' ? `Your teacher turned the group down${group.note ? `: ${group.note}` : '.'} Change it, then freeze it again.`
        : admin ? `Accept classmates who ask, or add them yourself, then freeze the group when it is complete (at least ${rules.min}).`
          : 'Your group admin freezes the group when it is complete.';

  if (editing) {
    return (
      <GroupDetails initial={group} submitLabel="Save" busy={busy} onBack={() => setEditing(false)}
        onSave={async (body) => { if (await patch(body, 'Group details saved.')) setEditing(false); }}/>
    );
  }
  return (
    <div className="asg-group-view">
      <div className="asg-group-status">
        <StatusChip status={group.status} map={STUDENT_STATUS}/>
        {editable && !group.entryOpen && <span className="asg-tag"><Lock size={12} aria-hidden="true"/>Not taking requests</span>}
        {!group.membersVisible && <span className="asg-tag"><EyeOff size={12} aria-hidden="true"/>Members hidden</span>}
      </div>
      {group.description && <p className="asg-group-card-text">{group.description}</p>}
      <p className={`asg-note${group.status === 'rejected' ? ' is-bad' : ''}`}>{statusLine}</p>

      {admin && editable && group.requests.length > 0 && (
        <section className="asg-group-part" aria-label="Asking to join">
          <h3 className="asg-group-part-title">Asking to join<span className="cls-section-count">{group.requests.length}</span></h3>
          <ul className="asg-members">
            {group.requests.map((request) => (
              <li key={request.email} className="asg-member">
                <span className="asg-member-main"><strong>{request.name}</strong><small>{request.sapId || request.email}</small></span>
                <span className="asg-request-actions">
                  <button className="button button-secondary button-small" type="button" disabled={busy} onClick={() => decide(request, 'decline')}>Decline<span className="sr-only"> {request.name}</span></button>
                  <button className="button button-tinted button-small" type="button" disabled={busy || full} title={full ? 'Your group is full' : undefined} onClick={() => decide(request, 'accept')}>
                    Accept<span className="sr-only"> {request.name}</span>
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="asg-group-part" aria-label="Members">
        <h3 className="asg-group-part-title">Members<span className="cls-section-count">{group.members.length} of {rules.max}</span></h3>
        <ul className="asg-members">
          {group.members.map((member) => (
            <li key={member.email} className="asg-member">
              <span className="asg-member-main">
                <strong>{member.name}{member.isMe ? ' (you)' : ''}</strong>
                {group.leaderEmail === member.email && <span className="asg-tag"><Crown size={12} aria-hidden="true"/>Group admin</span>}
              </span>
              {group.ready && (
                <span className={`asg-done${done.includes(member.email) ? ' is-done' : ''}`}>
                  {done.includes(member.email) ? <><CheckCircle2 size={14} aria-hidden="true"/>Done</> : <><Hourglass size={14} aria-hidden="true"/>Working</>}
                </span>
              )}
              {admin && editable && !member.isMe && (
                <button type="button" className="icon-button asg-file-remove" aria-label={`Remove ${member.name} from the group`} data-tip="Remove" disabled={busy}
                  onClick={() => patch({ remove: member.email }, `${member.name} removed.`)}>
                  <UserMinus size={15} aria-hidden="true"/>
                </button>
              )}
            </li>
          ))}
        </ul>
        {admin && editable && !full && (adding
          ? <AddClassmate path={path} run={run} busy={busy} onDone={() => setAdding(false)}/>
          : <button className="link-button asg-add-link" type="button" onClick={() => setAdding(true)}><UserPlus size={15} aria-hidden="true"/>Add a classmate</button>)}
      </section>

      {admin && editable && (
        <section className="asg-group-part asg-group-settings" aria-label="Settings">
          <SwitchRow checked={group.entryOpen} disabled={busy} onChange={(value) => patch({ entryOpen: value }, value ? 'Your group takes requests to join again.' : 'Your group no longer takes requests to join.')}
            title="Accept requests to join" description="Off: nobody can ask to join. You can still add classmates yourself."/>
          <SwitchRow checked={group.membersVisible} disabled={busy} onChange={(value) => patch({ membersVisible: value }, value ? 'Members shown to students looking for a group.' : 'Members hidden from students looking for a group.')}
            title="Show members to students looking for a group" description={MEMBERS_HIDDEN_NOTE}/>
        </section>
      )}

      <div className="min-actions asg-group-footer">
        {editable && admin && (
          <ActionMenu label={<MoreVertical size={18} aria-label="More for your group"/>} trigger="icon" items={[
            { label: 'Edit name and description', icon: Pencil, onSelect: () => setEditing(true) },
            { label: 'Leave group', icon: LogOut, onSelect: () => setAsking('leave') },
            { label: 'Delete group', icon: Trash2, danger: true, onSelect: () => setAsking('delete') }
          ]}/>
        )}
        {editable && !admin && <button className="button button-quiet" type="button" disabled={busy} onClick={() => setAsking('leave')}><LogOut size={15} aria-hidden="true"/>Leave group</button>}
        {editable && admin ? (
          <button className="button button-primary" type="button" disabled={busy || group.members.length < rules.min} onClick={() => setAsking('freeze')}
            title={group.members.length < rules.min ? `At least ${rules.min} people first` : undefined}>
            <Snowflake size={15} aria-hidden="true"/>Freeze group
          </button>
        ) : <button className="button button-secondary" type="button" onClick={onClose}>Close</button>}
      </div>
      {admin && editable && group.members.length < rules.min && <p className="help asg-group-hint">Your group can be frozen once it has {rules.min} people.</p>}

      {asking === 'freeze' && (
        <ConfirmDialog title="Freeze this group?" confirmLabel="Freeze" icon={Snowflake} onCancel={() => setAsking(null)}
          onConfirm={() => { setAsking(null); void run(() => post(`${groupPath}/freeze`), rules.formedBy === 'students_approve' ? 'Group frozen and sent to your teacher.' : 'Group frozen: it is final.'); }}>
          Nobody can join, leave, be added or be removed after this{rules.formedBy === 'students_approve' ? ', and it goes to your teacher for approval' : ''}. Only your teacher can unfreeze it.
        </ConfirmDialog>
      )}
      {asking === 'leave' && (
        <ConfirmDialog title="Leave this group?" confirmLabel="Leave" icon={LogOut} tone="danger" onCancel={() => setAsking(null)}
          onConfirm={() => { setAsking(null); void run(() => post(`${groupPath}/leave`), 'You left the group.'); }}>
          {group.members.length === 1 ? 'You are its last member: the group goes.' : admin ? 'The next person who joined becomes its group admin.' : 'You can then join another group.'}
        </ConfirmDialog>
      )}
      {asking === 'delete' && (
        <ConfirmDialog title="Delete this group?" confirmLabel="Delete" icon={Trash2} tone="danger" onCancel={() => setAsking(null)}
          onConfirm={() => { setAsking(null); void run(() => api(groupPath, { method: 'DELETE' }), 'Group deleted.'); }}>
          Everyone in it is free to join another group. Requests to join it are declined.
        </ConfirmDialog>
      )}
    </div>
  );
}
