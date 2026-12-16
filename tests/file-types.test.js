import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { acceptAttribute, cleanKinds, fileTypeOf, kindOfName, kindsSentence, refusalOf } from '../src/domain/file-types.js';
import { checkZip, zipEntriesFromTail } from '../src/lib/zip-guard.js';

/** A zip, stored (no compression), with these entries - as a real one is laid out. */
function zipOf(entries) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name);
    const body = Buffer.from(data);
    const crc = zlib.crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(body.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    directory.push(entry, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const dir = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const bytesOf = (buffer) => ({ head: buffer.subarray(0, 8192), tail: buffer.subarray(Math.max(0, buffer.length - 1024 * 1024)), size: buffer.length });
const docx = zipOf([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: '<w:document/>' }]);
const plainZip = zipOf([{ name: 'src/main.py', data: 'print(1)' }]);
const pdf = Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46]);
const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(12)]);

test('a file is the type its bytes say, among the kinds allowed', () => {
  assert.deepEqual(fileTypeOf({ declared: 'application/pdf', name: 'Lab 2.pdf', ...bytesOf(pdf) }), { type: 'application/pdf' });
  assert.deepEqual(fileTypeOf({ declared: '', name: 'photo.JPEG', ...bytesOf(jpeg) }), { type: 'image/jpeg' }, 'no type from the browser: the ending decides');
  assert.deepEqual(fileTypeOf({ declared: 'image/heic', name: 'IMG_0042.HEIC', ...bytesOf(heic) }), { type: 'image/heic' }, 'an iPhone photo');
  assert.deepEqual(fileTypeOf({ declared: 'text/csv', name: 'marks.csv', ...bytesOf(Buffer.from('a,b\n1,2\n')) }), { type: 'text/plain' }, 'code and CSV are text');
  assert.deepEqual(fileTypeOf({ declared: 'application/x-zip-compressed', name: 'project.zip', ...bytesOf(plainZip) }), { type: 'application/zip' }, "Windows' own word for a ZIP");
});

test('Word, PowerPoint and Excel are told from a ZIP renamed to look like one', () => {
  const word = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  assert.deepEqual(fileTypeOf({ declared: word, name: 'essay.docx', ...bytesOf(docx) }), { type: word });
  assert.deepEqual(fileTypeOf({ declared: word, name: 'essay.docx', ...bytesOf(plainZip) }), { problem: 'mismatch' }, 'a renamed ZIP is not a Word file');
  assert.deepEqual(fileTypeOf({ declared: '', name: 'slides.pptx', ...bytesOf(docx) }), { problem: 'mismatch' }, 'a Word file is not a PowerPoint file');
});

test('a file of a kind not taken, or pretending to be one, is refused', () => {
  assert.deepEqual(fileTypeOf({ declared: 'application/pdf', name: 'a.pdf', ...bytesOf(pdf), kinds: ['pictures'] }), { problem: 'not_accepted' });
  assert.deepEqual(fileTypeOf({ declared: 'text/html', name: 'page.html', ...bytesOf(Buffer.from('<script>')) }), { problem: 'unknown' }, 'a web page is on no list');
  assert.deepEqual(fileTypeOf({ declared: 'image/svg+xml', name: 'x.svg', ...bytesOf(Buffer.from('<svg/>')) }), { problem: 'unknown' }, 'nor is an SVG');
  assert.deepEqual(fileTypeOf({ declared: 'application/pdf', name: 'virus.pdf', ...bytesOf(Buffer.from('MZ\x90\x00')) }), { problem: 'mismatch' }, 'a program named .pdf');
  assert.deepEqual(fileTypeOf({ declared: 'text/plain', name: 'notes.txt', ...bytesOf(Buffer.from([0x41, 0, 0x42])) }), { problem: 'mismatch' }, 'text has no NUL bytes');
  assert.match(refusalOf('not_accepted', ['pdf', 'pictures']), /PDF or pictures/, 'a refusal offers a choice of one');
});

test('the browser is told the endings and the words for a set of kinds', () => {
  assert.deepEqual(cleanKinds(['zip', 'pdf', 'nonsense', 'pdf']), ['pdf', 'zip'], 'known kinds, each once, in the list order');
  const accept = acceptAttribute(['pdf', 'pictures']).split(',');
  assert.ok(accept.includes('.pdf') && accept.includes('.heic') && accept.includes('.jpeg'));
  assert.ok(!accept.includes('.docx'));
  assert.equal(kindsSentence(['pdf', 'word', 'pictures']), 'PDF, Word and pictures');
  assert.equal(kindOfName('Report.DOCX'), 'word');
  assert.equal(kindOfName('noending'), null);
});

test('a zip is read from its last bytes only, and a zip bomb still refused', () => {
  const big = zipOf([{ name: '[Content_Types].xml', data: 'x' }, { name: 'word/document.xml', data: 'y'.repeat(2048) }]);
  const tail = big.subarray(big.length - 200);
  assert.deepEqual(zipEntriesFromTail(tail, big.length).names, ['[Content_Types].xml', 'word/document.xml']);
  assert.throws(() => zipEntriesFromTail(big.subarray(big.length - 40), big.length), /directory too large|corrupt/, 'a directory past the bytes kept cannot be read');
  // One entry claiming 2 GB unpacked: the old spreadsheet guard and the new one both refuse it.
  const bomb = Buffer.from(zipOf([{ name: 'a', data: 'z' }]));
  const dirAt = bomb.readUInt32LE(bomb.length - 6);
  bomb.writeUInt32LE(0x7FFFFFFF, dirAt + 24);
  assert.throws(() => checkZip(bomb), /too large unpacked/);
  assert.throws(() => zipEntriesFromTail(bomb, bomb.length, { maxUnpackedBytes: 1024 }), /too large unpacked/);
  assert.deepEqual(checkZip(docx), { entries: 2, unpacked: 21 }, 'the spreadsheet guard answers as before');
});
