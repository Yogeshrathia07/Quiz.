import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** Long enough to move the pointer from the words onto the note (to follow a link in it) without it closing. */
const CLOSE_DELAY = 160;

/**
 * What a heading, a label or a switch is for, shown while the pointer rests
 * on its words - no icon. A tap shows it on a touch screen (another tap, a tap
 * elsewhere or Escape hides it), and keyboard focus shows it too. The note
 * stays while the pointer moves onto it, so a link in it can be followed.
 *
 * Returns `anchor` (put on the words: positions the note, answers the
 * pointer), `focus` (put on what takes keyboard focus: the words themselves,
 * or the row around a switch), `props` (both, for one element), the note's id
 * for `aria-describedby`, and `hint`, the note itself, rendered on the page
 * through a portal so no card that clips its content cuts it off. A click in
 * the note is not a click outside a settings panel it was opened from.
 */
export function useHoverHint(description) {
  const id = useId();
  const row = useRef(null);
  const note = useRef(null);
  const timer = useRef(0);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(null);
  const stopTimer = () => { window.clearTimeout(timer.current); timer.current = 0; };
  const show = () => { stopTimer(); setOpen(true); };
  const close = () => { stopTimer(); setOpen(false); setPlace(null); };
  const closeSoon = () => { stopTimer(); timer.current = window.setTimeout(close, CLOSE_DELAY); };

  useEffect(() => stopTimer, []);
  useLayoutEffect(() => {
    if (!open || !row.current || !note.current) return;
    const at = row.current.getBoundingClientRect();
    const box = note.current.getBoundingClientRect();
    const left = Math.max(12, Math.min(at.left, window.innerWidth - box.width - 12));
    const below = at.bottom + 6;
    const top = below + box.height <= window.innerHeight - 12 ? below : Math.max(12, at.top - box.height - 6);
    setPlace({ left, top });
    // Placed once when it opens: `description` may be new markup on every render.
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      // Dismiss the note first, without closing the dialog or panel behind it.
      event.stopPropagation();
      close();
    };
    const outside = (event) => { if (!row.current?.contains(event.target) && !note.current?.contains(event.target)) close(); };
    const onScroll = (event) => { if (!note.current?.contains(event.target)) close(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  if (!description) return { anchor: {}, focus: {}, props: {}, describedBy: undefined, hint: null };
  const anchor = {
    ref: row,
    onPointerEnter: (event) => { if (event.pointerType !== 'touch') show(); },
    // Touch sends pointerleave as the finger lifts: a tap keeps its note until the next tap.
    onPointerLeave: (event) => { if (event.pointerType !== 'touch') closeSoon(); },
    onPointerDown: (event) => { if (event.pointerType === 'touch') { if (open) close(); else show(); } }
  };
  const focus = {
    onFocusCapture: show,
    onBlurCapture: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }
  };
  return {
    describedBy: id,
    anchor,
    focus,
    props: { ...anchor, ...focus },
    hint: createPortal(
      <span ref={note} id={id} role="tooltip" hidden={!open} className="hover-note" data-panel-child=""
        onPointerEnter={stopTimer} onPointerLeave={(event) => { if (event.pointerType !== 'touch') closeSoon(); }}
        style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}>{description}</span>,
      document.body
    )
  };
}

/**
 * Words - a heading, a label - that show what they are about when pointed
 * at, tapped or reached with Tab: a faint dotted underline is all that says
 * so. `focusable={false}` inside a <label>, whose own control takes focus and
 * gets `aria-describedby` instead (see Stepper).
 */
export function HoverText({ info, children, focusable = true }) {
  const hover = useHoverHint(info || null);
  if (!info) return children;
  return (
    <>
      <span {...(focusable ? hover.props : hover.anchor)} className="hover-text" tabIndex={focusable ? 0 : undefined}
        aria-describedby={focusable ? hover.describedBy : undefined}>{children}</span>
      {hover.hint}
    </>
  );
}
