import { Copy } from 'lucide-react';
import { Modal } from '../../components/Modal.jsx';
import { teacherClassPath } from '../../lib/classroom-paths.js';

/**
 * What to put on the projector for students to join: the QR, the code in
 * large type for those typing it (a tap copies it), and the link. The QR is drawn by the server
 * (as a quiz's is) and asked for again whenever the code changes.
 */
export function JoinQrDialog({ classroom, joinUrl, onClose, onCopy }) {
  return (
    <Modal onClose={onClose} label={`Join ${classroom.title}`} className="cls-dialog cls-qr-dialog">
      <h2>Join {classroom.title}</h2>
      <p className="cls-qr-help">Scan with a phone camera, or open the link and type the code.</p>
      <img className="cls-qr" src={`${teacherClassPath(classroom.code)}/qr.svg?code=${encodeURIComponent(classroom.joinCode)}`}
        alt={`QR code that opens the join page for ${classroom.title}`} width="320" height="320"/>
      {/* The code in large type for those typing it; a tap copies it. */}
      <button type="button" className="cls-qr-code" translate="no" onClick={() => onCopy(classroom.joinCode, 'Join code')} data-tip="Copy the join code"
        aria-label={`Join code ${classroom.joinCode.split('').join(' ')}, copy`}>
        {classroom.joinCode}<Copy size={18} aria-hidden="true"/>
      </button>
      <div className="cls-qr-link">
        <span title={joinUrl}>{joinUrl}</span>
        <button className="button button-secondary button-small" type="button" onClick={() => onCopy(joinUrl, 'Join link')}><Copy size={15} aria-hidden="true"/>Copy link</button>
      </div>
      {!classroom.autoApprove && <p className="cls-qr-note">Students who join wait until you approve them (Students tab).</p>}
    </Modal>
  );
}
