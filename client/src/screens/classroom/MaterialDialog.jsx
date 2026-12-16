import { useEffect, useId, useRef, useState } from 'react';
import { File, Link2, Paperclip, Pin, Tag, Trash2, X } from 'lucide-react';
import { api, post } from '../../lib/api.js';
import { Modal } from '../../components/Modal.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { fileSize, plural } from '../../lib/classroom-paths.js';
import { looksLikeUrl, plainLines, soleLink } from '../../lib/material-text.js';
import { RichEditor } from './RichEditor.jsx';
import { MAX_MATERIAL_BYTES, MATERIAL_TYPES, TYPE_BY_EXTENSION } from '../../../../src/domain/classroom.js';

const ACCEPT = Object.keys(TYPE_BY_EXTENSION).map((ending) => `.${ending}`).join(',');
const endingOf = (name) => String(name || '').toLowerCase().split('.').pop();
/** The type to send a file as: what the browser says, else its ending (the server checks its bytes either way). */
const typeOf = (file) => (MATERIAL_TYPES[file.type] ? file.type : TYPE_BY_EXTENSION[endingOf(file.name)] || '');
const MAX_MB = Math.round(MAX_MATERIAL_BYTES / 1024 / 1024);
const MAX_FILES = 20;
const NOTE_MAX = 20000;
const ABOUT_MAX = 2000;
const KIND_WORDS = { note: 'note', file: 'file', link: 'link' };
const ATTACH_HINT = `Attach files: PDF, Word, PowerPoint, Excel, pictures, text or ZIP, up to ${MAX_MB} MB each`;
const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');

/** Why a chosen file cannot be shared, or '' when it can. */
function fileProblem(file) {
  if (!typeOf(file)) return `${file.name}: this kind of file cannot be shared. Use a PDF, Word, PowerPoint or Excel file, a picture, a text file or a ZIP.`;
  if (file.size > MAX_MATERIAL_BYTES) return `${file.name} is ${fileSize(file.size)}; a file can be at most ${MAX_MB} MB.`;
  if (!file.size) return `${file.name} is empty.`;
  return '';
}

/** A note left without a title takes its first line, without its formatting. */
function titleFrom(text) {
  const line = plainLines(text).map((entry) => entry.trim()).find(Boolean) || '';
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}
const hostOf = (address) => {
  try { return new URL(address).hostname.replace(/^www\./, ''); } catch { return ''; }
};
/** "Unit_2 slides.pdf" is "Unit 2 slides", as the server names it. */
const stemOf = (name) => String(name || '').replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim();

/**
 * One box for everything a teacher shares: a title and the text, written
 * as students will see it (RichEditor: bold, italic, lists, links), and
 * files attached with the paperclip or dropped on the box. What it becomes
 * follows from what is in it:
 *   - text: a note; a link on its own (an address pasted, or one linked
 *     line): that link, with the Open button students know;
 *   - files: each file, with the text as its description.
 * The title is optional: a note takes its first line, a file its name, a
 * link its words or its site. Topic and Pin sit below the box. Editing
 * opens the same box with what the item holds (a file keeps its file; to
 * replace it, add the new one).
 */
export function MaterialDialog({ code, material = null, startKind = 'note', topics = [], onClose, onSaved, showToast }) {
  const id = useId();
  const editing = Boolean(material);
  const kind = material?.kind || 'note';
  const [title, setTitle] = useState(material?.title || '');
  const [text, setText] = useState(material?.body || '');
  const [topic, setTopic] = useState(material?.topic || '');
  const [pinned, setPinned] = useState(Boolean(material?.pinned));
  const [files, setFiles] = useState([]);
  // A link item's own address (editing one).
  const [url, setUrl] = useState(kind === 'link' ? material.url || '' : '');
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState('');
  // Asking before closing over unsaved writing.
  const [discarding, setDiscarding] = useState(false);
  const picker = useRef(null);
  const editor = useRef(null);
  const form = useRef(null);
  const askedForFile = useRef(false);
  // Files already in the class when a later one failed: closing still refreshes the list.
  const shared = useRef(0);
  const base = `/api/admin/classrooms/${encodeURIComponent(code)}/materials`;

  // With files, the text describes them; on its own it is the note.
  const describing = editing ? kind !== 'note' : files.length > 0;

  // "Upload a file" (an empty class) opens the file picker straight away.
  useEffect(() => {
    if (editing || startKind !== 'file' || askedForFile.current) return;
    askedForFile.current = true;
    picker.current?.click();
  }, [editing, startKind]);

  const choose = (list) => {
    const chosen = [...(list || [])];
    if (!chosen.length) return;
    const problem = chosen.map(fileProblem).find(Boolean);
    if (problem) { showToast(problem); return; }
    setFiles((current) => [...current, ...chosen].slice(0, MAX_FILES));
  };

  // Files dragged over the box; leaving for one of its own children is not leaving. Words dropped go to the text.
  const drop = {
    onDragOver: (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (!editing) setDropping(true);
    },
    onDragLeave: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDropping(false); },
    onDrop: (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDropping(false);
      if (!editing) choose(event.dataTransfer.files);
    }
  };

  const saveEdit = async () => {
    const fallback = kind === 'note' ? titleFrom(text) : kind === 'link' ? hostOf(url) : stemOf(material.file?.name);
    setBusy('Saving…');
    await api(`${base}/${encodeURIComponent(material.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: title.trim() || fallback, topic, pinned, body: text, ...(kind === 'link' ? { url: url.trim() } : {}) })
    });
    onSaved('Saved.');
  };

  const shareText = async () => {
    if (!text.trim()) { showToast('Write something, paste a link or attach a file.'); editor.current?.focus(); return; }
    setBusy('Sharing…');
    const link = soleLink(text);
    if (link) {
      const words = link.text && !looksLikeUrl(link.text) ? link.text : '';
      await post(base, { kind: 'link', title: title.trim() || words || hostOf(link.href) || 'Link', url: link.href, topic, pinned, body: '' });
      onSaved('Link shared.');
      return;
    }
    await post(base, { kind: 'note', title: title.trim() || titleFrom(text), topic, pinned, body: text });
    onSaved('Note shared.');
  };

  const shareFiles = async () => {
    if (text.length > ABOUT_MAX) {
      showToast(`With files, the text is their description: at most ${ABOUT_MAX} characters. Share a longer note on its own.`);
      return;
    }
    // One file takes the title; several keep their own names.
    const own = files.length === 1 ? title.trim() : '';
    const extra = { ...(text.trim() ? { body: text } : {}), ...(pinned ? { pinned: true } : {}) };
    for (const [index, file] of files.entries()) {
      setBusy(files.length > 1 ? `Uploading ${index + 1} of ${files.length}…` : 'Uploading…');
      const query = new URLSearchParams({ name: file.name, ...(own ? { title: own } : {}), ...(topic.trim() ? { topic: topic.trim() } : {}) });
      const created = await api(`${base}/file?${query}`, { method: 'POST', body: file, timeoutMs: 300_000, headers: { 'content-type': typeOf(file) } });
      shared.current += 1;
      // Out of the box once it is in the class, so trying again does not share it twice.
      setFiles((current) => current.filter((entry) => entry !== file));
      if (Object.keys(extra).length) await api(`${base}/${encodeURIComponent(created.material.id)}`, { method: 'PATCH', body: JSON.stringify(extra) });
    }
    onSaved(shared.current === 1 ? 'File shared.' : `${plural(shared.current, 'file')} shared.`);
  };

  const save = async (event) => {
    event.preventDefault();
    try {
      if (editing) await saveEdit();
      else if (files.length) await shareFiles();
      else await shareText();
    } catch (error) {
      showToast(error.message);
      setBusy('');
    }
  };

  // Something written or attached that closing would lose.
  const dirty = editing
    ? title !== (material.title || '') || text !== (material.body || '') || topic !== (material.topic || '') || pinned !== Boolean(material.pinned) || (kind === 'link' && url !== (material.url || ''))
    : Boolean(title.trim() || text.trim() || topic.trim() || files.length);
  const close = () => {
    if (shared.current) onSaved(`${plural(shared.current, 'file')} shared.`);
    else if (dirty) setDiscarding(true);
    else onClose();
  };
  const heading = editing ? `Edit ${KIND_WORDS[kind]}` : 'Add material';
  const several = !editing && files.length > 1;
  const titleHint = several ? 'Each file keeps its own name'
    : editing ? 'Title'
      : files.length === 1 ? stemOf(files[0].name)
        : 'Title (optional)';
  const textHint = describing ? 'Add a description…' : 'Write a note, paste a link, or attach files…';
  const isBusy = Boolean(busy);

  return (
    <Modal onClose={isBusy ? () => {} : close} label={heading} className="cls-dialog cls-material-dialog">
      <h2>{heading}</h2>
      <form ref={form} className="cls-compose-form" onSubmit={save}>
        <div className={`cls-compose${dropping ? ' is-dropping' : ''}`} {...drop}>
          <input id={`${id}-title`} name="title" className="cls-compose-title" aria-label="Title" maxLength="160" autoComplete="off"
            value={several ? '' : title} disabled={several || isBusy} placeholder={titleHint} onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              // Enter goes on to the text, as in a notes app; Ctrl+Enter shares.
              if (event.key !== 'Enter' || event.ctrlKey || event.metaKey) return;
              event.preventDefault();
              editor.current?.focus();
            }}/>

          <RichEditor ref={editor} value={text} onChange={setText} label={describing ? 'Description' : 'Note'} placeholder={textHint}
            disabled={isBusy} autoFocus={!editing && startKind !== 'file'} limit={describing ? ABOUT_MAX : NOTE_MAX}
            onSubmit={() => form.current?.requestSubmit()}
            tools={!editing && (
              <button type="button" aria-label="Attach files" data-tip={ATTACH_HINT} disabled={isBusy || files.length >= MAX_FILES}
                onMouseDown={(event) => event.preventDefault()} onClick={() => picker.current?.click()}>
                <Paperclip size={17} aria-hidden="true"/>
              </button>
            )}>
            {(files.length > 0 || kind === 'file' || kind === 'link') && (
              <ul className="cls-compose-attached" aria-label="Attached">
                {editing && kind === 'file' && (
                  <li>
                    <File size={15} aria-hidden="true"/>
                    <span className="cls-compose-name">{material.file?.name}</span>
                    <small>{fileSize(material.file?.bytes)}</small>
                  </li>
                )}
                {editing && kind === 'link' && (
                  <li className="cls-compose-link">
                    <Link2 size={15} aria-hidden="true"/>
                    <input name="url" type="url" inputMode="url" aria-label="Link" placeholder="https://…" spellCheck={false} maxLength="2000"
                      required value={url} disabled={isBusy} onChange={(event) => setUrl(event.target.value)}/>
                  </li>
                )}
                {files.map((file, index) => (
                  <li key={`${file.name}-${file.size}-${index}`}>
                    <File size={15} aria-hidden="true"/>
                    <span className="cls-compose-name">{file.name}</span>
                    <small>{fileSize(file.size)}</small>
                    <button type="button" className="cls-compose-remove" aria-label={`Remove ${file.name}`} data-tip="Remove" disabled={isBusy}
                      onClick={() => setFiles((current) => current.filter((_entry, at) => at !== index))}>
                      <X size={14} aria-hidden="true"/>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </RichEditor>

          {dropping && <span className="cls-compose-drop" aria-hidden="true"><Paperclip size={20}/>Drop to attach</span>}
          {!editing && (
            <input ref={picker} className="sr-only" type="file" name="files" multiple accept={ACCEPT} tabIndex={-1} aria-hidden="true"
              onChange={(event) => { choose(event.target.files); event.target.value = ''; }}/>
          )}
        </div>

        <div className="cls-compose-foot">
          <label className="cls-compose-topic" data-tip="Topic: groups items together">
            <Tag size={15} aria-hidden="true"/>
            <input name="topic" aria-label="Topic" placeholder="Topic…" maxLength="60" list={`${id}-topics`} autoComplete="off"
              value={topic} disabled={isBusy} onChange={(event) => setTopic(event.target.value)}/>
          </label>
          <datalist id={`${id}-topics`}>{topics.map((entry) => <option key={entry} value={entry}/>)}</datalist>
          <button type="button" className={`cls-compose-pin${pinned ? ' is-on' : ''}`} aria-pressed={pinned} disabled={isBusy}
            data-tip="Pinned items show first, above every topic" onClick={() => setPinned((value) => !value)}>
            <Pin size={15} aria-hidden="true"/>Pin
          </button>
          <span className="cls-compose-actions">
            <button className="button button-quiet" type="button" onClick={close} disabled={isBusy}>Cancel</button>
            <button className="button button-primary" type="submit" disabled={isBusy}>
              {busy || (editing ? 'Save' : several ? `Share ${files.length}` : 'Share')}
            </button>
          </span>
        </div>
      </form>
      {discarding && (
        <ConfirmDialog title={editing ? 'Discard your changes?' : 'Discard this material?'} confirmLabel="Discard" icon={Trash2} tone="danger"
          onCancel={() => setDiscarding(false)} onConfirm={onClose}>
          {editing ? 'What you changed here is not saved.' : 'What you wrote and attached here is not shared yet.'}
        </ConfirmDialog>
      )}
    </Modal>
  );
}
