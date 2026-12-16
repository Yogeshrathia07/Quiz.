import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';
import { useFloatingPanel } from '../../lib/useFloatingPanel.js';

/**
 * A tab's own settings, in the corner of its toolbar: a gear that opens them
 * beside it (Students - how students join; Quizzes - letting the class in;
 * Attendance - where short attendance starts; Materials - whether students
 * see them). Each setting is saved the moment it changes; the panel stays
 * open until a click outside it or Escape.
 */
export function SettingsGear({ label, title, children }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style } = useFloatingPanel(open, setOpen, 'right');
  return (
    <div className="cls-gear" ref={holder}>
      <button type="button" className="button button-secondary cls-gear-button" aria-label={label} data-tip={open ? undefined : label}
        aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}>
        <Settings size={18} aria-hidden="true"/>
      </button>
      {open && createPortal(
        <div ref={panel} className="menu-floating cls-settings-panel" role="dialog" aria-label={title} style={style}>
          <p className="cls-settings-title">{title}</p>
          {children}
        </div>,
        document.body
      )}
    </div>
  );
}
