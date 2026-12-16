import { useState } from 'react';
import { LogIn } from 'lucide-react';
import { post } from '../../lib/api.js';
import { JOIN_CODE_LENGTH, normalizeJoinCode } from '../../../../src/domain/classroom.js';

/** The box a student types a class's join code into: any case, spaces or dashes. */
export function JoinCodeForm({ onJoined, showToast }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = normalizeJoinCode(code);

  const join = async (event) => {
    event.preventDefault();
    if (clean.length !== JOIN_CODE_LENGTH) { showToast(`A join code has ${JOIN_CODE_LENGTH} letters and numbers.`); return; }
    setBusy(true);
    try {
      const reply = await post(`/api/classroom-join/${encodeURIComponent(clean)}`);
      setCode('');
      if (reply.membership?.status === 'pending') showToast('Asked to join. Your teacher will let you in.', 'success');
      onJoined(reply);
    } catch (error) {
      showToast(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="cls-join-form" onSubmit={join}>
      <input className="text-input cls-join-input" name="join-code" aria-label="Classroom join code" placeholder="Code, e.g. K7Q2MX"
        autoComplete="off" autoCapitalize="characters" spellCheck="false" maxLength="12" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())}/>
      <button className="button button-primary" type="submit" disabled={busy || !clean}><LogIn size={16} aria-hidden="true"/>{busy ? 'Joining…' : 'Join'}</button>
    </form>
  );
}
