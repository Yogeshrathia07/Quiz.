import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CircleAlert, File as FileIcon, FileImage, FileText, FileArchive, RotateCw, Upload, X } from 'lucide-react';
import { acceptAttribute, kindOfName, kindsSentence } from '../../../../src/domain/file-types.js';
import { compressImage, sizeLabel } from '../../lib/image-compress.js';
import { isRetryable } from '../../lib/api.js';
import { newUploadId, sendFile } from '../../lib/send-file.js';
import { serverNow } from '../../lib/server-clock.js';

/*
 * Files on their way: a drop area (with the phone's camera beside it), the
 * files sending with their progress, and those that could not be sent with
 * a way to try again. Shared by a student's hand-in and the teacher's own
 * files on an assignment.
 */

/** Photos bigger than this are made smaller before sending: a phone's 6 MB photo of a page reads as well at a few hundred KB. */
const SHRINK_OVER_BYTES = 1.5 * 1024 * 1024;
const SHRINKABLE = ['image/jpeg', 'image/png', 'image/webp'];

/** An icon for a file by its kind. */
export function FileKindIcon({ name, size = 16 }) {
  const kind = kindOfName(name);
  const Icon = kind === 'pictures' ? FileImage : kind === 'zip' ? FileArchive : ['pdf', 'word', 'text'].includes(kind) ? FileText : FileIcon;
  return <Icon size={size} aria-hidden="true"/>;
}

/** Why a file cannot be sent here, before it is sent, or '' when it can. */
export function fileProblem(file, { accept, maxMB }) {
  const kind = kindOfName(file.name);
  if (!kind || !accept.includes(kind)) return `${file.name}: hand in ${kindsSentence(accept, 'or')}.`;
  if (file.size > maxMB * 1024 * 1024 && !(SHRINKABLE.includes(file.type) && kind === 'pictures')) return `${file.name} is over ${maxMB} MB.`;
  if (!file.size) return `${file.name} is empty.`;
  return '';
}

/** A big photo, made smaller first (it keeps its name, with its new ending); anything else as it is. */
async function readied(file) {
  if (!SHRINKABLE.includes(file.type) || file.size <= SHRINK_OVER_BYTES) return file;
  try {
    const { blob } = await compressImage(file);
    const ending = blob.type === 'image/webp' ? 'webp' : 'jpg';
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.${ending}`, { type: blob.type, lastModified: file.lastModified });
  } catch {
    return file;
  }
}

/**
 * Uploads in progress. `urlFor(uploadId)` is where each goes; `onSent(reply)`
 * hears each one the server took. A failed one stays, with Retry, under the
 * same upload id - so the server takes it once.
 */
export function useUploads({ urlFor, method = 'PUT', onSent, showToast }) {
  const [items, setItems] = useState([]);
  const files = useRef(new Map());
  const alive = useRef(true);
  // Set on every mount, not only the first: React may mount, unmount and mount again.
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const patch = (key, change) => { if (alive.current) setItems((list) => list.map((item) => (item.key === key ? { ...item, ...change } : item))); };

  const run = useCallback(async (key) => {
    const file = files.current.get(key);
    patch(key, { state: 'sending', progress: 0, error: '' });
    try {
      const reply = await sendFile(urlFor(key), file, {
        method,
        // When it began, on the server's clock: one begun before hand-ins closed may finish after.
        headers: { 'x-started-at': String(Math.round(serverNow())) },
        onProgress: (progress) => patch(key, { progress, state: 'sending' }),
        onRetry: (_error, seconds) => patch(key, { state: 'waiting', error: `Sending again in ${seconds} s…` })
      });
      files.current.delete(key);
      if (alive.current) setItems((list) => list.filter((item) => item.key !== key));
      await onSent?.(reply);
    } catch (error) {
      // Refused (wrong kind, too big, handed in): sending it again would only be refused again.
      patch(key, { state: 'failed', error: error.message, retryable: isRetryable(error) });
      if (error.status && error.status !== 0) showToast?.(error.message);
    }
  }, [urlFor, method, onSent, showToast]);

  const add = useCallback(async (list) => {
    for (const original of list) {
      const file = await readied(original);
      const key = newUploadId();
      files.current.set(key, file);
      setItems((current) => [...current, { key, name: file.name, size: file.size, progress: 0, state: 'sending', error: '' }]);
      void run(key);
    }
  }, [run]);

  const drop = useCallback((key) => {
    files.current.delete(key);
    setItems((list) => list.filter((item) => item.key !== key));
  }, []);

  return { items, add, retry: run, drop, busy: items.some((item) => item.state !== 'failed') };
}

/** Files sending, with their progress; those that failed, with Retry and Remove. */
export function UploadRows({ uploads }) {
  if (!uploads.items.length) return null;
  return (
    <ul className="asg-files is-sending" aria-label="Sending">
      {uploads.items.map((item) => (
        <li key={item.key} className={`asg-file is-${item.state}`}>
          <FileKindIcon name={item.name}/>
          <span className="asg-file-main">
            <span className="asg-file-name">{item.name}</span>
            {item.state === 'failed'
              ? <small className="asg-file-error"><CircleAlert size={13} aria-hidden="true"/>{item.error || 'Not sent.'}</small>
              : <small>{item.state === 'waiting' ? item.error : `${sizeLabel(item.size)} · sending ${Math.round(item.progress * 100)}%`}</small>}
            {item.state !== 'failed' && (
              <span className="asg-progress" role="progressbar" aria-label={`Sending ${item.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(item.progress * 100)}>
                <span style={{ width: `${Math.round(item.progress * 100)}%` }}/>
              </span>
            )}
          </span>
          {item.state === 'failed' && (
            <span className="asg-file-actions">
              {item.retryable && <button type="button" className="button button-secondary button-small" onClick={() => uploads.retry(item.key)}><RotateCw size={14} aria-hidden="true"/>Retry</button>}
              <button type="button" className="icon-button asg-file-remove" aria-label={`Remove ${item.name}`} data-tip="Remove" onClick={() => uploads.drop(item.key)}><X size={15} aria-hidden="true"/></button>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Room left, as people say it: "25 MB", "18.2 MB", "640 KB". */
export const roomLabel = (bytes) => (bytes >= 1024 * 1024 ? `${parseFloat((bytes / 1024 / 1024).toFixed(1))} MB` : sizeLabel(bytes));

/** A photo made smaller before it is sent: its size now says little about the size it will be. */
const shrinks = (file) => SHRINKABLE.includes(file.type) && kindOfName(file.name) === 'pictures' && file.size > SHRINK_OVER_BYTES;

/**
 * Where files are chosen or dropped: one dashed tile, the whole of it a
 * button - and on a phone, Take photo under it. Only the kinds taken, and
 * what fits (`spaceLeft`: the bytes left in a hand-in's space; or `maxMB`
 * for each file), are let through; why not is said at once, before anything
 * is sent. The server has the last word.
 */
export function FileDrop({ accept, maxMB = null, spaceLeft = null, maxFiles = 10, multiple = true, disabled = false, onFiles, showToast, title = 'Add files', camera = true }) {
  const [over, setOver] = useState(false);
  const picker = useRef(null);
  const photo = useRef(null);
  const choose = (list) => {
    const chosen = [...(list || [])].slice(0, Math.max(0, maxFiles));
    if (!chosen.length) return;
    const problem = chosen.map((file) => fileProblem(file, { accept, maxMB: maxMB ?? Infinity })).find(Boolean);
    if (problem) { showToast?.(problem); return; }
    if (spaceLeft !== null) {
      const needed = chosen.filter((file) => !shrinks(file)).reduce((sum, file) => sum + file.size, 0);
      if (needed > spaceLeft) { showToast?.(`Not enough space: ${chosen.length === 1 ? 'this file needs' : 'these need'} ${roomLabel(needed)}, and ${roomLabel(spaceLeft)} is left.`); return; }
    }
    onFiles(chosen);
  };
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
  return (
    <div className="asg-drop-area">
      <button type="button" className={`asg-drop${over ? ' is-over' : ''}`} disabled={disabled} onClick={() => picker.current?.click()}
        onDragOver={(event) => { if (!hasFiles(event) || disabled) return; event.preventDefault(); setOver(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(false); }}
        onDrop={(event) => { if (!hasFiles(event)) return; event.preventDefault(); setOver(false); if (!disabled) choose(event.dataTransfer.files); }}>
        <Upload size={20} aria-hidden="true"/>
        <span className="asg-drop-words">
          <strong>{title}</strong>
          <span>{kindsSentence(accept)} · {spaceLeft !== null ? `${roomLabel(spaceLeft)} left` : `up to ${maxMB} MB each`}</span>
        </span>
      </button>
      {camera && accept.includes('pictures') && (
        <button type="button" className="button button-secondary asg-camera-button" disabled={disabled} onClick={() => photo.current?.click()}>
          <Camera size={16} aria-hidden="true"/>Take photo
        </button>
      )}
      <input ref={picker} className="sr-only" type="file" name="files" multiple={multiple} accept={acceptAttribute(accept)} tabIndex={-1} aria-hidden="true"
        onChange={(event) => { choose(event.target.files); event.target.value = ''; }}/>
      <input ref={photo} className="sr-only" type="file" name="photo" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true"
        onChange={(event) => { choose(event.target.files); event.target.value = ''; }}/>
    </div>
  );
}
