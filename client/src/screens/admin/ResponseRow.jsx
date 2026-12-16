import { ClipboardCheck, MoreVertical, PenLine } from 'lucide-react';
import { shortDateTime } from '../../lib/format.js';
import { initialsOf } from './review.js';
import { isGuest } from './student-filters.js';
import { PersonLink } from '../../components/PersonLink.jsx';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { studentMenuItems } from './StudentRow.jsx';

const isFaculty = (registration) => registration.accountType === 'faculty';

/**
 * One handed-in paper in the Results list: who, how much they answered, their
 * marks (and how many short answers still wait, or that the result was
 * cancelled), when they finished. A click anywhere on the row opens the
 * review at their paper (modals/ResultReviewModal.jsx); its ⋮ holds Review
 * (Mark, with answers still to mark) and the same choices as the student's ⋮
 * in the Students list (StudentRow studentMenuItems): SAP ID, exceptions,
 * reopening, restarting, cancelling or restoring the result.
 */
export function ResponseRow({ test, registration, onReview, isBusy, frozen = false, act, openSapId, openReopen, openCancel }) {
  const toMark = Math.max(0, (registration.manualTotal || 0) - (registration.manualGraded || 0));
  // Result cancelled by the teacher (rejected after handing in): the marks in red, why on hover.
  const cancelled = registration.status === 'rejected';
  const cancelledTip = `Result cancelled${registration.rejectReason ? `: ${registration.rejectReason}` : ''}. Hidden from the student and left out of the class figures.`;
  const marksText = `${registration.score ?? '—'}${registration.totalMarks ? ` of ${registration.totalMarks}` : ''} marks`;
  const marking = toMark > 0 && !frozen;
  const open = () => { if (!isBusy) onReview(registration); };
  return (
    <tr className="result-row" tabIndex={0} aria-label={`${registration.name}: ${marking ? 'mark' : 'review'}`}
      // A click in the ⋮'s menu (drawn over the page) reaches the row too: not a click on the row.
      onClick={(event) => { if (event.currentTarget.contains(event.target) && !event.target.closest('button, a, [role="menu"]')) open(); }}
      onKeyDown={(event) => { if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) { event.preventDefault(); open(); } }}>
      <td data-label="Student">
        <div className="person">
          <span className={`person-avatar${isGuest(registration) ? ' is-guest' : ''}`} aria-hidden="true">{initialsOf(registration.name)}</span>
          <div className="person-detail">
            <strong><PersonLink email={registration.email} guest={isGuest(registration)}>{registration.name}</PersonLink></strong>
            <span className="table-subtext">{isFaculty(registration) ? 'Faculty' : registration.sapId}</span>
          </div>
        </div>
      </td>
      <td data-label="Answered" className="cell-num col-answered">{registration.answeredCount}/{registration.totalQuestions}</td>
      <td data-label="Marks" className="cell-num">
        <span className={`result-score${cancelled ? ' is-cancelled' : ''}`}
          {...(cancelled ? { role: 'img', 'aria-label': `${marksText}. ${cancelledTip}`, 'data-tip': cancelledTip, 'data-tip-tone': 'danger' } : {})}><strong>{registration.score ?? '—'}</strong>{registration.totalMarks ? <span className="cell-of">/{registration.totalMarks}</span> : null}</span>
        {marking && <span className="result-to-mark" title={`${toMark} short answer${toMark === 1 ? '' : 's'} to mark`}><PenLine size={12} aria-hidden="true"/>{toMark}</span>}
      </td>
      <td data-label="Finished" className="cell-muted">{shortDateTime(registration.submittedAt)}</td>
      <td data-label="Actions" className="result-action">
        <ActionMenu
          disabled={isBusy}
          trigger="icon"
          align="right"
          label={<MoreVertical size={16} aria-label={`More for ${registration.name}`}/>}
          items={[
            // What the row's click does, named first: Mark while short answers wait, else Review.
            { label: marking ? 'Mark' : 'Review', icon: marking ? PenLine : ClipboardCheck, tone: 'info', onSelect: open },
            ...studentMenuItems({ test, registration, act, openSapId, openReopen, openCancel })
          ]}
        />
      </td>
    </tr>
  );
}
