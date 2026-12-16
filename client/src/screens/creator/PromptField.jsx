import { useLayoutEffect, useRef, useState } from 'react';
import { Bold, Eye, List, ListOrdered } from 'lucide-react';
import { RichText } from '../../components/RichText.jsx';
import { HoverText } from '../../components/useHoverHint.jsx';
import { continueList, toggleBold, toggleList } from '../../lib/text-format.js';

/**
 * The question's text, with buttons for bold, bullet points and numbered
 * lists (Enter starts a new line, and the next item inside a list). The box
 * grows with what is written (up to half the screen), so the words are all
 * in one place; how students see them shows only when Preview (the eye) is on.
 */
export function PromptField({ value, onChange, label = 'Question', name = 'prompt', minLength = 0 }) {
  const box = useRef(null);
  // Spaces alone, or a word too short, are not a question: the form says so where it would say "required".
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || !minLength) return;
    const written = String(value ?? '').trim().length;
    field.setCustomValidity(value && written < minLength
      ? (written ? `Write at least ${minLength} characters.` : 'Write the question: spaces alone are not one.')
      : '');
  }, [value, minLength]);
  // The selection to put back once the edited text has rendered.
  const restore = useRef(null);
  const [previewing, setPreviewing] = useState(false);
  // As tall as its words: measured whenever it is on screen (a folded editor is measured once it opens).
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || field.offsetParent === null) return;
    field.style.height = 'auto';
    field.style.height = `${Math.min(Math.max(field.scrollHeight + 2, 88), Math.round(window.innerHeight * 0.5))}px`;
  });
  useLayoutEffect(() => {
    if (!restore.current || !box.current) return;
    box.current.setSelectionRange(restore.current[0], restore.current[1]);
    restore.current = null;
  });

  const apply = (edit) => {
    const field = box.current;
    const result = edit(field.value, field.selectionStart, field.selectionEnd);
    restore.current = [result.start, result.end];
    onChange(result.text);
    field.focus();
  };
  const onKeyDown = (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      apply(toggleBold);
    } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      const field = event.currentTarget;
      if (field.selectionStart !== field.selectionEnd) return;
      const next = continueList(field.value, field.selectionStart);
      if (!next) return;
      event.preventDefault();
      restore.current = [next.caret, next.caret];
      onChange(next.text);
    }
  };
  // A toolbar button must not take the selection away from the text.
  const keepSelection = (event) => event.preventDefault();

  return (
    <div className="prompt-field">
      <div className="prompt-field-head">
        <span className="field-label">
          <HoverText info={<>
            Written as plain text: **bold**, a new line, &quot;- &quot; for bullet points, &quot;1. &quot; for numbered lists - or use
            the buttons. Enter in a list starts its next item.
          </>}>{label}</HoverText>
        </span>
        <div className="prompt-tools" role="toolbar" aria-label="Formatting">
          <button type="button" title="Bold (Ctrl+B)" aria-label="Bold" onMouseDown={keepSelection} onClick={() => apply(toggleBold)}><Bold size={16} aria-hidden="true"/></button>
          <button type="button" title="Bullet points" aria-label="Bullet points" onMouseDown={keepSelection} onClick={() => apply((text, start, end) => toggleList(text, start, end, 'bullet'))}><List size={16} aria-hidden="true"/></button>
          <button type="button" title="Numbered list" aria-label="Numbered list" onMouseDown={keepSelection} onClick={() => apply((text, start, end) => toggleList(text, start, end, 'numbered'))}><ListOrdered size={16} aria-hidden="true"/></button>
          <button type="button" className="prompt-preview-toggle" title={previewing ? 'Hide how students see it' : 'Preview: how students see it'} aria-label="Preview"
            aria-pressed={previewing} onClick={() => setPreviewing((on) => !on)}><Eye size={16} aria-hidden="true"/></button>
        </div>
      </div>
      <textarea ref={box} className="text-area" name={name} value={value} required aria-label={label} onChange={(event) => onChange(event.target.value)} onKeyDown={onKeyDown}/>
      {previewing && String(value ?? '').trim() && (
        <div className="prompt-preview">
          <span>How students see it</span>
          <RichText className="prompt-preview-text" text={value}/>
        </div>
      )}
    </div>
  );
}
