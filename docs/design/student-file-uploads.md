# Student file uploads: assignments and file-upload questions

Students hand in files in two places:

- **Assignments**: on their own, or given to a classroom. They can be class work (handed in from the classroom only) and can be done in groups.
- **File-upload questions**: a question type in tests.

Both use the same upload code: the file-type checks, the streamed upload and the storage.

## Requirements

**Functional**
- A teacher sets an assignment: its brief and files, when it opens and is due, and late work (*Not accepted*, *Until a time*, *Always*). They choose the file kinds taken, the space each hand-in has (any number of files, as long as they fit; up to 100 MB), and the marks.
- Students upload with progress. They can remove a file, hand in, and take their work back until it closes or is marked.
- Whatever was uploaded but not handed in is handed in when the assignment closes.
- The teacher sees everyone's status. They can open or download a file, or download everything as one ZIP. They mark, give feedback and return.
- **Class work:** the location at Hand in must be within the venue's radius; a vague reading is taken and marked uncertain. Optionally, the student must be marked present in the class's attendance.
- **Groups:**
  - Groups belong to one assignment only, and sit behind a **Group** button at the top of the assignment's page: **Create a group** or **Join a group**.
  - The student who creates a group is its admin: name, short description, and whether those looking for a group see its members.
  - Others ask to join (one request at a time) and the admin accepts or declines. The admin can also add a classmate directly, remove members, stop taking requests (and start again), and delete the group.
  - The admin **freezes** the group once it is complete: nobody joins, leaves, is added or removed. Only the teacher can unfreeze it. Groups still forming freeze by themselves when groups close.
  - Who makes them: students with the teacher's approval (a frozen group waits for it), students with no approval (a frozen group is final), or only the teacher. Only a final group uploads work.
  - Members upload their parts and press Done.
  - The group admin hands in, even if someone isn't done.
  - Marks go to the group, and the teacher can change one member's.
- **File-upload test question:** taken with the in-page camera or a file. It's kept on the device, sent and resent, and marked by hand.

**Non-functional**
- Up to 1,000 students handing in near one deadline, without slowing a quiz running at the same time.
- A retry is never a second copy. Two requests at once never both win.
- A slow link never makes a student late.
- Nothing uploaded can run as code on the site or pass as a type it isn't.
- No personal data in URLs or logs.

## Estimates (assumed)

| | |
|---|---|
| Students | about 5,000; classes of 60–300 |
| Per hand-in | 1–2 files, about 3 MB once photos are shrunk |
| Deadline rush | 1,000 students in 10 minutes, 40% of them in the last 2 |
| Peak | about 5 files/s, 40–100 uploads at once; about 120 Mbit/s coming in |
| Reads : writes | about 1 : 1 |
| Storage | about 120 GB per semester at full use |

The limits are memory (if files were held whole), the network at the deadline, and storage growth. The processor is not one.

## API

The routes are in `src/routes/assignment-routes.js` and `api-router.js`.

How a file is sent:
- **Body:** the file's bytes, as `application/octet-stream`.
- **Headers:** `X-File-Name` (URI-encoded) and `X-File-Type`.
- **Upload id:** chosen by the browser and put in the path, so `PUT` is idempotent: a new file answers `201`, the same file sent again answers `200`.

Errors:
- `400`: empty file, or no upload id
- `403`: not let in, not open, outside the venue
- `404`
- `409`: handed in, full, Done, group not ready
- `413`: too big
- `415`: kind not taken, or the bytes don't match the name
- `429`: too many uploads from one account
- `503` with `Retry-After`: all upload slots busy (the browser retries by itself)

Teacher routes, under `/api/admin/assignments`:

| Method and path | What it does |
|---|---|
| `GET /` | list |
| `POST /` | create |
| `GET`, `PATCH`, `DELETE /:code` | read, change, delete one |
| `POST /:code/archive`, `/:code/duplicate` | archive, duplicate |
| `GET /:code/qr.svg` | the QR |
| `POST /:code/attachments`, `DELETE /:code/attachments/:id` | the teacher's own files |
| `GET`, `POST /:code/people`, `POST /:code/people/decision` | who may hand in (no classroom) |
| `POST /:code/location-exceptions` | let one student hand in from anywhere |
| `GET /:code/hand-ins?status=&q=&page=&limit=` | the hand-ins list, paginated, max 200 per page |
| `GET /:code/hand-ins.zip` | every file as one ZIP |
| `GET`, `PATCH /:code/hand-ins/:id`, `GET /:code/hand-ins/:id/files/:fileId` | one hand-in, marking, one file |
| `GET`, `POST /:code/groups`, `POST /:code/groups/random`, `POST /:code/groups/approve-all` | groups |
| `PATCH`, `DELETE /:code/groups/:id`, `POST /:code/groups/:id/decision` | one group |

Giving an assignment to a classroom, or taking it out: `POST`/`DELETE /api/admin/classrooms/:code/assignments`.

Student routes:

| Method and path | What it does |
|---|---|
| `GET /api/assignment-preview/:code` | the assignment's name, before signing in |
| `GET /api/assignments`, `GET /api/assignments/:code` | list, one |
| `POST /api/assignments/:code/join` | ask to be let in |
| `PUT /api/assignments/:code/files/:uploadId` | upload one file |
| `DELETE`, `GET /api/assignments/:code/files/:fileId` | remove, download |
| `POST /api/assignments/:code/done`, `/submit`, `/unsubmit` | Done, Hand in, Take back |
| `GET /api/assignments/:code/groups` | the groups to choose from (members only where shown) |
| `POST`, `DELETE /api/assignments/:code/group-request` | ask to join a group, take the request back |
| `POST`, `PATCH`, `DELETE /api/assignments/:code/group`, `POST .../group/leave` | create, change (admin), delete (admin), leave |
| `POST .../group/freeze`, `GET .../group/candidates`, `POST .../group/members`, `POST .../group/requests/decision` | the admin: freeze, find and add a classmate, accept or decline |

Test files:

| Method and path | What it does |
|---|---|
| `PUT /api/test-attempts/:attemptId/questions/:questionId/files/:uploadId` | add a file (`X-Made-At` says when it was picked) |
| `DELETE /api/test-attempts/:attemptId/questions/:questionId/files/:fileId` | remove a file |
| `GET /api/test-attempts/:attemptId/files/:fileId` | the student's own file |
| `GET /api/admin/tests/:code/registrations/:id/files/:fileId` | the teacher's view of a file |

`GET /healthz`: whether the process is up and its database answers, plus upload counts.

## Data model

Indexes are created at startup in `src/db/index.js`. Every write is one atomic update of one document; there are no transactions on a standalone `mongod`.

| Collection | Holds | Indexes |
|---|---|---|
| `assignments` | settings, `closesAt` (worked out), `sweptAt` (handed in at the close), teacher's files, location exceptions | `code` unique; `ownerEmail+createdAt`; `classCode+dueAt` (partial); `sweptAt+closesAt` |
| `assignmentPeople` | who may hand in when there's no classroom | `assignmentCode+email` unique; `assignmentCode+status`; `email+status` |
| `submissions` | one per student, or per group (`ownerKey` is the email, or `g:` + group id): files with sha256, Done list, status, late, location and every try, marks, member marks | `assignmentCode+ownerKey` unique; `id` unique; `assignmentCode+status`; `studentEmail` (partial) |
| `assignmentGroups` | one per group: its `size`, description, admin (`leaderEmail`), `entryOpen`, `membersVisible`, `frozenAt` | `id` unique; `assignmentCode+status` |
| `groupMembers` | one per member | `assignmentCode+email` **unique**: one group per student, enforced by the database; `groupId` |
| `groupRequests` | a request to join a group: `pending` or `declined` | `assignmentCode+email` **unique**: one request at a time; `groupId+status` |
| GridFS `submissionFiles`, `answerFiles`, `assignmentFiles` | the bytes | `metadata.attached+uploadDate` (cleanup); `metadata.assignmentCode` / `metadata.testCode` |

A file-upload question is stored as a hand-marked short answer (`manualGrading`) with `upload` rules. Its answer carries `files[]`, and the paper keeps `fileIntents[]`: each upload the server saw begin, used for files still on their way when time ran out.

No migration is needed: these are new collections and new optional fields.

## Design

```text
browser (XHR PUT, progress, retry with backoff; same upload id)
  → upload route: per-account limit, a slot (24 per process) or 503 + Retry-After
  → access check (signed in, let in, open, group ready, not Done, room for it)
  → stream: count bytes (cut off at the limit), sha256, keep the first 8 KB and last 1 MB
  → GridFS, chunk by chunk (never the whole file in memory)
  → type check on the real bytes (zip directory read from the kept tail)
  → attach: one conditional update (still a draft, still fits in the space - $expr over the files' bytes - not this upload already)
       otherwise remove the stored bytes; marked attached once in
```

- **Synchronous throughout.** The checks take milliseconds, so no queue is needed.
- **Scheduler jobs**, on the leader process:
  - The automatic hand-in, 5 minutes after the close, so uploads already on their way are included.
  - Removing files stored but never attached, an hour on.
- **No Redis needed:** uploads take no cross-student locks.

## Failure modes

| Failure | What happens |
|---|---|
| Connection drops mid-upload | The partial file is removed. The browser resends with the same id. Test files are kept on the device (IndexedDB) and survive a reload. |
| Server busy | `503` with `Retry-After`; the browser waits with a random spread, then resends. |
| Database down | The upload stops with `503` and its bytes are removed. Nothing is attached. `/healthz` answers `503`. |
| Server restart at the deadline | PM2's 15 s stop timeout lets uploads finish; the rest are resent. |
| Two tabs, one file slot left | The conditional update lets one in; the other gets `409` and its bytes are removed. |
| Crash between storing and attaching | The cleanup pass removes the file after an hour, or marks it attached if it's in use after all. |
| Two groups adding the same student at once | The unique index refuses the second; its place in the group is given back. |
| Time runs out during a test upload | Taken and marked late if the server saw the upload begin in time (`fileIntents`), or the paper was offline across that moment. Refused otherwise. |

## Security

- **Sign-in on every route.** A student only ever sees their own (or their group's) work, with identity taken from the session. Teachers are limited to their own assignments.
- **File checks:**
  - Types come from a fixed list and are checked against the real bytes.
  - Word, PowerPoint and Excel files must contain their own folders inside the zip.
  - Zip-bomb limits apply to the zip's directory.
  - HTML, SVG and programs are never accepted.
- **Safe serving:** files are served `inline` only when they're PDFs, pictures or text; `nosniff`, a locked-down CSP, `no-store`.
- **Names** are cleaned and never used as file paths; files are stored by id.
- **Limits:** per-account and per-address rate limits; the existing same-origin check covers writes.
- **No personal data** in URLs (teacher routes use hand-in ids) or in logs.
- **Camera:** allowed for this site only (`Permissions-Policy: camera=(self)`) so the in-page camera works.

## Monitoring

- One JSON log line per upload: kind, bytes, time taken, outcome.
- `/healthz` reports uploads in flight, received, refused for their kind, and turned away while busy.

## Trade-offs

Storage: see [ADR 0001](../adr/0001-uploaded-files-in-gridfs.md).

| Chosen | Rejected | Why |
|---|---|---|
| One raw streamed `PUT` per file | multipart (multer) | No temp files; progress and retry for each file; matches the existing material upload |
| Resend the whole file | resumable uploads in pieces (tus) | A hand-in's space is at most 100 MB, a teacher's file 25 MB |
| A space per hand-in, any number of files | a number of files of a size each | Students think in "does it fit", not in counts; 100 files at most guards against floods of tiny ones |
| Check synchronously | a job queue | The checks take milliseconds |
| Teacher picks from a fixed list | free-text endings | Every type needs a check on its bytes |
| File question = short answer + `upload` rules | a fourth type in the question mix | Marks, the mix, analysis and export all work unchanged |
| A separate `assignments` collection | a new kind of classroom material | The materials "hidden" switch and the 400-item cap shouldn't apply to graded work |
