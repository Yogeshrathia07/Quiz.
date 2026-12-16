import { FILE_TYPES } from '../domain/file-types.js';

/**
 * Sends a stored file. PDFs, pictures a browser can show and text open in
 * the browser; anything else - and any file with ?download=1 - is saved.
 * Opened on its own, a file may show itself and nothing else: no script,
 * nothing loaded from elsewhere, never sniffed as another type, never kept
 * in a shared cache.
 */
export function sendStoredFile(req, res, { file, stream }, { label = 'File' } = {}) {
  const inline = Boolean(FILE_TYPES[file.type || file.contentType]?.inline) && req.query.download !== '1';
  const type = file.type || file.contentType || 'application/octet-stream';
  const ascii = String(file.name || 'file').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.set({
    'Content-Type': type === 'text/plain' ? 'text/plain; charset=utf-8' : type,
    'Content-Length': String(file.bytes),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name || 'file')}`,
    // As a classroom's shared files (no sandbox: Chrome will not show a PDF in a sandboxed page).
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store'
  });
  stream.once('error', (error) => {
    console.error('A stored file could not be read: %s - %s', label, error?.message);
    if (res.headersSent) res.destroy(); else res.status(404).json({ error: 'This file could not be read.' });
  });
  stream.pipe(res);
}
