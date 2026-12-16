import { useEffect, useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { useCached } from '../../lib/cache.js';
import { localDateTime } from '../../lib/format.js';
import { sizeLabel } from '../../lib/image-compress.js';
import { sendFile } from '../../lib/send-file.js';
import { FILE_KIND_OPTIONS, kindsSummary } from '../../lib/file-kind-options.js';
import { ChoiceCards, Stepper, SwitchRow } from '../../components/FormControls.jsx';
import { DateTimeField, minutesAfter, nowValue } from '../../components/DateTimeField.jsx';
import { PickMenu } from '../../components/PickMenu.jsx';
import { VenueFields } from '../../components/VenueFields.jsx';
import { Modal } from '../../components/Modal.jsx';
import { RichEditor } from '../classroom/RichEditor.jsx';
import { DEFAULT_FILE_KINDS, DEFAULT_SPACE_MB, FILE_KIND_IDS, MAX_FILE_MB, MAX_SPACE_MB, acceptAttribute, kindOfName } from '../../../../src/domain/file-types.js';
import { FORMED_BY, LATE_OPTIONS, TEACHER_ASSIGNMENTS, attachmentUrl, teacherAssignmentPath } from '../../lib/assignment-paths.js';
import { FileKindIcon } from './uploads.jsx';

const TEACHER_CLASSES = '/api/admin/classrooms';
const OPENS = [
  { value: 'now', title: 'Immediately', description: 'Students can submit from now.' },
  { value: 'later', title: 'On a set date', description: 'Students can submit from the date you set.' }
];
const MODES = [
  { value: 'individual', title: 'Individual', description: 'Each student submits their own work.' },
  { value: 'group', title: 'Group', description: 'Students work in groups for this assignment; the group leader submits for everyone.' }
];
const GROUPS_CLOSE = [
  { value: 'due', title: 'The due date', description: 'Students can change groups until the due date.' },
  { value: 'time', title: 'An earlier date', description: 'Groups are fixed before the due date.' }
];
/** What a new assignment left without a title is saved as. */
const UNTITLED = 'Untitled assignment';
const LATE = LATE_OPTIONS.map(({ value, title, description }) => ({ value, title, description }));
/** As the server holds them (services/assignment-service.js). */
const MAX_ATTACHMENTS = 10;
const MB = 1024 * 1024;
/** Pictures a browser draws itself, shown as a small picture in the list. */
const PREVIEWABLE = ['image/jpeg', 'image/png', 'image/webp'];
const local = (value) => (value ? localDateTime(value) : '');
const isoOf = (value) => new Date(value).toISOString();
/** The due time a new assignment starts with: a week from now, on the hour. */
const weekAhead = () => {
  const at = new Date(Date.now() + 7 * 86_400_000);
  at.setMinutes(0, 0, 0);
  return localDateTime(at);
};

function valuesOf(assignment, classCode) {
  const work = assignment?.classWork;
  return {
    title: assignment?.title || '',
    instructions: assignment?.instructions || '',
    classCode: assignment ? assignment.classCode || '' : classCode || '',
    opens: assignment?.opensAt ? 'later' : 'now',
    opensAt: local(assignment?.opensAt) || nowValue(60),
    dueAt: local(assignment?.dueAt) || weekAhead(),
    lateMode: assignment?.lateMode || 'none',
    lateUntil: local(assignment?.lateUntil) || '',
    accept: assignment?.accept || DEFAULT_FILE_KINDS,
    spaceMB: assignment?.spaceMB ?? DEFAULT_SPACE_MB,
    marks: assignment?.marks ?? '',
    classWork: Boolean(work),
    locationLatitude: work?.latitude ?? '',
    locationLongitude: work?.longitude ?? '',
    locationRadiusMeters: work?.radiusM ?? 100,
    attendance: Boolean(work?.attendance),
    mode: assignment?.mode || 'individual',
    formedBy: assignment?.groups?.formedBy || 'students_approve',
    min: assignment?.groups?.min ?? 2,
    max: assignment?.groups?.max ?? 4,
    groupsClose: assignment?.groups?.closeAt ? 'time' : 'due',
    groupsCloseAt: local(assignment?.groups?.closeAt) || '',
    autoApprove: Boolean(assignment?.autoApprove)
  };
}

/** Why a file cannot go on the assignment, or ''. */
function attachProblem(file) {
  if (!kindOfName(file.name)) return `${file.name}: this kind of file cannot be added. Add a PDF, Office file, picture, text or ZIP.`;
  if (!file.size) return `${file.name} is empty.`;
  if (file.size > MAX_FILE_MB * MB) return `${file.name} is over ${MAX_FILE_MB} MB.`;
  return '';
}

/** One of the teacher's files in the form: a small picture (or its kind's icon), its name and size, and ✕. */
function AttachedFile({ name, bytes, preview, onRemove, disabled }) {
  return (
    <li className="asg-attached">
      {preview ? <img className="asg-attached-thumb" src={preview} alt="" width="32" height="32"/> : <span className="asg-attached-icon"><FileKindIcon name={name}/></span>}
      <span className="asg-attached-words">
        <span className="asg-attached-name" title={name}>{name}</span>
        <small>{sizeLabel(bytes)}</small>
      </span>
      <button type="button" className="icon-button asg-file-remove asg-attached-remove" aria-label={`Remove ${name}`} data-tip="Remove" disabled={disabled} onClick={onRemove}>
        <X size={14} aria-hidden="true"/>
      </button>
    </li>
  );
}

/**
 * Making an assignment, or changing one: what it is (with the teacher's own
 * files - a question sheet, pictures), when it is due, what students hand in
 * - and, where wanted, class work and groups. Choices of three or more are
 * one box each (PickMenu), so the form reads as a few lines. Files chosen
 * here are sent once the assignment is saved; Cancel leaves it as it was.
 * `classCode`: made from a classroom, it starts in that class.
 */
export function AssignmentForm({ assignment = null, classCode = null, onClose, onSaved, showToast }) {
  const [values, setValues] = useState(() => valuesOf(assignment, classCode));
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [added, setAdded] = useState([]);
  const [removed, setRemoved] = useState([]);
  const [over, setOver] = useState(false);
  const editor = useRef(null);
  const picker = useRef(null);
  const nextKey = useRef(0);
  const previews = useRef(new Set());
  const classes = useCached(TEACHER_CLASSES).data?.classrooms || [];
  const classOptions = [
    { value: '', title: 'No classroom', description: 'Students join with the assignment\'s link or code.' },
    ...classes.filter((entry) => !entry.archivedAt || entry.code === values.classCode).map((entry) => ({ value: entry.code, title: entry.title }))
  ];
  const set = (name, value) => setValues((current) => ({ ...current, [name]: value }));
  const editing = Boolean(assignment);
  const started = editing && (assignment.counts?.handedIn > 0);
  const kept = (assignment?.attachments || []).filter((file) => !removed.includes(file.id));
  const room = MAX_ATTACHMENTS - kept.length - added.length;

  // The small pictures of files chosen here are let go with the form.
  useEffect(() => {
    const held = previews.current;
    return () => { held.forEach((url) => URL.revokeObjectURL(url)); };
  }, []);

  const addFiles = (list) => {
    const files = [...(list || [])];
    if (!files.length) return;
    const problems = files.map(attachProblem).filter(Boolean);
    const fit = files.filter((file) => !attachProblem(file));
    const taken = fit.slice(0, Math.max(0, room));
    if (fit.length > taken.length) problems.push(`An assignment holds at most ${MAX_ATTACHMENTS} of your files.`);
    if (problems.length) showToast(problems[0]);
    if (!taken.length) return;
    setAdded((current) => [...current, ...taken.map((file) => {
      const preview = PREVIEWABLE.includes(file.type) ? URL.createObjectURL(file) : null;
      if (preview) previews.current.add(preview);
      nextKey.current += 1;
      return { key: nextKey.current, file, preview };
    })]);
  };
  const dropAdded = (item) => {
    if (item.preview) { URL.revokeObjectURL(item.preview); previews.current.delete(item.preview); }
    setAdded((current) => current.filter((entry) => entry.key !== item.key));
  };
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');

  /** The files taken off and added in the form, once the assignment is saved: '' when all went, else what to tell the teacher. */
  const sendAttachments = async (code) => {
    const path = teacherAssignmentPath(code);
    const problems = [];
    for (const id of removed) {
      try { await api(`${path}/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch (error) { if (error.status !== 404) problems.push(error.message); }
    }
    for (const [index, item] of added.entries()) {
      const which = added.length > 1 ? ` ${index + 1} of ${added.length}` : '';
      setStage(`Adding file${which}…`);
      try {
        await sendFile(`${path}/attachments`, item.file, { method: 'POST', tries: 3, onProgress: (share) => setStage(`Adding file${which} · ${Math.round(share * 100)}%`) });
      } catch (error) { problems.push(`${item.file.name}: ${error.message}`); }
    }
    if (!problems.length) return '';
    return `The assignment is saved, but ${problems.length === 1 ? 'one file' : `${problems.length} files`} did not go: ${problems[0]} Try again from its Brief tab.`;
  };

  const save = async (event) => {
    event.preventDefault();
    if (!values.accept.length) { showToast('Select at least one accepted file type.'); return; }
    if (values.classWork && (values.locationLatitude === '' || values.locationLongitude === '')) {
      showToast('Set the classroom location for in-class submission: use your current location.');
      return;
    }
    const body = {
      title: values.title.trim() || UNTITLED,
      instructions: values.instructions,
      classCode: values.classCode || null,
      opensAt: values.opens === 'later' ? isoOf(values.opensAt) : null,
      dueAt: isoOf(values.dueAt),
      lateMode: values.lateMode,
      lateUntil: values.lateMode === 'until' ? isoOf(values.lateUntil) : null,
      accept: values.accept,
      spaceMB: Number(values.spaceMB),
      marks: values.marks === '' ? null : Number(values.marks),
      classWork: values.classWork ? {
        latitude: Number(values.locationLatitude), longitude: Number(values.locationLongitude),
        radiusM: Number(values.locationRadiusMeters), attendance: Boolean(values.classCode) && values.attendance
      } : null,
      mode: values.mode,
      groups: values.mode === 'group' ? {
        formedBy: values.formedBy, min: Number(values.min), max: Number(values.max),
        closeAt: values.groupsClose === 'time' && values.groupsCloseAt ? isoOf(values.groupsCloseAt) : null
      } : null,
      autoApprove: values.autoApprove
    };
    setBusy(true);
    setStage('');
    let reply;
    try {
      reply = editing
        ? await api(teacherAssignmentPath(assignment.code), { method: 'PATCH', body: JSON.stringify(body) })
        : await post(TEACHER_ASSIGNMENTS, body);
    } catch (error) {
      showToast(error.message);
      setBusy(false);
      return;
    }
    // Saved: from here the form closes whatever happens to a file, so the assignment is never made twice.
    const problem = await sendAttachments(reply.assignment.code);
    try {
      await onSaved(reply);
    } catch (error) {
      showToast(error.message);
      setBusy(false);
      return;
    }
    if (problem) showToast(problem, 'error');
  };

  const heading = editing ? 'Edit assignment' : 'New assignment';
  return (
    <Modal onClose={busy ? () => {} : onClose} label={heading} className="cls-dialog asg-dialog">
      <h2 className="sr-only">{heading}</h2>
      <form className="asg-form" onSubmit={save}>
        {/* The title is the heading, typed in place; left empty, the assignment is saved as "Untitled assignment". */}
        <div className="asg-title-row">
          <label className="sr-only" htmlFor="asg-title">Assignment title</label>
          <input id="asg-title" name="title" className="asg-title-input" minLength={3} maxLength={160} autoComplete="off" autoFocus={!editing}
            placeholder={UNTITLED} value={values.title} onChange={(event) => set('title', event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}/>
        </div>
        <section className="asg-form-part" aria-label="Details">
          <span className="field-label" id="asg-instructions-label">Instructions <span className="field-optional">optional</span></span>
          <div className="asg-instructions">
            <RichEditor ref={editor} value={values.instructions} onChange={(text) => set('instructions', text)} label="Instructions"
              placeholder="Describe the task and how it will be graded…" limit={20000}/>
          </div>
          {/* The teacher's own files: chosen, or dropped anywhere here. */}
          <div className={`asg-attach${over ? ' is-over' : ''}`}
            onDragOver={(event) => { if (!hasFiles(event) || busy || room <= 0) return; event.preventDefault(); setOver(true); }}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(false); }}
            onDrop={(event) => { if (!hasFiles(event)) return; event.preventDefault(); setOver(false); if (!busy) addFiles(event.dataTransfer.files); }}>
            {(kept.length > 0 || added.length > 0) && (
              <ul className="asg-attached-list" aria-label="Attachments">
                {kept.map((file) => (
                  <AttachedFile key={file.id} name={file.name} bytes={file.bytes} disabled={busy}
                    preview={PREVIEWABLE.includes(file.type) ? attachmentUrl(assignment.code, file.id) : null}
                    onRemove={() => setRemoved((current) => [...current, file.id])}/>
                ))}
                {added.map((item) => <AttachedFile key={item.key} name={item.file.name} bytes={item.file.size} preview={item.preview} disabled={busy} onRemove={() => dropAdded(item)}/>)}
              </ul>
            )}
            {room > 0 && (
              <button type="button" className="button button-secondary button-small asg-attach-add" disabled={busy} onClick={() => picker.current?.click()}>
                <Paperclip size={15} aria-hidden="true"/>Attach files
              </button>
            )}
            <input ref={picker} className="sr-only" type="file" name="attachments" multiple accept={acceptAttribute(FILE_KIND_IDS)} tabIndex={-1} aria-hidden="true"
              onChange={(event) => { addFiles(event.target.files); event.target.value = ''; }}/>
          </div>
          <div className="asg-fields is-pair">
            <PickMenu id="asg-class" label="Classroom" options={classOptions} value={values.classCode} onChange={(value) => set('classCode', value)}/>
          </div>
        </section>

        <section className="asg-form-part" aria-label="Schedule">
          <h3>Schedule</h3>
          <div className="asg-fields is-when">
            <PickMenu id="asg-opens" label="Available from" options={OPENS} value={values.opens} onChange={(value) => set('opens', value)}/>
            {values.opens === 'later' && (
              <div className="asg-field">
                <label className="field-label" htmlFor="asg-opens-at">Start date</label>
                <DateTimeField id="asg-opens-at" label="Start date" value={values.opensAt} onChange={(value) => set('opensAt', value)} adder={false}/>
              </div>
            )}
            <div className="asg-field">
              <label className="field-label" htmlFor="asg-due">Due date</label>
              <DateTimeField id="asg-due" label="Due date" value={values.dueAt} onChange={(value) => set('dueAt', value)} adder={false}/>
            </div>
            <PickMenu id="asg-late" label="Late submissions" options={LATE} value={values.lateMode}
              onChange={(value) => { set('lateMode', value); if (value === 'until' && !values.lateUntil) set('lateUntil', minutesAfter(values.dueAt, 2 * 24 * 60)); }}/>
            {values.lateMode === 'until' && (
              <div className="asg-field">
                <label className="field-label" htmlFor="asg-late-until">Late submissions until</label>
                <DateTimeField id="asg-late-until" label="Late submissions until" value={values.lateUntil} onChange={(value) => set('lateUntil', value)} adder={false}/>
              </div>
            )}
          </div>
        </section>

        <section className="asg-form-part" aria-label="Submission">
          <h3>Submission</h3>
          <div className="asg-fields is-files">
            <PickMenu id="asg-kinds" className="is-wide" label="Accepted file types" multiple options={FILE_KIND_OPTIONS} value={values.accept} summary={kindsSummary}
              onChange={(value) => set('accept', value)}/>
            {/* Any number of files, as long as they fit in this space. */}
            <Stepper id="asg-space" label="Space for each hand-in" value={values.spaceMB} min={1} max={MAX_SPACE_MB} unit="MB" onChange={(value) => set('spaceMB', value)}/>
            <div className="asg-field">
              <label className="field-label" htmlFor="asg-marks">Total marks <span className="field-optional">optional</span></label>
              <input id="asg-marks" name="marks" className="text-input asg-marks-input" type="number" inputMode="decimal" min="0.5" max="1000" step="0.5"
                placeholder="Not graded" value={values.marks} onChange={(event) => set('marks', event.target.value)}/>
            </div>
          </div>
          {/* Once work is handed in it stays as it was saved - locked from the start, never after one click has changed it. */}
          <ChoiceCards label="Submission type" value={started ? assignment.mode || 'individual' : values.mode} options={MODES} idPrefix="asg-mode" disabled={started}
            onChange={(value) => { if (!started) set('mode', value); }}/>
          {started && <p className="help">Submissions have been received, so the submission type can no longer change.</p>}
          {values.mode === 'group' && (
            <div className="asg-depends asg-fields is-groups">
              <PickMenu id="asg-formed" className="is-wide" label="Group formation" options={FORMED_BY} value={values.formedBy} onChange={(value) => set('formedBy', value)}/>
              <Stepper id="asg-min" label="Minimum group size" value={values.min} min={1} max={20} onChange={(value) => { set('min', value); if (Number(values.max) < Number(value)) set('max', value); }}/>
              <Stepper id="asg-max" label="Maximum group size" value={values.max} min={2} max={20} onChange={(value) => { set('max', value); if (Number(values.min) > Number(value)) set('min', value); }}/>
              {values.formedBy !== 'teacher' && (
                <PickMenu id="asg-groups-close" className="is-wide" label="Group changes allowed until" options={GROUPS_CLOSE} value={values.groupsClose}
                  onChange={(value) => { set('groupsClose', value); if (value === 'time' && !values.groupsCloseAt) set('groupsCloseAt', minutesAfter(values.dueAt, -24 * 60)); }}/>
              )}
              {values.formedBy !== 'teacher' && values.groupsClose === 'time' && (
                <div className="asg-field is-wide">
                  <label className="field-label" htmlFor="asg-groups-close-at">Groups locked on</label>
                  <DateTimeField id="asg-groups-close-at" label="Groups locked on" value={values.groupsCloseAt} onChange={(value) => set('groupsCloseAt', value)} adder={false}/>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="asg-form-part" aria-label="Access">
          <h3>Access</h3>
          <SwitchRow checked={values.classWork} onChange={(value) => set('classWork', value)} title="In-class submission"
            description="Students can submit only from within the set radius of the classroom. A location too imprecise to judge is accepted and marked uncertain; one clearly outside is refused."/>
          {values.classWork && (
            <div className="asg-depends">
              <VenueFields values={values} onChange={set} idPrefix="asg-venue" showToast={showToast}/>
              {values.classCode && (
                <SwitchRow checked={values.attendance} onChange={(value) => set('attendance', value)} title="Require attendance"
                  description="Only students marked present in this class's attendance can submit (a session taken from six hours before the assignment opened)."/>
              )}
            </div>
          )}
          {!values.classCode && (
            <SwitchRow checked={values.autoApprove} onChange={(value) => set('autoApprove', value)} title="Admit students without approval"
              description={values.autoApprove ? 'Any student with a college account who opens the link can submit.' : 'Students who open the link wait for your approval.'}/>
          )}
        </section>

        <div className="min-actions asg-form-actions">
          <button className="button button-quiet" type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy}>{busy ? stage || 'Saving…' : editing ? 'Save changes' : 'Create assignment'}</button>
        </div>
      </form>
    </Modal>
  );
}
