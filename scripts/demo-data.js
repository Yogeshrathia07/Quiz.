/**
 * Demo data, to try the site by hand: teachers, students, two classrooms,
 * assignments in every state (with files, groups, class work, late and
 * marked work) and a quiz with file-upload questions.
 *
 *   npm run demo:data          fills the demo database again from nothing
 *   npm run demo               the same (once), then runs the site on it
 *   npm run demo:data -- --add-office-lab
 *                              adds only the detailed lab (Lab 4) to the demo
 *                              database as it is, keeping everything else
 *
 * It never touches the real data. It writes to a database of its own,
 * `quiz_demo`, on the same MongoDB as MONGODB_URI - and refuses any other
 * name. Redis and email are turned off for it, so nobody is sent mail.
 * Every account's password is DEMO_PASSWORD below.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export const DEMO_DB = 'quiz_demo';
export const DEMO_PASSWORD = 'Demo#2026';

/** MONGODB_URI with the demo database's name in place of the real one. */
export function demoMongoUri() {
  const real = new URL(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/campus_quiz');
  const realName = real.pathname.replace(/^\//, '');
  if (realName === DEMO_DB) return real.toString();
  real.pathname = `/${DEMO_DB}`;
  return real.toString();
}

/** Everything the demo leans on is pointed away from the real site before any of it loads. */
function useDemoEnvironment() {
  process.env.MONGODB_URI = demoMongoUri();
  process.env.REDIS_URL = '';
  process.env.BREVO_API_KEY = '';
  if (new URL(process.env.MONGODB_URI).pathname !== `/${DEMO_DB}`) throw new Error('The demo writes only to its own database.');
}

/* ------------------------------------------------------------ sample files */

/** A one-page PDF with these lines of text on it. */
function pdfFile(lines) {
  const escape = (text) => text.replace(/[\\()]/g, (match) => `\\${match}`);
  const content = ['BT', '/F1 13 Tf', '18 TL', '56 790 Td', ...lines.map((line) => `(${escape(line)}) '`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const start = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A PNG drawn with boxes and lines (`paint` gets rect and line). */
function pngFile(width, height, background, paint) {
  const pixels = Buffer.alloc(width * height * 3);
  const put = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = (y * width + x) * 3;
    pixels[at] = r; pixels[at + 1] = g; pixels[at + 2] = b;
  };
  const rect = (x, y, w, h, colour) => { for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) put(i, j, colour); };
  const line = (x0, y0, x1, y1, colour, thick = 3) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s += 1) rect(Math.round(x0 + ((x1 - x0) * s) / steps) - 1, Math.round(y0 + ((y1 - y0) * s) / steps) - 1, thick, thick, colour);
  };
  rect(0, 0, width, height, background);
  paint({ rect, line, width, height });
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) pixels.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A network diagram: four routers joined up. */
const diagramPng = (tint = [11, 123, 189]) => pngFile(640, 400, [250, 250, 252], ({ rect, line }) => {
  const nodes = [[90, 80], [450, 80], [90, 270], [450, 270]];
  line(150, 110, 450, 110, [90, 98, 112]);
  line(120, 140, 120, 270, [90, 98, 112]);
  line(480, 140, 480, 270, [90, 98, 112]);
  line(150, 300, 450, 300, [90, 98, 112]);
  line(150, 140, 450, 270, [180, 186, 196], 2);
  for (const [x, y] of nodes) { rect(x, y, 100, 60, tint); rect(x + 12, y + 18, 76, 8, [255, 255, 255]); rect(x + 12, y + 34, 50, 8, [255, 255, 255]); }
});

/** A photo of a filled-in worksheet: ruled paper with handwriting-like strokes. */
const worksheetPng = (seed) => pngFile(600, 780, [244, 241, 232], ({ rect, line }) => {
  let state = seed;
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  for (let y = 80; y < 760; y += 34) rect(30, y, 540, 2, [190, 205, 225]);
  rect(70, 0, 2, 780, [230, 160, 160]);
  for (let y = 70; y < 740; y += 34) {
    let x = 90;
    const end = 200 + random() * 330;
    while (x < end) {
      const w = 12 + random() * 30;
      line(x, y - 4 + random() * 6, x + w, y - 10 + random() * 10, [40, 52, 110], 2);
      x += w + 8 + random() * 10;
    }
  }
});

/** An office network: a router, two switches under it, three PCs under each - cabled. */
const officeNetworkPng = () => pngFile(760, 460, [250, 250, 252], ({ rect, line }) => {
  const cable = [90, 98, 112];
  const box = (x, y, w, h, colour, bars = 2) => {
    rect(x, y, w, h, colour);
    for (let bar = 0; bar < bars; bar += 1) rect(x + 12, y + 14 + bar * 14, w - 24 - bar * 22, 7, [255, 255, 255]);
  };
  const router = [320, 36, 120, 56];
  const switches = [[150, 190], [490, 190]];
  for (const [x, y] of switches) line(380, 92, x + 60, y, cable);
  switches.forEach(([x, y]) => {
    for (let pc = 0; pc < 3; pc += 1) {
      const px = x - 90 + pc * 110;
      line(x + 60, y + 50, px + 40, 340, cable, 2);
      box(px, 340, 80, 60, [70, 85, 110]);
      rect(px + 24, 404, 32, 8, [70, 85, 110]);
    }
    box(x, y, 120, 50, [20, 150, 140]);
    rect(x + 10, y + 38, 100, 4, [240, 200, 70]);
  });
  box(...router, [11, 123, 189], 3);
});

/** A request carrying a file, as an upload route gets it. */
const fileRequest = (request, bytes, fileName) => Object.assign(Readable.from([bytes]), {
  ...request,
  headers: { 'x-file-name': encodeURIComponent(fileName), 'x-file-type': TYPES[fileName.split('.').pop()] || '', 'content-length': String(bytes.length) }
});

/**
 * Lab 4: a detailed assignment - a long brief with steps, lists, a link -
 * with a picture and a PDF attached; students hand in their own files.
 * Nobody has handed in yet. `at(days, hour)` is a date from today.
 */
async function makeOfficeLab({ asg, teacher, classCode, at }) {
  const { assignment } = await asg.createAssignment(teacher, {
    title: 'Lab 4: Build and test a small office network',
    classCode,
    instructions: [
      'Build the small office network in the **diagram** attached below, then show that every computer can reach the others.',
      '',
      '**Before you start**',
      '- Read the _lab sheet_ (the attached PDF): it has the address table to fill in and how the lab is marked.',
      '- Use Cisco Packet Tracer from the [Cisco Networking Academy](https://www.netacad.com), or draw the network neatly on paper if you cannot install it.',
      '',
      '**Steps**',
      '1. Place one router, two switches and six PCs, cabled as in the diagram.',
      '2. Give the PCs addresses from **192.168.20.0/24**: PC1 is .11, PC2 is .12, and so on up to PC6.',
      '3. Set the router\'s LAN port to **192.168.20.1** and make it every PC\'s default gateway.',
      '4. From PC1, ping the router and every other PC. Note any ping that fails, find out why, and fix it.',
      '',
      '**What to hand in**',
      '- The filled-in address table and a short report (PDF or Word), with a screenshot or photo of your ping results.',
      '- Your Packet Tracer file in a ZIP - or photos of your paper drawing.',
      '- Two or three lines on what went wrong at first and how you fixed it.',
      '',
      'Work on your own. Late work is taken for two days after the due date, and marked late.'
    ].join('\n'),
    dueAt: at(6).toISOString(), lateMode: 'until', lateUntil: at(8).toISOString(),
    accept: ['pdf', 'word', 'pictures', 'zip'], spaceMB: 50, marks: 30
  });
  await asg.uploadAttachment(fileRequest(teacher, officeNetworkPng(), 'Lab 4 - office network.png'), assignment.code);
  await asg.uploadAttachment(fileRequest(teacher, pdfFile([
    'Lab 4: Build and test a small office network - lab sheet',
    '',
    'Aim: cable a router, two switches and six PCs, address them, and test them.',
    '',
    'Address table (fill in)',
    'Device      Interface   Address           Mask              Gateway',
    'Router      G0/0        192.168.20.1      255.255.255.0     -',
    'PC1         Fa0         192.168.20.11     ...............   ...............',
    'PC2         Fa0         ...............   ...............   ...............',
    'PC3 - PC6   Fa0         ...............   ...............   ...............',
    '',
    'Tests: from PC1, ping 192.168.20.1 and each other PC. Record each result.',
    '',
    'Marks (30)',
    '  Network built and cabled as in the diagram      8',
    '  Address table complete and correct              8',
    '  Ping results shown, failures found and fixed    10',
    '  What went wrong, and how it was fixed           4'
  ]), 'Lab 4 - lab sheet.pdf'), assignment.code);
  return assignment.code;
}

/** Lab 4 added to the demo database as it is - nothing else changed; not again if it is there. */
export async function addOfficeLab({ log = console.log } = {}) {
  useDemoEnvironment();
  const { config } = await import('../src/config.js');
  const db = await import('../src/db/index.js');
  const asg = await import('../src/services/assignment-service.js');
  await db.initializeDatabase();
  try {
    const email = `priya.nair@ddn.${config.allowedDomain}`.toLowerCase();
    const classroom = await db.classrooms().findOne({ ownerEmail: email, title: 'Computer Networks · CSE-A' });
    if (!classroom) throw new Error('No demo classroom "Computer Networks · CSE-A": run npm run demo:data first.');
    const there = await db.assignments().findOne({ classCode: classroom.code, title: /^Lab 4: Build and test/ });
    if (there) { log(`Lab 4 is already there: ${there.code}.`); return there.code; }
    const at = (days, hour = 17) => { const when = new Date(); when.setDate(when.getDate() + days); when.setHours(hour, 0, 0, 0); return when; };
    const code = await makeOfficeLab({ asg, teacher: { portalUser: { email, displayName: 'Priya Nair', role: 'admin' } }, classCode: classroom.code, at });
    log(`Lab 4 added to ${classroom.title}: ${code}.`);
    return code;
  } finally {
    await db.closeDatabase?.();
  }
}

/** A zip with these entries, made in memory. */
async function zipFile(entries) {
  const { default: archiver } = await import('archiver');
  const archive = archiver('zip');
  const chunks = [];
  archive.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => { archive.on('end', resolve); archive.on('error', reject); });
  for (const [name, data] of entries) archive.append(data, { name });
  await archive.finalize();
  await done;
  return Buffer.concat(chunks);
}

/** A Word document with these paragraphs - enough of one that Word opens it. */
const docxFile = (paragraphs) => zipFile([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map((text) => `<w:p><w:r><w:t xml:space="preserve">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`]
]);

const TYPES = { pdf: 'application/pdf', png: 'image/png', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip: 'application/zip', txt: 'text/plain' };

/* -------------------------------------------------------------- the seed */

/**
 * Fills the demo database. `fresh`: drops it first; without it, a database
 * that already has accounts is left as it is. Returns what was made.
 */
export async function seedDemo({ fresh = true, log = console.log } = {}) {
  useDemoEnvironment();
  const { config } = await import('../src/config.js');
  const db = await import('../src/db/index.js');
  const classroomService = await import('../src/services/classroom-service.js');
  const asg = await import('../src/services/assignment-service.js');
  const groups = await import('../src/services/assignment-groups.js');
  const { createTest } = await import('../src/services/test-service.js');
  const { registerForTest } = await import('../src/services/registration-service.js');
  const { addAnswerFile, saveAnswer, startAttempt, submitAttemptForStudent } = await import('../src/services/attempt-service.js');
  const { decideRegistration, startTest } = await import('../src/services/admin-service.js');
  const { testDocByCode } = await import('../src/data/test-repository.js');

  // Cleared before anything is made - the demo database only, checked by name.
  const { MongoClient } = await import('mongodb');
  const client = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    const database = client.db();
    if (database.databaseName !== DEMO_DB) throw new Error(`Refusing to clear ${database.databaseName}: the demo writes only to ${DEMO_DB}.`);
    if (!fresh && await database.collection('accounts').countDocuments() > 0) {
      log(`Demo data already in ${DEMO_DB}: kept. (npm run demo:data makes it again.)`);
      return null;
    }
    await database.dropDatabase();
  } finally {
    await client.close();
  }

  await db.initializeDatabase();
  try {
    /* People */
    const scrypt = promisify(crypto.scrypt);
    const salt = crypto.randomBytes(16);
    const passwordHash = `scrypt$${salt.toString('base64')}$${(await scrypt(DEMO_PASSWORD, salt, 64)).toString('base64')}`;
    const teacherOf = (first, last) => ({ email: `${first}.${last}@ddn.${config.allowedDomain}`.toLowerCase(), name: `${first} ${last}` });
    const priya = teacherOf('Priya', 'Nair');
    const rahul = teacherOf('Rahul', 'Gupta');
    const names = ['Aarav Mehta', 'Diya Sharma', 'Kabir Rao', 'Meera Iyer', 'Aanya Kapoor', 'Rohan Verma', 'Ishita Rao', 'Arjun Nair', 'Vihaan Joshi', 'Kavya Menon', 'Dev Malhotra', 'Sana Qureshi'];
    const students = Object.fromEntries(names.map((full, index) => {
      const [first, last] = full.split(' ');
      return [first.toLowerCase(), { email: `${first}.${last}@${config.studentDomain}`.toLowerCase(), name: full, sapId: String(500100101 + index) }];
    }));
    const createdAt = new Date();
    await db.accounts().insertMany([priya, rahul, ...Object.values(students)].map((person) => ({
      _id: person.email, email: person.email, displayName: person.name, passwordHash, createdAt
    })));
    await db.studentProfiles().insertMany(Object.values(students).map((student) => ({ email: student.email, sapId: student.sapId, displayName: student.name })));
    // A blocked student: the add-students search never offers her.
    await db.blockedEmails().insertOne({ _id: students.sana.email, reason: 'Demo: a blocked account', blockedAt: new Date(), blockedBy: priya.email });
    const as = (person, role) => ({ portalUser: { email: person.email, displayName: person.name, role } });
    const teacher = as(priya, 'admin');
    const other = as(rahul, 'admin');
    const s = (key) => as(students[key], 'student');

    /* Files */
    let uploads = 0;
    const send = (request, bytes, fileName, extra = {}) => Object.assign(Readable.from([bytes]), {
      ...request,
      headers: { 'x-file-name': encodeURIComponent(fileName), 'x-file-type': TYPES[fileName.split('.').pop()] || '', 'content-length': String(bytes.length), ...extra }
    });
    const handIn = async (key, code, files) => {
      for (const [fileName, bytes] of files) await asg.uploadHandInFile(send(s(key), bytes, fileName), code, `demo-upload-${String((uploads += 1)).padStart(4, "0")}`);
    };
    const essayPdf = (who, topic) => pdfFile([`${topic}`, `Submitted by ${who}`, '', 'Network: 192.168.10.0/24, split into four equal subnets.', 'Subnet 1: 192.168.10.0/26   hosts .1 - .62    broadcast .63', 'Subnet 2: 192.168.10.64/26  hosts .65 - .126  broadcast .127', 'Subnet 3: 192.168.10.128/26 hosts .129 - .190 broadcast .191', 'Subnet 4: 192.168.10.192/26 hosts .193 - .254 broadcast .255', '', 'Mask for each: 255.255.255.192']);
    const sharedPdf = essayPdf('Aarav Mehta', 'Lab 3: Subnetting report');

    /* Classrooms */
    const { classroom: cseA } = await classroomService.createClassroom(teacher, { title: 'Computer Networks · CSE-A', description: 'Lab work, notes and quizzes for Computer Networks.' });
    await classroomService.updateClassroom(teacher, cseA.code, { autoApprove: false });
    await classroomService.addMembers(teacher, cseA.code, { text: ['aarav', 'diya', 'kabir', 'meera', 'aanya', 'rohan', 'ishita', 'arjun'].map((key) => students[key].email).join('\n') });
    // Waiting for the teacher: Kavya asked to join with the class code.
    await classroomService.joinClassroom(s('kavya'), (await db.classrooms().findOne({ code: cseA.code })).joinCode);
    const { classroom: cseB } = await classroomService.createClassroom(teacher, { title: 'Data Structures · CSE-B', description: 'Assignments and the final project.' });
    await classroomService.addMembers(teacher, cseB.code, { text: ['vihaan', 'kavya', 'dev', 'aarav'].map((key) => students[key].email).join('\n') });

    /* Assignments */
    const at = (days, hour = 17) => { const when = new Date(); when.setDate(when.getDate() + days); when.setHours(hour, 0, 0, 0); return when; };
    const make = async (request, raw) => (await asg.createAssignment(request, raw)).assignment.code;
    const backdate = async (code, set) => db.assignments().updateOne({ code }, { $set: set });

    // 0. A detailed lab: a long brief, a picture and a PDF attached, and nothing handed in yet.
    await makeOfficeLab({ asg, teacher, classCode: cseA.code, at });

    // 1. A report: every status there is on the teacher's Hand-ins list.
    const lab3 = await make(teacher, {
      title: 'Lab 3: Subnetting report', classCode: cseA.code,
      instructions: 'Subnet **192.168.10.0/24** into four equal parts.\n\n- Show the mask of each subnet\n- List the host range and the broadcast address\n- Draw the network diagram\n\nHand in one PDF, Word file or photos of your working.',
      dueAt: at(3).toISOString(), lateMode: 'until', lateUntil: at(5).toISOString(), accept: ['pdf', 'word', 'pictures'], spaceMB: 30, marks: 20
    });
    await asg.uploadAttachment(send(teacher, pdfFile(['Lab 3: Subnetting - question sheet', '', '1. Subnet 192.168.10.0/24 into four equal subnets.', '2. Give the mask, host range and broadcast of each.', '3. Draw the network with four routers.', '', 'Marks: 20']), 'Lab 3 question sheet.pdf'), lab3);
    await asg.uploadAttachment(send(teacher, diagramPng(), 'network-diagram.png'), lab3);
    await handIn('aarav', lab3, [['Lab3-Aarav.pdf', sharedPdf]]);
    await handIn('diya', lab3, [['Lab3-Diya.pdf', sharedPdf]]);
    await handIn('meera', lab3, [['draft-answers.pdf', essayPdf('Meera Iyer', 'Lab 3 - first draft')]]);
    await handIn('aanya', lab3, [['page1.png', worksheetPng(11)], ['page2.png', worksheetPng(12)]]);
    await handIn('rohan', lab3, [['Lab3-Rohan.docx', await docxFile(['Lab 3: Subnetting report', 'Rohan Verma', 'Four /26 subnets, mask 255.255.255.192.'])]]);
    for (const key of ['aarav', 'diya', 'aanya', 'rohan']) await asg.submitHandIn(s(key), lab3);
    const lab3Row = async (key) => (await db.submissions().findOne({ assignmentCode: lab3, ownerKey: students[key].email })).id;
    await asg.markHandIn(teacher, lab3, await lab3Row('aarav'), { marks: 17, feedback: 'Clear working and a neat diagram. Check the broadcast of subnet 4.', returned: true });
    await asg.markHandIn(teacher, lab3, await lab3Row('diya'), { marks: 12, feedback: 'This file is the same as another student\'s. See me.' });

    // 2. Past its due date, late work always taken: on-time, late and still to come.
    const lab2 = await make(teacher, {
      title: 'Lab 2: IP addressing worksheet', classCode: cseA.code, instructions: 'Fill in the worksheet and photograph it.',
      dueAt: at(1).toISOString(), lateMode: 'always', accept: ['pictures', 'pdf'], spaceMB: 20, marks: 10
    });
    await handIn('aarav', lab2, [['worksheet.png', worksheetPng(21)]]);
    await asg.submitHandIn(s('aarav'), lab2);
    await backdate(lab2, { dueAt: at(-2), closesAt: null });
    for (const [key, seed] of [['diya', 31], ['ishita', 41]]) {
      await handIn(key, lab2, [['worksheet.png', worksheetPng(seed)]]);
      await asg.submitHandIn(s(key), lab2);
    }

    // 3. Closed: no late work. Diya left hers uploaded, not handed in - the close hands it in for her.
    const lab1 = await make(teacher, {
      title: 'Lab 1: Cabling and topologies', classCode: cseA.code, instructions: 'Describe the cabling of the lab network.',
      dueAt: at(1).toISOString(), lateMode: 'none', accept: ['pdf', 'word'], spaceMB: 10, marks: 10
    });
    await handIn('aarav', lab1, [['Lab1-Aarav.pdf', essayPdf('Aarav Mehta', 'Lab 1: Cabling')]]);
    await asg.submitHandIn(s('aarav'), lab1);
    await handIn('diya', lab1, [['Lab1-Diya.pdf', essayPdf('Diya Sharma', 'Lab 1: Cabling')]]);
    await backdate(lab1, { dueAt: at(-4), closesAt: at(-4), sweptAt: null });
    await asg.handInWhenClosed(Date.now());

    // 4. In groups: students create them (each creator its group admin), others ask to join, the admin freezes it, the teacher approves.
    const project = await make(teacher, {
      title: 'Mini project: chat over sockets', classCode: cseA.code,
      instructions: 'Build a chat server and client over TCP sockets, in groups of two or three. Hand in the code as a ZIP and a short PDF report.',
      dueAt: at(10).toISOString(), lateMode: 'none', accept: ['pdf', 'zip'], spaceMB: 50, marks: 50,
      mode: 'group', groups: { formedBy: 'students_approve', min: 2, max: 3 }
    });
    const groupOf = async (code, key) => db.assignmentGroups().findOne({ assignmentCode: code, leaderEmail: students[key].email });
    // Packet Pushers: Diya asked, Aarav accepted, froze it, the teacher approved - they are working.
    await groups.createGroup(s('aarav'), project, { name: 'Packet Pushers', description: 'A threaded TCP chat server with a command-line client.' });
    await groups.askToJoin(s('diya'), project, { groupId: (await groupOf(project, 'aarav')).id });
    await groups.decideJoinRequest(s('aarav'), project, { email: students.diya.email, action: 'accept' });
    await groups.freezeMyGroup(s('aarav'), project);
    await groups.decideGroup(teacher, project, (await groupOf(project, 'aarav')).id, { action: 'approve' });
    await handIn('aarav', project, [['chat-server.zip', await zipFile([['server.py', 'import socket\n# chat server\n'], ['client.py', 'import socket\n# chat client\n'], ['README.md', '# Chat over sockets\n'] ])]]);
    await handIn('diya', project, [['report.pdf', pdfFile(['Mini project report', 'Packet Pushers: Aarav Mehta, Diya Sharma', '', 'A threaded TCP chat server with a command-line client.'])]]);
    await asg.setDone(s('aarav'), project, { done: true });
    // Socket Squad: members hidden from others; Aanya added Rohan herself and froze it - waiting for the teacher.
    await groups.createGroup(s('aanya'), project, { name: 'Socket Squad', description: 'A chat app with rooms and private messages.', membersVisible: false });
    await groups.addToMyGroup(s('aanya'), project, { email: students.rohan.email });
    await groups.freezeMyGroup(s('aanya'), project);
    // Ishita's team: still forming, with Arjun asking to join - Ishita accepts or declines.
    await groups.createGroup(s('ishita'), project, { name: 'Ishita\'s team', description: 'Looking for one or two more - we will use Python.' });
    await groups.askToJoin(s('arjun'), project, { groupId: (await groupOf(project, 'ishita')).id });

    // 5. Class work: handed in from the classroom only (the venue is in Dehradun).
    const venue = { latitude: 30.4167, longitude: 77.9667 };
    const inClass = await make(teacher, {
      title: 'In-class worksheet: CIDR', classCode: cseA.code, instructions: 'Fill in the CIDR worksheet during the lab and photograph it before you leave.',
      dueAt: at(2, 18).toISOString(), lateMode: 'none', accept: ['pictures', 'pdf'], spaceMB: 20, marks: 5,
      classWork: { ...venue, radiusM: 100 }
    });
    await handIn('aarav', inClass, [['cidr.png', worksheetPng(51)]]);
    await asg.submitHandIn(s('aarav'), inClass, { location: { ...venue, accuracyMeters: 18 } });
    await asg.setLocationException(teacher, inClass, { email: students.diya.email, allowed: true });
    await handIn('diya', inClass, [['cidr.png', worksheetPng(52)]]);
    await asg.submitHandIn(s('diya'), inClass, {});
    // Rohan tried from Delhi: refused, and the try is kept for the teacher to see.
    await handIn('rohan', inClass, [['cidr.png', worksheetPng(53)]]);
    await asg.submitHandIn(s('rohan'), inClass, { location: { latitude: 28.6139, longitude: 77.209, accuracyMeters: 25 } }).catch(() => {});

    // 6. Outside any classroom: students join with its link or code, and wait to be let in.
    const essay = await make(teacher, {
      title: 'Open essay: the future of networks', instructions: 'Write 800 to 1,000 words on where computer networks are going in the next ten years.',
      dueAt: at(7).toISOString(), lateMode: 'until', lateUntil: at(9).toISOString(), accept: ['pdf', 'word'], spaceMB: 10, marks: 10
    });
    await asg.addPeople(teacher, essay, { text: [students.aarav.email, students.vihaan.email].join('\n') });
    await asg.requestAccess(s('kavya'), essay);
    await asg.requestAccess(s('dev'), essay);
    await handIn('vihaan', essay, [['essay.docx', await docxFile(['The future of networks', 'Vihaan Joshi', 'Networks will become faster, more automatic and closer to the edge.'])]]);
    await asg.submitHandIn(s('vihaan'), essay);
    const reflection = await make(teacher, {
      title: 'Reading reflection: TCP/IP chapter', instructions: 'One page on what surprised you in the chapter. Anyone with the link can hand in.',
      dueAt: at(5).toISOString(), lateMode: 'always', accept: ['pdf', 'word', 'text'], spaceMB: 10, autoApprove: true
    });

    // 7. CSE-B: groups made by the teacher only, a scheduled one and an archived one.
    const finalProject = await make(teacher, {
      title: 'Final project proposal', classCode: cseB.code, instructions: 'One page: the problem, the data structures you will use, and why.',
      dueAt: at(14).toISOString(), lateMode: 'none', accept: ['pdf'], spaceMB: 10, marks: 20,
      mode: 'group', groups: { formedBy: 'teacher', min: 2, max: 3 }
    });
    await groups.createGroupAsTeacher(teacher, finalProject, { name: 'Team Heap', emails: [students.vihaan.email, students.kavya.email, students.dev.email] });
    await make(teacher, {
      title: 'Quiz preparation notes', classCode: cseB.code, instructions: 'Notes for the mid-term, opened next week.',
      opensAt: at(7, 9).toISOString(), dueAt: at(12).toISOString(), lateMode: 'none', accept: ['pdf', 'pictures'], spaceMB: 30
    });
    const old = await make(teacher, { title: 'Warm-up exercise (last term)', classCode: cseB.code, dueAt: at(1).toISOString(), lateMode: 'none', accept: ['pdf'], spaceMB: 5 });
    await asg.archiveAssignment(teacher, old, { archived: true });

    // 8. Another teacher's: Priya never sees it.
    await make(other, { title: 'Algorithms homework 4 (Rahul Gupta)', dueAt: at(6).toISOString(), lateMode: 'none', accept: ['pdf'], spaceMB: 10, marks: 10 });

    /* A quiz with file-upload questions: started, with no end time. */
    const { test } = await createTest(teacher, {
      title: 'Unit test: IP addressing', instructions: 'Answer every question. Photograph your working on paper where asked.',
      opensAt: new Date().toISOString(), endMode: 'manual', questionMix: { mcq: 1, msq: 0, short: 3 },
      fullscreenExitLimit: 3, fullscreenAbsenceLimitSeconds: 0, shuffleQuestions: false, locationRequired: false, resultReleaseMode: 'admin',
      questions: [
        { prompt: 'How many usable hosts does a /26 network have?', type: 'mcq', options: ['62', '64', '30', '126'], correctOptions: ['0'] },
        { prompt: 'In one sentence: why is the broadcast address not given to a host?', type: 'short' },
        { prompt: 'Split 192.168.10.0/24 into four equal subnets. Photograph your working, or add it as a PDF.', type: 'file', upload: { accept: ['pictures', 'pdf'], maxFiles: 2, maxMB: 5, camera: 'allowed' } },
        { prompt: 'Draw the network diagram on paper and take a photo of it with your camera.', type: 'file', upload: { maxFiles: 1, maxMB: 5, camera: 'only' } }
      ]
    });
    await startTest(teacher, test.code);
    const seat = async (key) => {
      const response = { cookies: new Map(), cookie(cookieName, value) { this.cookies.set(cookieName, value); } };
      await registerForTest(s(key), response, test.code, { sapId: students[key].sapId });
      const registration = (await testDocByCode(test.code)).registrations.find((entry) => entry.collegeEmail === students[key].email);
      await decideRegistration(teacher, test.code, registration.id, 'approve');
      return { ...s(key), signedCookies: { [`test_access_${test.code}`]: response.cookies.get(`test_access_${test.code}`) } };
    };
    // Aarav has finished it, with files for the teacher to look at; Kabir and Meera are let in, not started.
    const aarav = await seat('aarav');
    const attempt = await startAttempt(aarav, test.code);
    for (const question of attempt.questions) {
      if (question.type === 'mcq') await saveAnswer(aarav, attempt.id, { questionId: question.id, selectedOptions: [String(question.options?.[0]?.id ?? '0')] }).catch(() => {});
      else if (question.type === 'short') await saveAnswer(aarav, attempt.id, { questionId: question.id, answerText: 'A broadcast address reaches every host on the subnet, so no single host can own it.' });
      else if (question.type === 'file') {
        const photo = question.upload?.camera === 'only' ? diagramPng([22, 140, 90]) : worksheetPng(61);
        await addAnswerFile(send(aarav, photo, question.upload?.camera === 'only' ? 'camera-photo.png' : 'working.png', { 'x-made-at': String(Date.now()) }), attempt.id, question.id, `demo-answer-${String(question.id).replace(/[^A-Za-z0-9_-]/g, "").padStart(8, "0").slice(-40)}`);
      }
    }
    await submitAttemptForStudent(aarav, attempt.id);
    await seat('kabir');
    await seat('meera');

    const made = {
      teachers: [priya, rahul], students: Object.values(students),
      classrooms: await db.classrooms().find({}, { projection: { _id: 0, code: 1, title: 1, joinCode: 1 } }).toArray(),
      assignments: { lab3, lab2, lab1, project, inClass, essay, reflection, finalProject }, quiz: test.code
    };
    log(`Demo data made in ${DEMO_DB}: ${made.students.length} students, 2 classrooms, ${await db.assignments().countDocuments()} assignments, 1 quiz.`);
    return made;
  } finally {
    await db.closeDatabase();
  }
}

// Run by itself: `npm run demo:data` (or with --add-office-lab, Lab 4 alone).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes('--add-office-lab')) {
  addOfficeLab().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  seedDemo({ fresh: true }).then((made) => {
    if (made) console.log(`Sign in with any of these, password ${DEMO_PASSWORD}:\n${[...made.teachers.map((person) => `  teacher  ${person.email}`), ...made.students.map((person) => `  student  ${person.email}`)].join('\n')}`);
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
