import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useFloatingPanel } from '../lib/useFloatingPanel.js';

/**
 * A choice of one, drawn like the app's menus (the glass of ActionMenu) rather
 * than as the browser's own list - which on Windows opens light, and under
 * the dark theme's light text is all but unreadable. The button says what it
 * sets and what is chosen ("Sort  Name A–Z"); the list ticks the choice, may
 * be in headed groups, and works like a select from the keyboard: the arrows,
 * Home and End, Enter or Space to choose, Escape to close, a letter to jump.
 * Opened from inside another floating panel (a picker), it stays that panel's
 * child: a click in it does not close the panel, and Escape closes only the
 * list (useFloatingPanel, data-panel-child).
 *
 *   groups: [{ label?: string, options: [{ id, label }] }]
 *   active: the choice narrows something (lit like a filter that is on)
 */
export function ChoiceMenu({ label, value, groups, onChange, active = false }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style } = useFloatingPanel(open, setOpen, 'left');
  const button = useRef(null);
  const listId = useId();
  const options = groups.flatMap((group) => group.options);
  const chosen = options.find((option) => option.id === value) || options[0];

  // Open: the choice has the focus, so the arrows start from it.
  useEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() => panel.current?.querySelector('[aria-selected="true"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, panel]);

  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  const choose = (id) => { onChange(id); close(); };
  const onListKey = (event) => {
    const items = [...panel.current.querySelectorAll('[role="option"]')];
    const at = items.indexOf(document.activeElement);
    const move = (index) => items[Math.max(0, Math.min(items.length - 1, index))]?.focus();
    if (event.key === 'ArrowDown') { event.preventDefault(); move(at + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(at - 1); }
    else if (event.key === 'Home') { event.preventDefault(); move(0); }
    else if (event.key === 'End') { event.preventDefault(); move(items.length - 1); }
    // Handled here: the panel it was opened from stays open.
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'Tab') close(false);
    else if (event.key.length === 1 && /\S/.test(event.key)) {
      const letter = event.key.toLowerCase();
      [...items.slice(at + 1), ...items.slice(0, at + 1)].find((item) => item.textContent.trim().toLowerCase().startsWith(letter))?.focus();
    }
  };
  const onButtonKey = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
    else if (event.key === 'Escape' && open) { event.preventDefault(); close(); }
  };

  return (
    <div className={`choice-menu${active ? ' is-active' : ''}`} ref={holder}>
      {/* Its name is the words it shows, "Sort Name A–Z" (the space between them is not drawn in the
          flex row), so a voice command naming what is seen finds it. */}
      <button ref={button} type="button" className="choice-trigger" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        onClick={() => setOpen((value) => !value)} onKeyDown={onButtonKey}>
        <span className="choice-label">{label}</span>{' '}<span className="choice-value">{chosen.label}</span>
        <ChevronDown size={15} strokeWidth={2.5} aria-hidden="true"/>
      </button>
      {open && createPortal(
        <div ref={panel} id={listId} className="menu-items menu-floating choice-list" role="listbox" aria-label={label} style={style}
          data-panel-child="" onKeyDown={onListKey}>
          {groups.map((group, index) => (
            <div key={group.label || index} className="choice-group" role="group" aria-label={group.label || undefined}>
              {group.label && <p className="choice-group-label" aria-hidden="true">{group.label}</p>}
              {group.options.map((option) => {
                const on = option.id === chosen.id;
                return (
                  <button key={option.id} type="button" role="option" aria-selected={on} tabIndex={on ? 0 : -1}
                    className={on ? 'is-chosen' : undefined} onClick={() => choose(option.id)}>
                    <span className="choice-check" aria-hidden="true">{on && <Check size={14} strokeWidth={3}/>}</span>
                    {option.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}
