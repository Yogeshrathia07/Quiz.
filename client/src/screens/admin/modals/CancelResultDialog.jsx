import { useId, useState } from 'react';
import { FileX2 } from 'lucide-react';
import { ConfirmDialog } from '../../../components/ConfirmDialog.jsx';

/** As the server keeps it (admin-service REJECT_REASON_LIMIT). */
const REASON_LIMIT = 200;

/**
 * Cancelling a handed-in paper's result - for cheating, or anything that
 * voids it: what it does, and room for a reason only the teacher sees (their
 * Details, Log, the Results tag and the Excel). Keep result is focused first,
 * so Enter on the dialog never cancels by accident; Enter in the reason does.
 */
export function CancelResultDialog({ registration, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const id = useId();
  const confirm = () => onConfirm(reason.trim());
  return (
    <ConfirmDialog
      title={`Cancel ${registration.name}'s result?`}
      tone="danger" icon={FileX2} confirmLabel="Cancel result" cancelLabel="Keep result"
      onCancel={onClose} onConfirm={confirm}
      extra={(
        <label className="confirm-field" htmlFor={id}>
          <span>Reason <small>optional, only you see it</small></span>
          <input id={id} className="text-input" type="text" maxLength={REASON_LIMIT} autoComplete="off" placeholder="For example: used a phone"
            value={reason} onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); confirm(); } }}/>
        </label>
      )}
    >
      They will not see their marks or answers, and get no result email. Their score is left out of the class average, Analysis and ranks.
      The paper stays here, its marks shown in red; Restore result in the same menu puts everything back.
    </ConfirmDialog>
  );
}
