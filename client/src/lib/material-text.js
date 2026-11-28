/**
 * A classroom note's text, as stored: plain text with a little formatting,
 * the question format (lib/text-format.js) and a little more.
 *
 *   **bold**              bold
 *   _italic_              italic
 *   [words](https://…)    a link that shows its own words
 *   https://… or www.…    a link, found in the text by itself
 *   a new line            a new line; a blank line starts a new paragraph
 *   - item / 1. item      bullet points, numbered lists
 *   \*  \_  \[  \]  \\    the character itself, not formatting
 *
 * The note editor (screens/classroom/RichEditor.jsx) shows it formatted and
 * writes it back with serializeEditor; MaterialText draws it for students,
 * always as React elements, never as HTML. Question text is unchanged: it
 * knows nothing of italics or links (a link on an exam paper is a way out).
 */
/* ------------------------------------------------------------- addresses */

/**
 * A web address that is safe to link to, written out in full - or ''.
 * "www.x.org" and "x.org/page" get https:// in front; anything that is not
 * http(s) to a named host (javascript:, data:, mailto:, a bare word) is no
 * link at all. Brackets are encoded so the address can sit inside (…).
 */
export function safeHref(raw) {
  let value = String(raw || '').trim();
  if (!value || value.length > 2000 || /\s/.test(value)) return '';
  if (/^www\./i.test(value)) value = `https://${value}`;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    if (!/^[^/?#@]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(value)) return '';
    value = `https://${value}`;
  }
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || url.username || url.password) return '';
  return url.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** Whether words typed or chosen are themselves a web address (so the link can be filled in for them). */
export const looksLikeUrl = (text) => /^(?:https?:\/\/|www\.)\S+$/i.test(String(text || '').trim()) && Boolean(safeHref(text));

// A web address in running text: not glued to a word before it.
const URL_AT = /(?<![A-Za-z0-9@./])(?:https?:\/\/|www\.)[^\s<>"]+/iy;
const URL_ANYWHERE = /(?<![A-Za-z0-9@./])(?:https?:\/\/|www\.)[^\s<>"]+/gi;

/** "see https://x.org/a." - the full stop ends the sentence, not the address; a ")" only if it closes a "(" inside. */
function trimUrl(raw) {
  let url = raw;
  while (url) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"*_\]\\]/.test(last)) { url = url.slice(0, -1); continue; }
    if (last === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) { url = url.slice(0, -1); continue; }
    break;
  }
  return url;
}

/** The web addresses in a run of text: where each starts, how long it is, and where it goes. */
export function urlsIn(text) {
  const found = [];
  for (const match of String(text || '').matchAll(URL_ANYWHERE)) {
    const shown = trimUrl(match[0]);
    const href = shown.length > 4 && safeHref(shown);
    if (href) found.push({ index: match.index, length: shown.length, href });
  }
  return found;
}

/* ------------------------------------------------------------- reading */

const ESCAPE = /\\([!-/:-@[-`{-~•])/y;
const LINK = /\[((?:\\[\s\S]|[^\\\]])+)\]\((https?:\/\/[^\s()]+)\)/y;
const BOLD = /\*\*(?=\S)((?:\\[\s\S]|[^\\])*?(?:\\[\s\S]|[^\s\\]))\*\*/y;
const ITALIC = /(?<![A-Za-z0-9])_(?=[^\s_])((?:\\[\s\S]|[^\\_])*?(?:\\[\s\S]|[^\s\\_]))_(?![A-Za-z0-9])/y;

const sticky = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

/**
 * One line of text as pieces: { type: 'text', text }, or 'bold' / 'italic'
 * / 'link' (with its href) holding pieces of their own. A link's own words
 * hold no further links.
 */
export function parseInline(source, allowLinks = true) {
  const text = String(source || '');
  const nodes = [];
  let plain = '';
  const flush = () => {
    if (plain) nodes.push({ type: 'text', text: plain });
    plain = '';
  };
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    let match = null;
    if (char === '\\' && (match = sticky(ESCAPE, text, at))) {
      plain += match[1];
      at += match[0].length;
      continue;
    }
    if (char === '[' && allowLinks && (match = sticky(LINK, text, at))) {
      const href = safeHref(match[2]);
      if (href) {
        flush();
        nodes.push({ type: 'link', href, children: parseInline(match[1], false) });
        at += match[0].length;
        continue;
      }
    }
    if (char === '*' && text[at + 1] === '*' && (match = sticky(BOLD, text, at))) {
      flush();
      nodes.push({ type: 'bold', children: parseInline(match[1], allowLinks) });
      at += match[0].length;
      continue;
    }
    if (char === '_' && (match = sticky(ITALIC, text, at))) {
      flush();
      nodes.push({ type: 'italic', children: parseInline(match[1], allowLinks) });
      at += match[0].length;
      continue;
    }
    // An address is taken whole (its "_" and "*" are part of it); inside a link's words it stays words.
    if (/[hw]/i.test(char) && (match = sticky(URL_AT, text, at))) {
      const shown = trimUrl(match[0]);
      const href = shown.length > 4 && safeHref(shown);
      if (href) {
        if (allowLinks) {
          flush();
          nodes.push({ type: 'link', href, children: [{ type: 'text', text: shown }] });
        } else plain += shown;
        at += shown.length;
        continue;
      }
    }
    plain += char;
    at += 1;
  }
  flush();
  return nodes;
}

// The lines a list is made of - as the question format reads them (lib/text-format.js).
const BULLET = /^[-*•]\s+(.*)$/;
const NUMBERED = /^(\d{1,3})[.)]\s+(.*)$/;

/**
 * The whole text as blocks - paragraphs of lines, bullet and numbered
 * lists - each line as pieces, as blocksOf reads question text; each block
 * also says whether a blank line came before it, so the editor keeps it.
 */
export function parseMaterial(text) {
  const blocks = [];
  let gap = false;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) { gap = blocks.length > 0; continue; }
    const last = gap ? null : blocks[blocks.length - 1];
    const bullet = BULLET.exec(line);
    const numbered = !bullet && NUMBERED.exec(line);
    if (bullet && last?.kind === 'ul') last.items.push(parseInline(bullet[1]));
    else if (bullet) blocks.push({ kind: 'ul', gapBefore: gap, items: [parseInline(bullet[1])] });
    else if (numbered && last?.kind === 'ol') last.items.push(parseInline(numbered[2]));
    else if (numbered) blocks.push({ kind: 'ol', gapBefore: gap, start: Number(numbered[1]), items: [parseInline(numbered[2])] });
    else if (last?.kind === 'p') last.lines.push(parseInline(line));
    else blocks.push({ kind: 'p', gapBefore: gap, lines: [parseInline(line)] });
    gap = false;
  }
  return blocks;
}

/** Pieces as the words they show. */
export const plainOf = (nodes) => nodes.map((node) => (node.type === 'text' ? node.text : plainOf(node.children))).join('');

/** The text's words without formatting, line by line. */
export function plainLines(text) {
  return parseMaterial(text).flatMap((block) => (block.kind === 'p' ? block.lines : block.items)).map(plainOf);
}

/**
 * The link, when that is all the text is (an address pasted on its own, or
 * one linked line): shared as a link of its own rather than as a note.
 */
export function soleLink(text) {
  const blocks = parseMaterial(text);
  if (blocks.length !== 1 || blocks[0].kind !== 'p' || blocks[0].lines.length !== 1) return null;
  const nodes = blocks[0].lines[0].filter((node) => !(node.type === 'text' && !node.text.trim()));
  if (nodes.length !== 1 || nodes[0].type !== 'link') return null;
  return { href: nodes[0].href, text: plainOf(nodes[0].children).trim() };
}

/* ------------------------------------------------------------- writing */

/** Words as they are, with the characters that would read as formatting escaped (web addresses left alone). */
export function escapeText(text) {
  const value = String(text || '');
  const escape = (part) => part.replace(/[\\*_[\]]/g, '\\$&');
  let out = '';
  let from = 0;
  for (const url of urlsIn(value)) {
    out += escape(value.slice(from, url.index)) + value.slice(url.index, url.index + url.length);
    from = url.index + url.length;
  }
  return out + escape(value.slice(from));
}

/** A line of words that would read as a list item ("- ", "1. ") is kept as words. */
const keepAsWords = (line) => line.replace(/^([-•])(\s)/, '\\$1$2').replace(/^(\d{1,3})([.)])(\s)/, '$1\\$2$3');

/** Marks around words, with the spaces at either end kept outside them ("**word** next", never "**word **next"). */
function wrap(text, before, after = before) {
  const parts = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  return parts[2] ? `${parts[1]}${before}${parts[2]}${after}${parts[3]}` : text;
}

/** Runs of the same key, in order: [{ key, items }]. */
function runsBy(items, keyOf) {
  const groups = [];
  for (const item of items) {
    const key = keyOf(item);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, items: [item] });
  }
  return groups;
}

const italicOf = (runs) => runsBy(runs, (run) => run.italic)
  .map((group) => {
    const words = group.items.map((run) => escapeText(run.text)).join('');
    return group.key ? wrap(words, '_') : words;
  }).join('');
const boldOf = (runs) => runsBy(runs, (run) => run.bold)
  .map((group) => (group.key ? wrap(italicOf(group.items), '**') : italicOf(group.items))).join('');

/** One line of formatted words ({ text, bold, italic, href }) as stored text. */
export function lineOf(runs) {
  const groups = runsBy(runs.filter((run) => run.text), (run) => run.href || '');
  return groups.map((group, index) => {
    const words = boldOf(group.items);
    if (!group.key || !words.trim()) return words;
    // A link showing its own address is kept as the bare address: it is found again when read.
    const shown = group.items.map((run) => run.text).join('');
    const next = groups[index + 1]?.items[0].text[0] || ' ';
    const bare = !group.items.some((run) => run.bold || run.italic) && /^\S+$/.test(shown) && /[\s.,;:!?)]/.test(next)
      && urlsIn(shown)[0]?.length === shown.length && safeHref(shown) === group.key;
    return bare ? shown : wrap(words, '[', `](${group.key})`);
  }).join('');
}

// What the editor's markup can hold. Blocks end a line; the rest is skipped.
const BLOCKS = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL']);
const SKIPPED = new Set(['AUDIO', 'CANVAS', 'HEAD', 'IFRAME', 'IMG', 'LINK', 'META', 'NOSCRIPT', 'OBJECT', 'SCRIPT', 'STYLE', 'SVG', 'TEMPLATE', 'TITLE', 'VIDEO']);
const nameOf = (node) => String(node.nodeName || '').toUpperCase();

/** Bold, italic and link as an element changes them (tags, or the style a browser's editing leaves). */
function formatOf(element, format) {
  const name = nameOf(element);
  const next = { ...format };
  if (name === 'B' || name === 'STRONG') next.bold = true;
  if (name === 'I' || name === 'EM') next.italic = true;
  if (name === 'A') {
    const href = safeHref(element.getAttribute?.('href'));
    if (href) next.href = href;
  }
  const weight = element.style?.fontWeight;
  if (weight) next.bold = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
  const slant = element.style?.fontStyle;
  if (slant) next.italic = slant === 'italic' || slant === 'oblique';
  return next;
}

/** An inline node's words as formatted runs, with { br: true } wherever a line ends. */
function collect(node, format, tokens) {
  if (node.nodeType === 3) {
    String(node.nodeValue || '').replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n').forEach((part, index) => {
      if (index) tokens.push({ br: true });
      if (part) tokens.push({ text: part, ...format });
    });
    return;
  }
  const name = nameOf(node);
  if (node.nodeType !== 1 || SKIPPED.has(name)) return;
  if (name === 'BR') { tokens.push({ br: true }); return; }
  const block = BLOCKS.has(name);
  if (block) tokens.push({ br: true });
  const next = formatOf(node, format);
  for (const child of node.childNodes) collect(child, next, tokens);
  if (block) tokens.push({ br: true });
}

/**
 * The editor's markup back as stored text. Each line (a <div>, or a <br>
 * inside one) is a line; an empty one is the blank line between
 * paragraphs; <ul>/<ol> items are "- " and "1. " lines. Bold, italic and
 * links come from tags or from styles; anything else (pictures, scripts,
 * other markup) gives only its words, if any.
 */
export function serializeEditor(root) {
  const lines = [];
  let lists = 0;
  const walk = (container, list, format) => {
    let inline = [];
    const flush = () => {
      if (!inline.length) return;
      const tokens = [];
      for (const node of inline) collect(node, format, tokens);
      // A <br> at the end of a line only holds the line open.
      if (tokens.length && tokens[tokens.length - 1].br) tokens.pop();
      let runs = [];
      for (const token of tokens) {
        if (token.br) { lines.push({ list, runs }); runs = []; } else runs.push(token);
      }
      lines.push({ list, runs });
      inline = [];
    };
    for (const child of container.childNodes) {
      const name = nameOf(child);
      if (child.nodeType === 1 && SKIPPED.has(name)) continue;
      if (child.nodeType === 1 && BLOCKS.has(name)) {
        flush();
        if (name === 'UL' || name === 'OL') {
          lists += 1;
          const start = Number(child.getAttribute?.('start'));
          walk(child, { kind: name === 'UL' ? 'ul' : 'ol', id: lists, start: Number.isInteger(start) && start > 0 ? start : 1 }, formatOf(child, format));
        } else walk(child, list, formatOf(child, format));
      } else if (child.nodeType === 1 || child.nodeType === 3) inline.push(child);
    }
    flush();
  };
  walk(root, null, { bold: false, italic: false, href: '' });

  const out = [];
  let listId = null;
  let number = 0;
  for (const line of lines) {
    const text = lineOf(line.runs).trim();
    if (line.list) {
      if (!text) continue;
      if (line.list.id !== listId) { listId = line.list.id; number = line.list.start - 1; }
      number += 1;
      out.push(line.list.kind === 'ul' ? `- ${text}` : `${number}. ${text}`);
    } else {
      listId = null;
      out.push(keepAsWords(text));
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Stored text drawn into the editor: a <div> per line, an empty one
 * between paragraphs, <ul>/<ol> lists, <b>, <i> and <a> - built node by
 * node, never from HTML.
 */
export function fillEditor(root, text) {
  const doc = root.ownerDocument;
  const build = (nodes, parent) => {
    for (const node of nodes) {
      if (node.type === 'text') { parent.append(doc.createTextNode(node.text)); continue; }
      const element = doc.createElement(node.type === 'bold' ? 'b' : node.type === 'italic' ? 'i' : 'a');
      if (node.type === 'link') element.setAttribute('href', node.href);
      build(node.children, element);
      parent.append(element);
    }
  };
  const holder = (tag, nodes) => {
    const element = doc.createElement(tag);
    if (nodes.length) build(nodes, element);
    else element.append(doc.createElement('br'));
    return element;
  };
  root.replaceChildren();
  for (const block of parseMaterial(text)) {
    // The blank line before it, as an empty line.
    if (block.gapBefore) root.append(holder('div', []));
    if (block.kind === 'p') {
      for (const line of block.lines) root.append(holder('div', line));
    } else {
      const list = doc.createElement(block.kind);
      if (block.kind === 'ol' && block.start !== 1) list.setAttribute('start', String(block.start));
      for (const item of block.items) list.append(holder('li', item));
      root.append(list);
    }
  }
}

/**
 * Web addresses typed or pasted into the editor become links where they
 * stand. The caret stays where it was (after the address, outside its link).
 */
export function linkAddresses(root) {
  const doc = root.ownerDocument;
  const selection = doc.getSelection?.();
  const caret = selection?.rangeCount && selection.isCollapsed ? { node: selection.focusNode, offset: selection.focusOffset } : null;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const targets = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.closest('a') && urlsIn(node.nodeValue).length) targets.push(node);
  }
  if (!targets.length) return false;
  for (const node of targets) {
    let current = node;
    let found;
    while (current && (found = urlsIn(current.nodeValue)[0])) {
      const holdsCaret = caret?.node === current;
      const offset = holdsCaret ? caret.offset : -1;
      const address = current.splitText(found.index);
      const rest = address.splitText(found.length);
      const link = doc.createElement('a');
      link.setAttribute('href', found.href);
      address.parentNode.insertBefore(link, address);
      link.append(address);
      if (holdsCaret) {
        if (offset <= found.index) caret.node = current;
        else if (offset < found.index + found.length) { caret.node = address; caret.offset = offset - found.index; }
        else { caret.node = rest; caret.offset = offset - found.index - found.length; }
      }
      current = rest;
    }
  }
  if (caret && selection) selection.collapse(caret.node, caret.offset);
  return true;
}
