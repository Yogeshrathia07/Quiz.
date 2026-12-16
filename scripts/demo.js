/**
 * The site on demo data, to try it by hand - beside the real one, never in it.
 *
 *   npm run demo               demo data (made once), the API on :3100, the site on :5199
 *   npm run demo -- --fresh    the same, with the demo data made again from nothing
 *
 * Open http://localhost:5199 and sign in with an account from the list it
 * prints. The API runs on the demo database (`quiz_demo`, see
 * scripts/demo-data.js) with Redis and email off; the site is the Vite dev
 * server, so a change to the client shows at once. Ctrl+C stops both.
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PASSWORD, demoMongoUri, seedDemo } from './demo-data.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_PORT = 3100;
const SITE_PORT = 5199;
const api = `http://127.0.0.1:${API_PORT}`;

/** Whether something already answers on this port - over IPv4 or IPv6 (Vite's "localhost" may be either). */
const answers = (port, host) => new Promise((resolve) => {
  const socket = net.connect(port, host).once('connect', () => { socket.end(); resolve(true); }).once('error', () => resolve(false));
});
const inUse = async (port) => (await Promise.all([answers(port, '127.0.0.1'), answers(port, '::1')])).some(Boolean);

// Checked before anything is made, so a demo already running keeps its data.
for (const port of [API_PORT, SITE_PORT]) {
  if (await inUse(port)) {
    console.error(`Port ${port} is in use - is the demo already running? Stop it first (Ctrl+C in its window).`);
    process.exit(1);
  }
}

const made = await seedDemo({ fresh: process.argv.includes('--fresh') });

// The API, on the demo database only.
const server = spawn(process.execPath, ['src/server.js'], {
  cwd: root,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, PORT: String(API_PORT), MONGODB_URI: demoMongoUri(), REDIS_URL: '', BREVO_API_KEY: '',
    // Links the site gives out (an assignment's share link and QR) open the demo site itself, not the API behind it.
    PUBLIC_BASE_URL: `http://localhost:${SITE_PORT}` }
});
const stop = async (code = 0) => {
  server.kill();
  await site?.close().catch(() => {});
  process.exit(code);
};
server.on('exit', (code) => { if (code) { console.error(`The demo API stopped (exit ${code}).`); stop(1); } });
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// Up once it takes connections (it listens only after the database is ready).
const listening = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1').once('connect', () => { socket.end(); resolve(true); }).once('error', () => resolve(false));
});
for (let tries = 0; !(await listening(API_PORT)); tries += 1) {
  if (tries > 60) { console.error('The demo API did not start.'); await stop(1); }
  await new Promise((resolve) => setTimeout(resolve, 500));
}

// The site, its API calls sent to the demo API (never to the real one on :3000).
const { createServer } = await import('vite');
const site = await createServer({
  configFile: join(root, 'client/vite.config.js'),
  server: { port: SITE_PORT, strictPort: true, proxy: { '/api': api, '/auth': api, '/quiz-template.json': api, '/healthz': api } }
});
await site.listen();

console.log(`\nDemo site: http://localhost:${SITE_PORT}   (Ctrl+C stops it)`);
console.log(`Every account's password: ${DEMO_PASSWORD}`);
if (made) {
  console.log(`Teachers: ${made.teachers.map((person) => person.email).join(', ')}`);
  console.log(`Students: ${made.students.map((person) => person.email).join(', ')}`);
}
