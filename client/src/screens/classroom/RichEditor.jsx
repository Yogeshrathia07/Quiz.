import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Bold, Italic, Link2, List, ListOrdered, Pencil, Unlink } from 'lucide-react';
import { fillEditor, linkAddresses, looksLikeUrl, safeHref, serializeEditor } from '../../lib/material-text.js';

const FORMATS = [
  { command: 'bold', label: 'Bold', tip: 'Bold (Ctrl+B)', icon: Bold },
  { command: 'italic', label: 'Italic', tip: 'Italic (Ctrl+I)', icon: Italic },
  { command: 'insertUnorderedList', label: 'Bullet points', tip: 'Bullet points', icon: List },
  { command: 'insertOrderedList', label: 'Numbered list', tip: 'Numbered list', icon: ListOrdered }
];
const stateOf = (command) => {
  try { return document.queryCommandState(command); } catch { return false; }
};
const activeNow = () => FORMATS.filter((format) => stateOf(format.command)).map((format) => format.command).join(' ');
const isBlank = (root) => !root.textContent.trim() && !root.querySelector('li');
// A toolbar button must not take the caret out of the text.
const keepFocus = (event) => event.preventDefault();
const shortUrl = (href) => href.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
const tidy = (words) => String(words || '').replace(/\s+/g, ' ').trim();

/**
 * The note box: what you write is what students see. Bold, italic, bullet
 * points and numbered lists from the toolbar (or Ctrl+B / Ctrl+I); a web
 * address typed or pasted becomes a link by itself; Link (Ctrl+K) links
 * the chosen words - or edits the link under the caret, its words and
 * address apart - and a bar under the text shows that link with Edit and
 * Remove. Pasted text comes in as words only. It sends back the stored text
 * (lib/material-text.js), never HTML.
 */
export const RichEditor = forwardRef(function RichEditor({
  value, onChange, label, placeholder = '', disabled = false, autoFocus = false, limit = 0, onSubmit = null, tools = null, children = null
}, ref) {
  const id = useId();
  const box = useRef(null);
  const area = useRef(null);
  // The text the box holds - as drawn into it, or as it last sent back.
  const drawn = useRef(null);
  // Words dragged from one place in the box to another.
  const moving = useRef(false);
  const [blank, setBlank] = useState(!String(value || '').trim());
  const [active, setActive] = useState('');
  const [link, setLink] = useState(null);
  const [length, setLength] = useState(String(value || '').length);
  const linkNow = useRef(link);
  linkNow.current = link;

  // Text from outside (opening the box) is drawn in; what the box itself sent is already there.
  useLayoutEffect(() => {
    const root = box.current;
    const text = value || '';
    if (!root || text === drawn.current) return;
    fillEditor(root, text);
    drawn.current = text;
    setBlank(isBlank(root));
    setLength(text.length);
  }, [value]);

  const restore = useCallback((range) => {
    box.current.focus();
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);
  const focusEnd = useCallback(() => {
    if (!box.current) return;
    const range = document.createRange();
    range.selectNodeContents(box.current);
    range.collapse(false);
    restore(range);
  }, [restore]);
  useImperativeHandle(ref, () => ({ focus: focusEnd }), [focusEnd]);
  useEffect(() => {
    if (autoFocus) focusEnd();
  }, [autoFocus, focusEnd]);

  const anchorAt = useCallback((node) => {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    const anchor = element?.closest?.('a');
    return anchor && box.current?.contains(anchor) ? anchor : null;
  }, []);

  // As the caret moves: which buttons are on, and the link it is in.
  useEffect(() => {
    const update = () => {
      const root = box.current;
      const selection = document.getSelection();
      if (!root || !selection?.rangeCount || !root.contains(selection.anchorNode)) return;
      setActive(activeNow());
      const anchor = anchorAt(selection.focusNode) || anchorAt(selection.anchorNode);
      setLink((current) => {
        if (current?.mode === 'edit') return current;
        if (!anchor) return null;
        return current?.anchor === anchor ? current : { mode: 'peek', anchor };
      });
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [anchorAt]);

  const send = () => {
    const root = box.current;
    const text = serializeEditor(root);
    drawn.current = text;
    setBlank(isBlank(root));
    setLength(text.length);
    onChange(text);
  };

  const caretIn = () => {
    const selection = document.getSelection();
    return Boolean(selection?.rangeCount && box.current.contains(selection.anchorNode));
  };
  const run = (command) => {
    if (disabled) return;
    if (caretIn()) box.current.focus();
    else focusEnd();
    document.execCommand(command, false, null);
    setActive(activeNow());
    send();
  };

  const openLink = () => {
    if (disabled) return;
    const root = box.current;
    const selection = document.getSelection();
    let range;
    if (selection?.rangeCount && root.contains(selection.anchorNode) && root.contains(selection.focusNode)) range = selection.getRangeAt(0).cloneRange();
    else {
      range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
    }
    const anchor = anchorAt(range.startContainer) || anchorAt(range.endContainer);
    const words = tidy(anchor ? anchor.textContent : range.toString());
    setLink({ mode: 'edit', anchor, range, words, url: anchor ? anchor.getAttribute('href') || '' : looksLikeUrl(words) ? words : '', error: '' });
  };
  const caretAfter = (node) => {
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    restore(range);
  };
  const applyLink = () => {
    const current = linkNow.current;
    if (!current) return;
    const href = safeHref(current.url);
    if (!href) { setLink({ ...current, error: 'Give a web address, like https://example.org' }); return; }
    const shown = tidy(current.words) || tidy(current.url);
    const root = box.current;
    if (current.anchor && root.contains(current.anchor)) {
      current.anchor.setAttribute('href', href);
      if (shown !== tidy(current.anchor.textContent)) current.anchor.textContent = shown;
      caretAfter(current.anchor);
    } else if (!current.range.collapsed && shown === tidy(current.range.toString())) {
      // The chosen words, as they are (bold stays bold), become the link.
      restore(current.range);
      document.execCommand('createLink', false, href);
      document.getSelection().collapseToEnd();
    } else {
      const anchor = document.createElement('a');
      anchor.setAttribute('href', href);
      anchor.textContent = shown;
      current.range.deleteContents();
      current.range.insertNode(anchor);
      caretAfter(anchor);
    }
    setLink(null);
    send();
  };
  const removeLink = (anchor) => {
    const parent = anchor?.parentNode;
    if (!parent) return;
    const last = anchor.lastChild;
    while (anchor.firstChild) parent.insertBefore(anchor.firstChild, anchor);
    parent.removeChild(anchor);
    if (last) caretAfter(last);
    setLink(null);
    send();
  };
  const cancelLink = () => {
    const current = linkNow.current;
    setLink(null);
    if (current?.range) restore(current.range);
  };

  const onKeyDown = (event) => {
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key === 'Enter') { event.preventDefault(); onSubmit?.(); return; }
    if (!command || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 'b') { event.preventDefault(); run('bold'); }
    else if (key === 'i') { event.preventDefault(); run('italic'); }
    else if (key === 'u') event.preventDefault();
    else if (key === 'k') { event.preventDefault(); openLink(); }
  };
  const onInput = (event) => {
    const { inputType = '', data = '' } = event.nativeEvent;
    // An address becomes a link once it is finished: a space or a new line after it.
    if ((inputType === 'insertText' && /\s/.test(data || '')) || inputType === 'insertParagraph' || inputType === 'insertLineBreak') linkAddresses(box.current);
    send();
  };
  const onPaste = (event) => {
    event.preventDefault();
    if (disabled) return;
    const pasted = (event.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    if (!pasted) return;
    const selection = document.getSelection();
    const href = looksLikeUrl(pasted) ? safeHref(pasted.trim()) : '';
    // An address pasted over chosen words links them; anything else comes in as words.
    if (href && selection && !selection.isCollapsed) document.execCommand('createLink', false, href);
    else {
      document.execCommand('insertText', false, pasted);
      linkAddresses(box.current);
    }
    send();
  };
  const onDrop = (event) => {
    if ([...(event.dataTransfer?.types || [])].includes('Files')) return;
    if (moving.current) {
      moving.current = false;
      window.setTimeout(send);
      return;
    }
    // Words dragged in from elsewhere come in as words only.
    event.preventDefault();
    const words = event.dataTransfer?.getData('text/plain');
    if (!words || disabled) return;
    let range = document.caretRangeFromPoint?.(event.clientX, event.clientY) || null;
    if (!range && document.caretPositionFromPoint) {
      const point = document.caretPositionFromPoint(event.clientX, event.clientY);
      if (point) {
        range = document.createRange();
        range.setStart(point.offsetNode, point.offset);
      }
    }
    if (range && box.current.contains(range.startContainer)) restore(range);
    else focusEnd();
    document.execCommand('insertText', false, words);
    linkAddresses(box.current);
    send();
  };
  const onBlur = (event) => {
    if (event.relatedTarget && area.current?.contains(event.relatedTarget)) return;
    setLink((current) => (current?.mode === 'peek' ? null : current));
  };

  const formKeys = (event) => {
    if (event.key === 'Escape') {
      // Close this form only, not the whole window.
      event.preventDefault();
      event.stopPropagation();
      cancelLink();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      applyLink();
    }
  };
  const peekHref = link?.mode === 'peek' ? link.anchor.getAttribute('href') || '' : '';
  const nearLimit = limit > 0 && length > limit * 0.9;

  return (
    <>
      <div className="cls-editor-area" ref={area}>
        {blank && placeholder && <span className="cls-editor-placeholder" aria-hidden="true">{placeholder}</span>}
        <div ref={box} id={id} className="cls-editor" role="textbox" aria-multiline="true" aria-label={label} aria-placeholder={placeholder || undefined}
          aria-disabled={disabled || undefined} contentEditable={!disabled} suppressContentEditableWarning spellCheck
          onInput={onInput} onKeyDown={onKeyDown} onPaste={onPaste} onDrop={onDrop} onBlur={onBlur}
          onDragStart={() => { moving.current = true; }} onDragEnd={() => { moving.current = false; }}/>

        {link?.mode === 'peek' && (
          <div className="cls-linkbar" role="group" aria-label="Link">
            <Link2 size={15} aria-hidden="true"/>
            <a className="cls-linkbar-url" href={peekHref} target="_blank" rel="noopener noreferrer" data-tip="Open in a new tab">{shortUrl(peekHref)}</a>
            <button type="button" className="cls-linkbar-button" onMouseDown={keepFocus} onClick={openLink}><Pencil size={14} aria-hidden="true"/>Edit</button>
            {!looksLikeUrl(link.anchor.textContent) && (
              <button type="button" className="cls-linkbar-button" onMouseDown={keepFocus} onClick={() => removeLink(link.anchor)}>
                <Unlink size={14} aria-hidden="true"/>Remove link
              </button>
            )}
          </div>
        )}
        {link?.mode === 'edit' && (
          <div className="cls-linkform" role="group" aria-label={link.anchor ? 'Edit link' : 'Add a link'} onKeyDown={formKeys}>
            <label className="cls-linkform-field">
              <span>Text</span>
              <input className="text-input" name="link-text" autoComplete="off" placeholder="Words to show…" value={link.words} maxLength="300"
                autoFocus={!link.words} onChange={(event) => setLink({ ...link, words: event.target.value })}/>
            </label>
            <label className="cls-linkform-field">
              <span>Link</span>
              <input className="text-input" name="link-url" inputMode="url" autoComplete="off" placeholder="https://…" spellCheck={false} value={link.url} maxLength="2000"
                autoFocus={Boolean(link.words)} aria-invalid={link.error ? true : undefined} aria-describedby={link.error ? `${id}-link-error` : undefined}
                onChange={(event) => setLink({ ...link, url: event.target.value, error: '' })}/>
            </label>
            <div className="cls-linkform-actions">
              {link.anchor && <button type="button" className="button button-quiet button-small" onClick={() => removeLink(link.anchor)}><Unlink size={14} aria-hidden="true"/>Remove link</button>}
              <button type="button" className="button button-quiet button-small" onClick={cancelLink}>Cancel</button>
              <button type="button" className="button button-secondary button-small" onClick={applyLink}>{link.anchor ? 'Save link' : 'Add link'}</button>
            </div>
            {link.error && <p id={`${id}-link-error`} className="cls-linkform-error" role="alert">{link.error}</p>}
          </div>
        )}
      </div>

      {children}

      <div className="cls-compose-tools" role="toolbar" aria-label="Attach and format">
        {tools}
        {tools && <span className="cls-compose-sep" aria-hidden="true"/>}
        {FORMATS.map((format) => {
          const on = active.split(' ').includes(format.command);
          return (
            <button key={format.command} type="button" className={on ? 'is-on' : ''} aria-label={format.label} aria-pressed={on} data-tip={format.tip}
              disabled={disabled} onMouseDown={keepFocus} onClick={() => run(format.command)}>
              <format.icon size={17} aria-hidden="true"/>
            </button>
          );
        })}
        <button type="button" className={link ? 'is-on' : ''} aria-label="Link" aria-pressed={Boolean(link)} data-tip="Link the chosen words (Ctrl+K)"
          disabled={disabled} onMouseDown={keepFocus} onClick={openLink}>
          <Link2 size={17} aria-hidden="true"/>
        </button>
        {nearLimit && (
          <span className={`cls-editor-count${length > limit ? ' is-over' : ''}`}>{length.toLocaleString()} / {limit.toLocaleString()}</span>
        )}
      </div>
    </>
  );
});
