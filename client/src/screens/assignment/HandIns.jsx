import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownAZ, CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, Clock, Copy as SameIcon, Download, ExternalLink, FileUp, Hash, Hourglass, ListChecks,
  MapPin, MapPinOff, MoreVertical, PenLine, RotateCcw, Search, Send, Star, Undo2
} from 'lucide-react';
import { api, downloadFile, post } from '../../lib/api.js';
import { dateTime, shortDateTime } from '../../lib/format.js';
import { sizeLabel } from '../../lib/image-compress.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { mapLink } from '../../../../src/domain/location-log.js';
import { HAND_IN_STATUS, LOCATION_WORDS, handInFileUrl, plural, teacherAssignmentPath } from '../../lib/assignment-paths.js';
import { FileKindIcon } from './uploads.jsx';

const STATUS_ORDER = ['missing', 'draft', 'on_time', 'late', 'marked', 'returned'];
/**
 * A row's chip, on its right beside the marks and the button: none where the
 * button says it (Mark), Late where it came in late, and work uploaded and
 * not handed in is, to the teacher, not handed in (Uploaded, not handed in
 * stays a filter).
 */
/** The orders the list can be in (sorted by the server, so every page follows it). The first is the usual. */
const HAND_IN_SORTS = [
  { id: 'status', label: 'Status', icon: ListChecks, directions: [{ id: 'asc', label: 'Handed in first' }, { id: 'desc', label: 'Not handed in first' }] },
  { id: 'name', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] },
  { id: 'sap', label: 'SAP ID', icon: Hash, directions: [{ id: 'asc', label: 'Low to high' }, { id: 'desc', label: 'High to low' }] },
  { id: 'time', label: 'Handed in', icon: Clock, directions: [{ id: 'desc', label: 'Newest first' }, { id: 'asc', label: 'Oldest first' }] },
  { id: 'marks', label: 'Marks', icon: Star, directions: [{ id: 'desc', label: 'Highest first' }, { id: 'asc', label: 'Lowest first' }] }
];
const USUAL_SORT = 'status-asc';

const ROW_STATUS = {
  missing: HAND_IN_STATUS.missing,
  draft: HAND_IN_STATUS.missing,
  late: { label: 'Late', tone: 'warn' },
  marked: HAND_IN_STATUS.marked,
  returned: HAND_IN_STATUS.returned
};
/** The hand-ins' one filter: by status, counted by the server over everyone (so a page of 50 still counts them all). */
const STATUS_FILTER = [{ id: 'status', title: 'Status', options: STATUS_ORDER.map((status) => ({ id: status, label: HAND_IN_STATUS[status].label })) }];
const STATUS_ICONS = {
  missing: { icon: CircleDashed, tone: 'muted' }, draft: { icon: FileUp, tone: 'warn' }, on_time: { icon: CheckCircle2, tone: 'ok' },
  late: { icon: Hourglass, tone: 'warn' }, marked: { icon: PenLine, tone: 'info' }, returned: { icon: Send, tone: 'ok' }
};
const PAGE = 50;

export function StatusChip({ status, map = HAND_IN_STATUS }) {
  const info = map[status] || { label: status, tone: 'muted' };
  return <span className={`asg-chip is-${info.tone}`}>{info.label}</span>;
}

/** Where a hand-in was handed in from, in a few words, for class work. */
export function PlaceWords({ location }) {
  if (!location) return null;
  const away = location.result === 'outside' || location.result === 'none';
  return (
    <span className={`asg-place is-${location.result}`}>
      {away ? <MapPinOff size={13} aria-hidden="true"/> : <MapPin size={13} aria-hidden="true"/>}
      {LOCATION_WORDS[location.result] || location.result}
      {location.distanceM !== null && location.distanceM !== undefined && location.result !== 'at_venue' ? ` · ${location.distanceM} m` : ''}
    </span>
  );
}

/**
 * Every student (or group) and where their work stands: searched, filtered
 * by status, a page at a time. Opening one marks it. Download all is every
 * file handed in, as one ZIP.
 */
export function HandInsPanel({ assignment, showToast, onChanged }) {
  const [query, setQuery] = useState({ q: '', status: [], page: 1, sort: USUAL_SORT });
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [open, setOpen] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const base = teacherAssignmentPath(assignment.code);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ page: String(query.page), limit: String(PAGE) });
    if (query.q) params.set('q', query.q);
    if (query.status.length) params.set('status', query.status.join(','));
    if (query.sort !== USUAL_SORT) params.set('sort', query.sort);
    try {
      setData(await api(`${base}/hand-ins?${params}`));
      setProblem('');
    } catch (error) { setProblem(error.message); }
  }, [base, query]);
  useEffect(() => { void load(); }, [load]);
  // Searching waits for a pause in the typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery((current) => (current.q === search.trim() ? current : { ...current, q: search.trim(), page: 1 })), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const showStatus = (status) => setQuery((current) => ({ ...current, page: 1, status }));
  const sortBy = (sort) => setQuery((current) => ({ ...current, page: 1, sort }));
  const exception = async (row, allowed) => {
    try {
      await post(`${base}/location-exceptions`, { email: row.email, allowed });
      await onChanged?.();
      showToast(allowed ? `${row.name} may hand in from anywhere.` : `${row.name} must hand in from the classroom again.`, 'success');
    } catch (error) { showToast(error.message); }
  };
  const downloadAll = async () => {
    setDownloading(true);
    try { await downloadFile(`${base}/hand-ins.zip`, `${assignment.code}-hand-ins.zip`); } catch (error) { showToast(error.message); } finally { setDownloading(false); }
  };

  if (!data) return problem ? <div className="card cls-empty is-small"><p>{problem}</p></div> : <Skeleton rows={4} label="Loading hand-ins"/>;
  const pages = Math.max(1, Math.ceil(data.total / data.limit));
  const handedIn = data.counts.on_time + data.counts.late + data.counts.marked + data.counts.returned;
  const grouped = assignment.mode === 'group';

  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar asg-handins-bar">
        <label className="search-field">
          <Search size={16} aria-hidden="true"/>
          <input className="text-input" type="search" name="hand-in-search" aria-label={grouped ? 'Search groups and students' : 'Search students'}
            placeholder={grouped ? 'Search a group, name or SAP ID…' : 'Search name, email or SAP ID…'} value={search} onChange={(event) => setSearch(event.target.value)}/>
        </label>
        <FilterMenu groups={STATUS_FILTER} rows={[]} selected={query.status} onChange={showStatus} icons={STATUS_ICONS} counts={data.counts}
          total={data.everyone} shown={data.total} title="Sort & filter hand-ins" allLabel={grouped ? 'All groups' : 'Everyone'} iconOnly
          sorts={grouped ? HAND_IN_SORTS.filter((option) => option.id !== 'sap') : HAND_IN_SORTS} sort={query.sort} onSort={sortBy}/>
        <span className="cls-bar-end">
          <button className="button button-secondary" type="button" disabled={!handedIn || downloading} onClick={downloadAll}>
            <Download size={16} aria-hidden="true"/>{downloading ? 'Preparing…' : 'Download all'}
          </button>
        </span>
      </div>
      {grouped && data.ungrouped.length > 0 && (
        <p className="cls-panel-note">{plural(data.ungrouped.length, 'student is', 'students are')} in no group yet - see Groups.</p>
      )}
      {data.rows.length === 0 ? (
        <div className="cls-panel-empty"><p>{data.everyone === 0 ? (grouped ? 'No groups yet.' : 'Nobody can hand in yet: give the assignment to a classroom, or share its link.') : 'Nobody matches this search or filter.'}</p></div>
      ) : (
        <ul className="cls-items asg-handins">
          {data.rows.map((row) => {
            const canOpen = Boolean(row.submissionId);
            const excepted = (assignment.locationExceptions || []).includes(row.email);
            const marks = row.marks !== null && row.marks !== undefined ? `${row.marks}${assignment.marks ? ` / ${assignment.marks}` : ''}` : null;
            return (
              <li key={row.key} className={`cls-item asg-handin is-${row.status}`}>
                {/* One line: who (and their SAP ID, or a group's members) and any warning; on the right, where their work stands, the marks and the button. When and how many files: in the hand-in. */}
                <button type="button" className="asg-handin-main" disabled={!canOpen} onClick={() => setOpen(row)}>
                  <span className="asg-handin-who">
                    <strong>{row.name}{row.left && <span className="asg-left"> (left the class)</span>}</strong>
                    <small>{grouped ? `${plural(row.members.length, 'member')} · ${row.members.filter((member) => member.done).length} done` : row.sapId || row.email}</small>
                  </span>
                  <span className="asg-row-tags">
                    <PlaceWords location={row.location}/>
                    {row.sameAs.length > 0 && <span className="asg-tag is-gold" title={`The same file as ${row.sameAs.join(', ')}`}><SameIcon size={12} aria-hidden="true"/>Same file as {row.sameAs.slice(0, 2).join(', ')}{row.sameAs.length > 2 ? '…' : ''}</span>}
                    {excepted && <span className="asg-tag">From anywhere</span>}
                  </span>
                </button>
                <span className="cls-item-actions">
                  {ROW_STATUS[row.status] && <StatusChip status={row.status} map={ROW_STATUS}/>}
                  {marks && <span className="asg-marks">{marks}</span>}
                  {canOpen && (
                    // Handed in for the student when the assignment closed: the button in yellow, and its tooltip and name say so.
                    <button type="button" className={`button button-tinted button-small cls-step${row.auto ? ' is-auto' : ''}`} onClick={() => setOpen(row)}
                      data-tip={row.auto ? 'Handed in when the assignment closed' : undefined}>
                      {row.status === 'draft' ? <><CircleDashed size={14} aria-hidden="true"/>View</> : row.status === 'returned' ? <><CheckCircle2 size={14} aria-hidden="true"/>View</> : <><PenLine size={14} aria-hidden="true"/>Mark</>}
                      <span className="sr-only"> {row.name}{row.auto ? ', handed in when the assignment closed' : ''}</span>
                    </button>
                  )}
                  {assignment.classWork && !grouped && (
                    <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${row.name}`}/>} trigger="icon" items={[
                      excepted
                        ? { label: 'Hand in from the classroom only', icon: MapPin, onSelect: () => exception(row, false) }
                        : { label: 'Let hand in from anywhere', icon: MapPinOff, onSelect: () => exception(row, true) }
                    ]}/>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 && (
        <nav className="asg-pages" aria-label="Pages">
          <button type="button" className="icon-button" aria-label="Previous page" disabled={query.page <= 1} onClick={() => setQuery((current) => ({ ...current, page: current.page - 1 }))}><ChevronLeft size={16} aria-hidden="true"/></button>
          <span>Page {query.page} of {pages} · {data.total} shown</span>
          <button type="button" className="icon-button" aria-label="Next page" disabled={query.page >= pages} onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}><ChevronRight size={16} aria-hidden="true"/></button>
        </nav>
      )}
      {open && (
        <HandInDialog assignment={assignment} row={open} showToast={showToast} onClose={() => setOpen(null)}
          onSaved={async () => { await load(); await onChanged?.(); }}/>
      )}
    </div>
  );
}

/**
 * One hand-in, to mark: its files (opened in the browser where it can show
 * them), who pressed Done, where it was handed in from - every try, refused
 * ones too - and marks and feedback. Returning it is when the student sees
 * them; for a group, one member's mark can differ.
 */
export function HandInDialog({ assignment, row, onClose, onSaved, showToast }) {
  const [data, setData] = useState(null);
  const [marks, setMarks] = useState('');
  const [feedback, setFeedback] = useState('');
  const [memberMarks, setMemberMarks] = useState({});
  const [busy, setBusy] = useState(false);
  const path = `${teacherAssignmentPath(assignment.code)}/hand-ins/${encodeURIComponent(row.submissionId)}`;
  const marked = assignment.marks !== null && assignment.marks !== undefined;

  const fill = useCallback((reply) => {
    setData(reply);
    setMarks(reply.submission.marks ?? '');
    setFeedback(reply.submission.feedback || '');
    setMemberMarks(Object.fromEntries((reply.submission.memberMarks || []).map((entry) => [entry.email, { marks: entry.marks ?? '', note: entry.note || '' }])));
  }, []);
  useEffect(() => { api(path).then(fill, (error) => { showToast(error.message); onClose(); }); }, [path, fill, showToast, onClose]);

  const members = useMemo(() => data?.group?.members || data?.submission.members || [], [data]);
  const save = async (returned) => {
    setBusy(true);
    try {
      const body = { feedback, ...(marked ? { marks: marks === '' ? null : Number(marks) } : {}), ...(returned === undefined ? {} : { returned }) };
      if (members.length) {
        body.memberMarks = members.map((member) => ({ email: member.email, marks: memberMarks[member.email]?.marks === '' ? null : memberMarks[member.email]?.marks, note: memberMarks[member.email]?.note || '' }))
          .filter((entry) => (entry.marks !== null && entry.marks !== undefined) || entry.note);
      }
      fill(await api(path, { method: 'PATCH', body: JSON.stringify(body) }));
      await onSaved();
      showToast(returned ? 'Returned: the student sees it now.' : returned === false ? 'Taken back from the student.' : 'Saved.', 'success');
    } catch (error) { showToast(error.message); } finally { setBusy(false); }
  };

  const submission = data?.submission;
  const handedIn = submission && ['submitted', 'returned'].includes(submission.status);
  return (
    <Modal onClose={busy ? () => {} : onClose} label={`${row.name}'s work`} className="cls-dialog asg-dialog asg-handin-dialog">
      <h2>{row.name}</h2>
      {!submission ? <Skeleton rows={3} label="Loading"/> : (
        <div className="asg-handin-body">
          <p className="asg-handin-facts">
            <StatusChip status={row.status}/>
            {submission.submittedAt && <span>{submission.auto ? 'At the close, ' : ''}{dateTime(submission.submittedAt)}</span>}
            {!submission.submittedAt && <span>Not handed in yet</span>}
            <PlaceWords location={submission.location}/>
          </p>

          <section aria-label="Files">
            <h3 className="asg-sub">Files</h3>
            <ul className="asg-files">
              {submission.files.map((file) => (
                <li key={file.id} className="asg-file">
                  <FileKindIcon name={file.name}/>
                  <span className="asg-file-main">
                    <a className="asg-file-name" href={handInFileUrl(assignment.code, submission.id, file.id)} target="_blank" rel="noopener noreferrer">{file.name}</a>
                    <small>{sizeLabel(file.bytes)}{file.uploaderName && members.length ? ` · ${file.uploaderName}` : ''} · {shortDateTime(file.uploadedAt)}</small>
                  </span>
                  <span className="asg-file-actions">
                    {file.inline && <a className="icon-button" href={handInFileUrl(assignment.code, submission.id, file.id)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${file.name}`} data-tip="Open"><ExternalLink size={15} aria-hidden="true"/></a>}
                    <a className="icon-button" href={handInFileUrl(assignment.code, submission.id, file.id, { download: true })} aria-label={`Download ${file.name}`} data-tip="Download"><Download size={15} aria-hidden="true"/></a>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {members.length > 0 && (
            <section aria-label="Members">
              <h3 className="asg-sub">Members</h3>
              <ul className="asg-members">
                {members.map((member) => (
                  <li key={member.email} className="asg-member">
                    <span className="asg-member-main">
                      <strong>{member.name}{data.group?.leaderEmail === member.email && <span className="asg-tag">Leader</span>}</strong>
                      <small>{member.sapId || member.email}</small>
                    </span>
                    <span className={`asg-done${member.done ? ' is-done' : ''}`}>{member.done ? <><CheckCircle2 size={14} aria-hidden="true"/>Done</> : <><Hourglass size={14} aria-hidden="true"/>Not done</>}</span>
                    {handedIn && (
                      <span className="asg-member-mark">
                        {marked && (
                          <input className="text-input" type="number" inputMode="decimal" min="0" max={assignment.marks} step="0.5" aria-label={`${member.name}'s own marks`}
                            placeholder="Group's" value={memberMarks[member.email]?.marks ?? ''}
                            onChange={(event) => setMemberMarks((current) => ({ ...current, [member.email]: { ...current[member.email], marks: event.target.value } }))}/>
                        )}
                        <input className="text-input" aria-label={`A note for ${member.name}`} placeholder="Note for them" maxLength={1000}
                          value={memberMarks[member.email]?.note ?? ''}
                          onChange={(event) => setMemberMarks((current) => ({ ...current, [member.email]: { ...current[member.email], note: event.target.value } }))}/>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {submission.locationTries.length > 0 && (
            <section aria-label="Where it was handed in from">
              <h3 className="asg-sub">Where it was handed in from</h3>
              <ul className="asg-tries">
                {submission.locationTries.map((entry, index) => (
                  <li key={index}>
                    <span>{shortDateTime(entry.at)} · {LOCATION_WORDS[entry.result] || entry.result}{entry.distanceMeters !== null ? ` · ${entry.distanceMeters} m away` : ''}{entry.accuracyMeters !== null ? ` (±${entry.accuracyMeters} m)` : ''}</span>
                    {entry.latitude !== null && <a href={mapLink(entry.latitude, entry.longitude)} target="_blank" rel="noopener noreferrer">Map</a>}
                    {(entry.flags || []).map((flag) => <small key={flag.id} className="asg-flag">{flag.text}</small>)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {handedIn ? (
            <section className="asg-marking" aria-label="Marks and feedback">
              {marked && (
                <div className="asg-marks-field">
                  <label className="field-label" htmlFor="asg-give-marks">{members.length ? 'Marks for the group' : 'Marks'}</label>
                  <span className="asg-marks-wrap">
                    <input id="asg-give-marks" name="marks" className="text-input" type="number" inputMode="decimal" min="0" max={assignment.marks} step="0.5"
                      value={marks} onChange={(event) => setMarks(event.target.value)}/>
                    <span aria-hidden="true">/ {assignment.marks}</span>
                  </span>
                </div>
              )}
              <label className="field-label" htmlFor="asg-feedback">Feedback</label>
              <textarea id="asg-feedback" name="feedback" className="text-input asg-feedback" rows={4} maxLength={4000} placeholder="What went well, what to improve…"
                value={feedback} onChange={(event) => setFeedback(event.target.value)}/>
              <div className="min-actions">
                {submission.status === 'returned' ? (
                  <>
                    <button className="button button-quiet" type="button" disabled={busy} onClick={() => save(false)}><Undo2 size={15} aria-hidden="true"/>Take back</button>
                    <button className="button button-primary" type="button" disabled={busy} onClick={() => save()}>Save</button>
                  </>
                ) : (
                  <>
                    <button className="button button-secondary" type="button" disabled={busy} onClick={() => save()}>Save</button>
                    <button className="button button-primary" type="button" disabled={busy} onClick={() => save(true)}><Send size={15} aria-hidden="true"/>Return to {members.length ? 'the group' : 'student'}</button>
                  </>
                )}
              </div>
              {submission.status === 'returned' && <p className="help"><RotateCcw size={13} aria-hidden="true"/> Returned {dateTime(submission.returnedAt)}. Changes you save show to the student at once.</p>}
            </section>
          ) : (
            <p className="help"><FileUp size={14} aria-hidden="true"/> Uploaded but not handed in. It is handed in by itself when the assignment closes{assignment.lateMode === 'always' ? ' - this one never closes, so it waits for the student' : ''}.</p>
          )}
        </div>
      )}
    </Modal>
  );
}
