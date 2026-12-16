import { useCallback, useEffect, useRef, useState } from 'react';
import { isRetryable, post } from '../../lib/api.js';
import { serverNow } from '../../lib/server-clock.js';
import { apiPath, plural } from './attendance-paths.js';

/** The most sent in one request (MAX_MANUAL_MARKS in services/attendance-service.js). */
const BATCH_SIZE = 500;
/** The waits between tries while the server cannot be reached; after the last, whoever is left is reported. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000];

/** Who a person is across sessions: the server's registerKey (domain/attendance.js). */
export function personKey({ email, isGuest, sapId, name }) {
  if (email && !isGuest) return `email:${email.toLowerCase()}`;
  return sapId ? `guest-sap:${sapId}` : `guest-name:${String(name || '').trim().toLowerCase()}`;
}

/** A row for the marked list while its mark is on its way: present, as the teacher's word makes it. */
export const savingMark = (entry, round) => ({
  id: `saving:${entry.key}`, key: entry.key, name: entry.name, sapId: entry.sapId || null, email: entry.isGuest ? null : entry.email,
  isGuest: entry.isGuest, status: 'present', round, late: round > 1, markedAt: entry.queuedAt, confirmedAt: null, rejectedAt: null,
  location: null, addedByTeacher: true, sameDeviceAs: [], similarDeviceAs: [], saving: true
});

/** One toast for what a request did: who went in, and who did not and why. Someone already marked is not a failure. */
function report(batch, data, showToast) {
  const skipped = data.skipped || [];
  const left = new Set(skipped.map((entry) => entry.index));
  const added = batch.filter((_, index) => !left.has(index));
  const refused = skipped.filter((entry) => entry.code !== 'ALREADY_MARKED');
  const done = added.length === 1
    ? `${added[0].name} marked present${added[0].isGuest ? ' as a guest' : ''}.`
    : added.length ? `${plural(added.length, 'student')} marked present.` : '';
  if (refused.length) {
    showToast([done, `Not added - ${refused.map((entry) => `${entry.name}: ${entry.reason}`).join(' ')}`].filter(Boolean).join(' '), 'error');
  } else if (done) {
    showToast(done, 'success');
  } else if (skipped.length) {
    showToast(skipped.map((entry) => entry.reason).join(' '), 'info');
  }
}

/**
 * People the teacher adds by hand go into a queue, and the screen moves on at
 * once: they show as marked straight away (savingMark), the next search can
 * start, and the queue sends whoever is waiting - one request for however
 * many - in the background. While one request is out, the next ones wait and
 * go together after it.
 *
 * A lost connection is tried again on its own. Adding someone twice does no
 * harm (the server says ALREADY_MARKED), so trying again after a reply that
 * never arrived is safe. The queue outlives the screen: leaving it does not
 * drop anyone, and the toast still says how it went.
 *
 * Each entry: { key (personKey), name, sapId, email, isGuest, body (what the server is sent) }.
 */
export function useMarkQueue({ code, onSession, showToast }) {
  const [entries, setEntries] = useState([]);
  const [retrying, setRetrying] = useState(false);
  const queue = useRef([]);
  const sending = useRef(false);
  const failures = useRef(0);
  const retryTimer = useRef(0);
  const latest = useRef({ code, onSession, showToast });
  useEffect(() => { latest.current = { code, onSession, showToast }; });

  const send = useCallback(async () => {
    if (sending.current || !queue.current.length) return;
    window.clearTimeout(retryTimer.current);
    sending.current = true;
    const batch = queue.current.slice(0, BATCH_SIZE);
    const settle = () => {
      const sent = new Set(batch);
      queue.current = queue.current.filter((entry) => !sent.has(entry));
      setEntries(queue.current);
    };
    try {
      const data = await post(apiPath(latest.current.code, '/marks'), { people: batch.map((entry) => entry.body) });
      failures.current = 0;
      setRetrying(false);
      // The session with them in it first, then out of the queue: their rows never blink out.
      latest.current.onSession(data.session);
      settle();
      report(batch, data, latest.current.showToast);
    } catch (error) {
      if (isRetryable(error) && failures.current < RETRY_MS.length) {
        retryTimer.current = window.setTimeout(send, RETRY_MS[failures.current]);
        failures.current += 1;
        setRetrying(true);
        return;
      }
      failures.current = 0;
      setRetrying(false);
      settle();
      latest.current.showToast(`Not saved - ${batch.map((entry) => entry.name).join(', ')}: ${error.message}`, 'error');
    } finally {
      sending.current = false;
    }
    if (queue.current.length) send();
  }, []);

  /** Puts people in the queue - anyone already waiting is not added twice - and starts sending. */
  const add = useCallback((people) => {
    const waiting = new Set(queue.current.map((entry) => entry.key));
    const queuedAt = new Date(serverNow()).toISOString();
    const fresh = [];
    for (const person of people) {
      if (waiting.has(person.key)) continue;
      waiting.add(person.key);
      fresh.push({ ...person, queuedAt });
    }
    if (!fresh.length) return;
    queue.current = [...queue.current, ...fresh];
    setEntries(queue.current);
    send();
  }, [send]);

  // Closing the tab with marks still on their way would lose them: the browser asks first.
  const hasWaiting = entries.length > 0;
  useEffect(() => {
    if (!hasWaiting) return undefined;
    const hold = (event) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [hasWaiting]);

  return { entries, retrying, add };
}
