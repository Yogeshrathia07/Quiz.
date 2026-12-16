import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CircleAlert, FileUp, RotateCw, X } from 'lucide-react';
import { api } from '../../lib/api.js';
import { sizeLabel } from '../../lib/image-compress.js';
import { addFile, dropFile, pendingFor, retryFile, subscribe } from '../../lib/answer-uploads.js';
import { openFilePicker, withoutAwayCheck } from '../../lib/useAwayMonitor.js';
import { acceptAttribute, kindOfName, kindsSentence } from '../../../../src/domain/file-types.js';
import { PICKER_ALLOWANCE_MS } from '../../../../src/domain/answer-files.js';
import { FileKindIcon } from '../assignment/uploads.jsx';

/** A photo is kept at most this wide or tall: a page of working reads clearly, and sends in seconds. */
const PHOTO_SIDE = 2000;

const fileUrl = (attemptId, fileId) => `/api/test-attempts/${encodeURIComponent(attemptId)}/files/${encodeURIComponent(fileId)}`;

/**
 * The camera, inside the test page: the student never leaves the paper to
 * take a photo of their working. A preview, then Use photo or Retake.
 * Needs the site on HTTPS (a browser opens the camera only there).
 */
function CameraCapture({ onPhoto, onClose }) {
  const video = useRef(null);
  const stream = useRef(null);
  const [problem, setProblem] = useState('');
  const [shot, setShot] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setProblem(window.isSecureContext === false ? 'The camera opens only on a secure (https) page. Tell your teacher.' : 'This browser cannot open the camera.');
      return undefined;
    }
    // The permission question takes focus from the page: that is not leaving the test.
    withoutAwayCheck(() => navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } }, audio: false }))
      .then((media) => {
        if (stopped) { media.getTracks().forEach((track) => track.stop()); return; }
        stream.current = media;
        if (video.current) video.current.srcObject = media;
      })
      .catch((error) => setProblem(error?.name === 'NotAllowedError' ? 'Camera access was refused. Allow the camera for this site in the browser\'s settings, then try again.' : 'The camera could not be opened.'));
    return () => {
      stopped = true;
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const take = () => {
    const source = video.current;
    if (!source?.videoWidth) return;
    const scale = Math.min(1, PHOTO_SIDE / Math.max(source.videoWidth, source.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(source.videoWidth * scale);
    canvas.height = Math.round(source.videoHeight * scale);
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], `photo-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.jpg`, { type: 'image/jpeg' });
      setShot({ file, url: URL.createObjectURL(blob) });
    }, 'image/jpeg', 0.85);
  };

  return createPortal(
    <div className="fa-camera" role="dialog" aria-modal="true" aria-label="Take a photo of your answer">
      {problem ? (
        <div className="fa-camera-problem">
          <CircleAlert size={22} aria-hidden="true"/>
          <p>{problem}</p>
          <button className="button button-secondary" type="button" onClick={onClose}>Close</button>
        </div>
      ) : (
        <>
          {shot ? <img className="fa-camera-view" src={shot.url} alt="The photo just taken"/>
            : <video ref={video} className="fa-camera-view" autoPlay playsInline muted onLoadedMetadata={() => setReady(true)}/>}
          {/* Until the picture comes: what it is waiting for (the browser's own question, on a first use). */}
          {!shot && !ready && <p className="fa-camera-wait" role="status">Opening the camera… allow it if your browser asks.</p>}
          {/* As a phone's camera: the shutter in the middle, Cancel (or Retake) on the left, Use photo on the right. */}
          <div className="fa-camera-bar">
            <button className="button button-secondary" type="button" onClick={shot ? () => setShot(null) : onClose}>{shot ? 'Retake' : 'Cancel'}</button>
            {shot ? <span aria-hidden="true"/> : <button className="fa-shutter" type="button" aria-label="Take the photo" disabled={!ready} onClick={take}><span aria-hidden="true"/></button>}
            {shot ? <button className="button button-primary" type="button" onClick={() => onPhoto(shot.file)}>Use photo</button> : <span aria-hidden="true"/>}
          </div>
        </>
      )}
    </div>,
    document.body
  );
}

/**
 * A file-upload question's answer: the files sent (each to open again, and to
 * take out while the paper is open), those on their way, and Take photo /
 * Choose file. A file is kept on the device the moment it is picked
 * (lib/answer-uploads.js), so a dropped connection or a reload never loses
 * it. `onFiles(files)`: the files the server now holds, for the paper.
 */
export function FileAnswer({ question, attemptId, onFiles, showProblem }) {
  const rules = question.upload;
  const [files, setFiles] = useState(question.files || []);
  const [pending, setPending] = useState(() => pendingFor(attemptId, question.id));
  const [camera, setCamera] = useState(false);
  const [removing, setRemoving] = useState('');
  const picker = useRef(null);
  const endPicker = useRef(null);

  useEffect(() => { setFiles(question.files || []); }, [question.files]);
  useEffect(() => subscribe((event) => {
    if (event.type === 'sent' && event.attemptId === attemptId && event.questionId === question.id && event.reply?.files) {
      setFiles(event.reply.files);
      onFiles?.(event.reply.files);
    }
    setPending(pendingFor(attemptId, question.id));
  }), [attemptId, question.id, onFiles]);

  const room = Math.max(0, rules.maxFiles - files.length - pending.filter((entry) => entry.state !== 'failed').length);
  const canAdd = !question.locked && room > 0;
  const add = useCallback((list) => {
    for (const file of [...(list || [])].slice(0, room)) {
      const kind = kindOfName(file.name) || (file.type?.startsWith('image/') ? 'pictures' : null);
      if (!kind || !rules.accept.includes(kind)) { showProblem?.(`${file.name}: this question takes ${kindsSentence(rules.accept, 'or')}.`); continue; }
      if (file.size > rules.maxMB * 1024 * 1024) { showProblem?.(`${file.name} is over ${rules.maxMB} MB.`); continue; }
      void addFile(attemptId, question.id, file);
    }
  }, [room, rules, attemptId, question.id, showProblem]);

  const choose = () => {
    // The device's picker hides the page: allowed for a while, not counted as leaving (useAwayMonitor).
    endPicker.current = openFilePicker(PICKER_ALLOWANCE_MS);
    const back = () => { window.removeEventListener('focus', back); window.setTimeout(() => endPicker.current?.(), 500); };
    window.addEventListener('focus', back);
    picker.current?.click();
  };

  const remove = async (file) => {
    setRemoving(file.id);
    try {
      const reply = await api(`/api/test-attempts/${encodeURIComponent(attemptId)}/questions/${question.id}/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
      setFiles(reply.files);
      onFiles?.(reply.files);
    } catch (error) { showProblem?.(error.message); } finally { setRemoving(''); }
  };

  return (
    <div className="fa-answer">
      {(files.length > 0 || pending.length > 0) && (
        <ul className="asg-files fa-files">
          {files.map((file) => (
            <li key={file.id} className="asg-file">
              <FileKindIcon name={file.name}/>
              <span className="asg-file-main">
                <a className="asg-file-name" href={fileUrl(attemptId, file.id)} target="_blank" rel="noopener noreferrer">{file.name}</a>
                <small>{sizeLabel(file.bytes)}{file.late ? ' · arrived late' : ' · saved'}</small>
              </span>
              {!question.locked && (
                <span className="asg-file-actions">
                  <button type="button" className="icon-button asg-file-remove" aria-label={`Remove ${file.name}`} data-tip="Remove" disabled={removing === file.id} onClick={() => remove(file)}>
                    <X size={15} aria-hidden="true"/>
                  </button>
                </span>
              )}
            </li>
          ))}
          {pending.map((entry) => (
            <li key={entry.uploadId} className={`asg-file is-${entry.state}`}>
              <FileKindIcon name={entry.name}/>
              <span className="asg-file-main">
                <span className="asg-file-name">{entry.name}</span>
                {entry.state === 'failed'
                  ? <small className="asg-file-error"><CircleAlert size={13} aria-hidden="true"/>{entry.error}</small>
                  : <small>{entry.state === 'waiting' ? entry.error : `${sizeLabel(entry.size)} · sending ${Math.round((entry.progress || 0) * 100)}%`}</small>}
                {entry.state === 'sending' && (
                  <span className="asg-progress" role="progressbar" aria-label={`Sending ${entry.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((entry.progress || 0) * 100)}>
                    <span style={{ width: `${Math.round((entry.progress || 0) * 100)}%` }}/>
                  </span>
                )}
              </span>
              <span className="asg-file-actions">
                {entry.state === 'waiting' && <button type="button" className="icon-button" aria-label={`Send ${entry.name} now`} data-tip="Send now" onClick={() => retryFile(entry.uploadId)}><RotateCw size={15} aria-hidden="true"/></button>}
                {entry.state === 'failed' && <button type="button" className="icon-button asg-file-remove" aria-label={`Dismiss ${entry.name}`} data-tip="Dismiss" onClick={() => dropFile(entry.uploadId)}><X size={15} aria-hidden="true"/></button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!question.locked && (
        <div className="fa-actions">
          {rules.accept.includes('pictures') && (
            <button className="button button-secondary" type="button" disabled={!canAdd} onClick={() => setCamera(true)}><Camera size={17} aria-hidden="true"/>Take photo</button>
          )}
          {rules.camera !== 'only' && (
            <button className="button button-secondary" type="button" disabled={!canAdd} onClick={choose}><FileUp size={17} aria-hidden="true"/>Choose file</button>
          )}
          <span className="fa-count">{files.length} of {rules.maxFiles} file{rules.maxFiles === 1 ? '' : 's'}</span>
        </div>
      )}
      {!question.locked && rules.camera !== 'only' && <p className="fa-note">{kindsSentence(rules.accept)} · up to {rules.maxMB} MB each. Choosing a file opens your device's picker: come back within a minute.</p>}
      {rules.camera !== 'only' && (
        <input ref={picker} className="sr-only" type="file" name={`answer-${question.id}`} multiple={rules.maxFiles > 1} accept={acceptAttribute(rules.accept)} tabIndex={-1} aria-hidden="true"
          onChange={(event) => { endPicker.current?.(); add(event.target.files); event.target.value = ''; }}
          onCancel={() => endPicker.current?.()}/>
      )}
      {camera && <CameraCapture onClose={() => setCamera(false)} onPhoto={(file) => { setCamera(false); add([file]); }}/>}
    </div>
  );
}
