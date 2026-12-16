import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

const MARGIN = 12;
/** A pointer passing over the (i) on its way elsewhere does not open it; one resting on it does. */
const OPEN_DELAY = 120;
/** Long enough to move the pointer from the (i) onto the note without it closing. */
const CLOSE_DELAY = 180;

/**
 * The "how this works" of a page, field or switch, kept out of the way: an (i)
 * whose note shows while the pointer rests on it - and stays while the pointer
 * moves onto the note to read it - or on a tap or click, which keeps it open
 * until another tap, Escape, a tap anywhere else, or the page scrolling. The
 * app carries no instructions of its own beyond what someone needs to act
 * right now.
 *
 * The note is placed on the screen itself, through a portal: under the (i),
 * moved left as far as it must to stay on screen, or above it when there is
 * no room below - so no card that clips its content, and no dialog, cuts it
 * off. Inside a switch's label a tap on the (i) does not flip the switch.
 *
 * `trigger` (with `triggerClass`) shows something else in place of the (i) -
 * a student's status sign, whose note lists all their signs.
 */
export function InfoTip({ label = 'About this page', trigger, triggerClass = 'info-tip-button', children }) {
  const [open, setOpen] = useState(false);
  // Opened by a tap or click: it stays when the pointer leaves.
  const [pinned, setPinned] = useState(false);
  const [place, setPlace] = useState(null);
  const holder = useRef(null);
  const button = useRef(null);
  const note = useRef(null);
  const timer = useRef(0);
  const noteId = useId();
  const clearTimer = () => { window.clearTimeout(timer.current); timer.current = 0; };
  const close = () => { clearTimer(); setOpen(false); setPinned(false); setPlace(null); };

  // Hover, for a mouse or pen only: a finger's tap is the click below.
  const hoverIn = (event) => {
    if (event.pointerType === 'touch') return;
    clearTimer();
    if (!open) timer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY);
  };
  const hoverOut = (event) => {
    if (event.pointerType === 'touch' || pinned) return;
    clearTimer();
    timer.current = window.setTimeout(() => { setOpen(false); setPlace(null); }, CLOSE_DELAY);
  };
  // A click on an open, unpinned note keeps it; a second click closes it.
  const onClick = () => {
    clearTimer();
    if (open && pinned) return close();
    setOpen(true);
    setPinned(true);
  };

  useEffect(() => clearTimer, []);

  useLayoutEffect(() => {
    if (!open || !button.current || !note.current) return;
    const at = button.current.getBoundingClientRect();
    const box = note.current.getBoundingClientRect();
    const left = Math.max(MARGIN, Math.min(at.left - 8, window.innerWidth - box.width - MARGIN));
    const below = at.bottom + 6;
    const above = at.top - box.height - 6;
    // Below when it fits, else above when that fits, else wherever keeps it all
    // on screen (the note scrolls inside itself past its maximum height).
    const fitsBelow = below + box.height <= window.innerHeight - MARGIN;
    const top = fitsBelow ? below : above >= MARGIN ? above : Math.max(MARGIN, window.innerHeight - MARGIN - box.height);
    setPlace({ left, top });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    // Escape closes the note only - not a settings panel or dialog it sits in (they skip a used Escape).
    const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); close(); } };
    const onPointer = (event) => { if (!holder.current?.contains(event.target) && !note.current?.contains(event.target)) close(); };
    // Only a new width (turning the phone) moves the (i): a phone's address bar
    // showing or hiding changes the height alone, and must not close the note.
    const width = window.innerWidth;
    const onResize = () => { if (window.innerWidth !== width) close(); };
    // A long note scrolls inside itself on a short screen (a phone held
    // sideways); that is reading it, not the page moving away from the (i).
    const onScroll = (event) => { if (!note.current?.contains(event.target)) close(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    // Inside a <label> (a switch row) a tap on the (i) must not flip the switch. A
    // click inside the note - a link in it - reaches here too, through the portal,
    // and is left to do what it does.
    <span className="info-tip" ref={holder} onPointerEnter={hoverIn} onPointerLeave={hoverOut}
      onClick={(event) => { if (!note.current?.contains(event.target)) event.preventDefault(); }}>
      <button ref={button} type="button" className={`${triggerClass}${open ? ' is-open' : ''}`} aria-label={label}
        aria-expanded={open} aria-controls={open ? noteId : undefined} onClick={onClick}>
        {trigger || <Info size={17} aria-hidden="true"/>}
      </button>
      {open && createPortal(
        <span ref={note} id={noteId} role="note" className="info-tip-note" data-panel-child="" onPointerEnter={hoverIn} onPointerLeave={hoverOut}
          style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}>{children}</span>,
        document.body
      )}
    </span>
  );
}
