import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useFloatingPanel } from '../lib/useFloatingPanel.js';

/**
 * One box in a form that opens a short list, in place of a row of buttons:
 * the form shows what is chosen in a line, and the other choices only when
 * asked. One choice, or - `multiple` - several, ticked with the list staying
 * open; the last one ticked cannot be unticked, so one is always chosen.
 * Each option may say what it does in a line under its name.
 *
 * From the keyboard it works like a select: the arrows open it and move
 * through it, Enter or Space chooses, Escape or Tab closes it and returns to
 * the box. Escape closes the list only, never the window it is in.
 *
 *   options: [{ value, title, description? }]
 *   value:   one option's value, or (multiple) an array of them
 *   summary: (multiple) the box's words for the values ticked
 */
export function PickMenu({ id, label, options, value, onChange, multiple = false, summary = null, disabled = false, className = '' }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style } = useFloatingPanel(open, setOpen, 'left');
  const button = useRef(null);
  const listId = useId();
  const isOn = (option) => (multiple ? value.includes(option.value) : option.value === value);
  const words = multiple
    ? (summary ? summary(value) : options.filter(isOn).map((option) => option.title).join(', '))
    : options.find(isOn)?.title || '';

  // Opened: the choice (or the first option) has the focus, so the arrows start from it.
  useEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() => (panel.current?.querySelector('[aria-selected="true"]') || panel.current?.querySelector('[role="option"]'))?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, panel]);

  const close = () => { setOpen(false); button.current?.focus(); };
  const pick = (option) => {
    if (!multiple) { onChange(option.value); close(); return; }
    const on = value.includes(option.value);
    if (on && value.length === 1) return;
    // In the options' own order, whatever order they were ticked in.
    onChange(options.map((entry) => entry.value).filter((entry) => (entry === option.value ? !on : value.includes(entry))));
  };
  const onListKey = (event) => {
    const items = [...panel.current.querySelectorAll('[role="option"]')];
    const at = items.indexOf(document.activeElement);
    const move = (index) => items[Math.max(0, Math.min(items.length - 1, index))]?.focus();
    if (event.key === 'ArrowDown') { event.preventDefault(); move(at + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(at - 1); }
    else if (event.key === 'Home') { event.preventDefault(); move(0); }
    else if (event.key === 'End') { event.preventDefault(); move(items.length - 1); }
    // Stopped here, so the window around the form does not close with the list.
    else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); close(); }
  };
  const onButtonKey = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
    else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
  };

  return (
    <div className={`pick-field${className ? ` ${className}` : ''}`}>
      <span className="field-label" id={`${id}-label`}>{label}</span>
      <div className="pick-menu" ref={holder}>
        {/* Its name is its label and then what is chosen: "Late work, Not accepted". */}
        <button ref={button} id={id} type="button" className={`pick-trigger${open ? ' is-open' : ''}`} disabled={disabled}
          aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-labelledby={`${id}-label ${id}`}
          onClick={() => setOpen((current) => !current)} onKeyDown={onButtonKey}>
          <span className="pick-value">{words}</span>
          <ChevronDown size={16} strokeWidth={2.5} aria-hidden="true"/>
        </button>
      </div>
      {open && createPortal(
        <div ref={panel} id={listId} className="menu-items menu-floating pick-list" role="listbox" aria-multiselectable={multiple || undefined}
          aria-labelledby={`${id}-label`} style={style} onKeyDown={onListKey}>
          {options.map((option) => {
            const on = isOn(option);
            return (
              <button key={String(option.value)} type="button" role="option" aria-selected={on} tabIndex={-1}
                aria-disabled={(multiple && on && value.length === 1) || undefined} className={on ? 'is-chosen' : undefined} onClick={() => pick(option)}>
                <span className={multiple ? 'pick-box' : 'pick-check'} aria-hidden="true">{on && <Check size={multiple ? 13 : 15} strokeWidth={3}/>}</span>
                <span className="pick-words">
                  <span className="pick-title">{option.title}</span>
                  {option.description && <small>{option.description}</small>}
                </span>
              </button>
            );
          })}
        </div>,
        document.body
      )}
    </div>
  );
}
