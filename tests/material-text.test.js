import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeText, looksLikeUrl, parseInline, parseMaterial, plainLines, safeHref, serializeEditor, soleLink, urlsIn } from '../client/src/lib/material-text.js';

// Just enough of the DOM for serializeEditor: elements and text nodes.
const text = (value) => ({ nodeType: 3, nodeName: '#text', nodeValue: value, childNodes: [] });
const el = (name, attrs = {}, ...children) => ({
  nodeType: 1,
  nodeName: name.toUpperCase(),
  style: attrs.style || {},
  getAttribute: (key) => (key in attrs ? attrs[key] : null),
  childNodes: children.map((child) => (typeof child === 'string' ? text(child) : child))
});
const root = (...children) => el('div', {}, ...children);

test('bold, italic and links are read from the stored text', () => {
  assert.deepEqual(parseInline('Read **Unit 1** and _skim_ [the sheet](https://example.org/a)'), [
    { type: 'text', text: 'Read ' },
    { type: 'bold', children: [{ type: 'text', text: 'Unit 1' }] },
    { type: 'text', text: ' and ' },
    { type: 'italic', children: [{ type: 'text', text: 'skim' }] },
    { type: 'text', text: ' ' },
    { type: 'link', href: 'https://example.org/a', children: [{ type: 'text', text: 'the sheet' }] }
  ]);
  assert.deepEqual(parseInline('**_both_**'), [{ type: 'bold', children: [{ type: 'italic', children: [{ type: 'text', text: 'both' }] }] }]);
  assert.deepEqual(parseInline('[**bold link**](https://x.org)'), [{ type: 'link', href: 'https://x.org/', children: [{ type: 'bold', children: [{ type: 'text', text: 'bold link' }] }] }]);
});

test('web addresses in the text become links by themselves, without the full stop after them', () => {
  const nodes = parseInline('See https://www.w3schools.com/sql/sql_join.asp. Or www.postgresql.org/docs, (https://en.wikipedia.org/wiki/Join_(SQL)).');
  const links = nodes.filter((node) => node.type === 'link');
  assert.deepEqual(links.map((node) => node.href), ['https://www.w3schools.com/sql/sql_join.asp', 'https://www.postgresql.org/docs', 'https://en.wikipedia.org/wiki/Join_%28SQL%29']);
  assert.deepEqual(links.map((node) => node.children[0].text), ['https://www.w3schools.com/sql/sql_join.asp', 'www.postgresql.org/docs', 'https://en.wikipedia.org/wiki/Join_(SQL)']);
  assert.equal(parseInline('user_id and order_id').length, 1, 'underscores inside words are not italics');
  assert.equal(parseInline('5 * 3 * 2 = 30').length, 1, 'a lone star is not bold');
});

test('only http and https links to a named host are ever links', () => {
  assert.equal(safeHref('javascript:alert(1)'), '');
  assert.equal(safeHref('data:text/html,hi'), '');
  assert.equal(safeHref('mailto:a@b.org'), '');
  assert.equal(safeHref('http://localhost/x'), '');
  assert.equal(safeHref('https://user:pass@x.org'), '');
  assert.equal(safeHref('www.x.org'), 'https://www.x.org/');
  assert.equal(safeHref('x.org/page'), 'https://x.org/page');
  assert.equal(safeHref('notes'), '');
  assert.deepEqual(parseInline('[click](javascript:alert(1))').map((node) => node.type), ['text'], 'a bad link stays words');
  assert.equal(looksLikeUrl('https://x.org'), true);
  assert.equal(looksLikeUrl('the sheet'), false);
});

test('escaped characters are the characters themselves', () => {
  assert.deepEqual(parseInline('2 \\* 3, \\_id\\_, \\[a\\](b), C:\\Users'), [{ type: 'text', text: '2 * 3, _id_, [a](b), C:\\Users' }]);
  assert.equal(escapeText('a*b_c [d] \\ https://x.org/a_b'), 'a\\*b\\_c \\[d\\] \\\\ https://x.org/a_b', 'addresses are left whole');
});

test('the editor\'s markup becomes the stored text', () => {
  const markup = root(
    'Read ',
    el('b', {}, 'Unit 1 '),
    'and ',
    el('i', {}, 'skim'),
    ' ',
    el('a', { href: 'https://example.org/a' }, 'the sheet'),
    el('div', {}, el('br')),
    el('div', {}, 'Second paragraph', el('br'), 'second line'),
    el('ul', {}, el('li', {}, 'one'), el('li', {}, el('b', {}, 'two')), el('li', {}, el('br'))),
    el('ol', {}, el('li', {}, 'first'), el('li', {}, 'second')),
    el('div', {}, '- not a list, 1. nor this')
  );
  assert.equal(serializeEditor(markup), [
    'Read **Unit 1** and _skim_ [the sheet](https://example.org/a)',
    '',
    'Second paragraph',
    'second line',
    '- one',
    '- **two**',
    '1. first',
    '2. second',
    '\\- not a list, 1. nor this'
  ].join('\n'));
});

test('styles and odd markup a browser leaves still read right', () => {
  const markup = root(el('div', {},
    el('span', { style: { fontWeight: '700' } }, 'heavy'), ' ',
    el('b', {}, 'bold ', el('span', { style: { fontWeight: 'normal' } }, 'not'), ' again'), ' ',
    el('a', { href: 'javascript:alert(1)' }, 'bad'), ' ',
    el('img', { src: 'x', onerror: 'alert(1)' }),
    el('script', {}, 'alert(1)'),
    'a\u00a0b'));
  assert.equal(serializeEditor(markup), '**heavy** **bold** not **again** bad a b');
});

test('stored text read back from the editor is the same text', () => {
  const stored = 'Read **Unit 1** and _skim_ [the sheet](https://example.org/a)\n\nSee https://x.org/a_b now\n- one\n- **two**\n1. first\n2. second';
  // Draw the blocks as fillEditor does, with the fake DOM.
  const inline = (nodes) => nodes.map((node) => (node.type === 'text' ? node.text
    : el(node.type === 'bold' ? 'b' : node.type === 'italic' ? 'i' : 'a', node.type === 'link' ? { href: node.href } : {}, ...inline(node.children))));
  const draw = (source) => {
    const children = [];
    for (const block of parseMaterial(source)) {
      if (block.gapBefore) children.push(el('div', {}, el('br')));
      if (block.kind === 'p') for (const line of block.lines) children.push(el('div', {}, ...inline(line)));
      else children.push(el(block.kind, {}, ...block.items.map((item) => el('li', {}, ...inline(item)))));
    }
    return root(...children);
  };
  assert.equal(serializeEditor(draw(stored)), stored, 'a link showing its own address is kept as the bare address');
  const older = ['**Keys**', '- A primary key identifies each row.', '', '**Read before Wednesday**', '1. Chapter 2', '2. The lab sheet'].join('\n');
  assert.equal(serializeEditor(draw(older)), older, 'a note written before keeps its blank lines');
  assert.equal(serializeEditor(root(el('a', { href: 'https://x.org/' }, 'https://x.org'), 'abc')), '[https://x.org](https://x.org/)abc', 'unless words follow straight on');
});

test('a text that is only a link is shared as that link; plain lines name a note', () => {
  assert.deepEqual(soleLink('https://www.postgresql.org/docs/'), { href: 'https://www.postgresql.org/docs/', text: 'https://www.postgresql.org/docs/' });
  assert.deepEqual(soleLink(' [PostgreSQL docs](https://www.postgresql.org/docs/) '), { href: 'https://www.postgresql.org/docs/', text: 'PostgreSQL docs' });
  assert.equal(soleLink('Read https://x.org first'), null);
  assert.equal(soleLink('https://x.org\nhttps://y.org'), null);
  assert.deepEqual(plainLines('- **Bring** your [record](https://x.org)\n\n_Viva_ on joins'), ['Bring your record', 'Viva on joins']);
  assert.deepEqual(urlsIn('a www.x.org b https://y.org.'), [{ index: 2, length: 9, href: 'https://www.x.org/' }, { index: 14, length: 13, href: 'https://y.org/' }]);
});
