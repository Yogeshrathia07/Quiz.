import { ApiError, isRetryable } from './api.js';

/*
 * One file to the server, with its progress, and sent again by itself when
 * the connection drops or the server says it is busy - always under the same
 * upload id, so the server takes it once however many times it arrives
 * (services/assignment-service.js, attempt-service.js). The body is the
 * file's bytes as they are; its name and type travel in headers.
 */

/** A name for one upload, made once and kept through every retry. */
export const newUploadId = () => {
  const bytes = new Uint8Array(12);
  (globalThis.crypto || window.crypto).getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = window.setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { window.clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); }, { once: true });
});

/** One try: resolves with the server's reply, or rejects with an ApiError carrying its status (0 for no connection). */
function sendOnce(url, file, { method = 'PUT', headers = {}, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, url);
    request.withCredentials = true;
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.setRequestHeader('x-file-name', encodeURIComponent(file.name || 'file'));
    request.setRequestHeader('x-file-type', file.type || '');
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, String(value));
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress?.(event.loaded / event.total); };
    request.onload = () => {
      let data = {};
      try { data = JSON.parse(request.responseText || '{}'); } catch { /* an error page from in front of the server */ }
      if (request.status >= 200 && request.status < 300) { resolve(data); return; }
      const error = new ApiError(data.error || 'The file could not be sent.', request.status, data.code || null);
      error.retryAfter = Number(request.getResponseHeader('retry-after')) || 0;
      reject(error);
    };
    request.onerror = () => reject(new ApiError('No connection. Your file is sent again when you are back online.', 0));
    request.ontimeout = () => reject(new ApiError('The connection is taking too long. Your file is sent again.', 408));
    request.timeout = 10 * 60_000;
    signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.onabort = () => reject(new DOMException('Stopped', 'AbortError'));
    request.send(file);
  });
}

/**
 * Sends `file` to `url`, trying again after a dropped connection, a busy
 * server or a timeout: after the server's Retry-After, else 1, 2, 4, 8, 16
 * seconds (with a little spread, so a room does not retry in step). A
 * refusal - wrong kind, too big, handed in - is final and rejects at once.
 * `onRetry(error, seconds)` hears each wait.
 */
export async function sendFile(url, file, { tries = 6, onRetry, ...options } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await sendOnce(url, file, options);
    } catch (error) {
      if (error?.name === 'AbortError' || !isRetryable(error) || attempt >= tries) throw error;
      const seconds = error.retryAfter || Math.min(16, 2 ** (attempt - 1));
      const ms = seconds * 1000 * (0.8 + Math.random() * 0.4);
      onRetry?.(error, Math.round(ms / 1000));
      await wait(ms, options.signal);
    }
  }
}
