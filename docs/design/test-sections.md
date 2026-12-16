# Quiz sections

A quiz can split its questions into sections (Part A, Part B…). Each section has its own rules. They can be sat one at a time, in order, with their own times.

Code:
- `src/domain/sections.js`: rules, draw, section clock, record.
- `client/src/lib/sections.js`: the builder's add, remove and move.
- `client/src/screens/creator/QuestionTable.jsx` and `QuestionSections.jsx`: sections live in the question list. **Add section** sits beside **Add question**; each section is a heading over its questions, with its own Add question, and its settings open under it.
- `client/src/screens/creator/SectionFlowFields.jsx`: **Between sections** and **Inside each section** in Question settings.
- `client/src/screens/creator/import-quiz.js`: JSON import.
- `client/src/screens/student/SectionBar.jsx`: the student's section bar and waiting screen.

**JSON format** (`public/quiz-template.json`): `"sections": [{ "name", "questions": [...], "questionMix"?, "answerAny"?, "minutes"? | "startsAt" + "endsAt"?, "flow"? }]` in place of `"questions"`, `"sectionsInOrder": true` for one at a time, and `"sectionFlow": "forward"` for forward only inside each section (a section's `"flow"`, `"forward"` or `"free"`, differs from it). A file without `sections` imports as before.

## Requirements

**Functional**
- Sections are optional. A quiz without them works exactly as before.
- Every question belongs to one section. Each section sets:
  - its name;
  - how many of its questions each student gets, by type (the paper's mix is the sections' mixes added up);
  - optionally, **answer any N** of those;
  - when sat one at a time, its **time**: none, **minutes** (from when the student enters it) or **clock times** (opens and ends at set times for everyone).
- **One section at a time** (`sectionsInOrder`), the teacher's choice:
  - only the open section's questions are sent;
  - **Next section →** asks first ("You cannot come back"), then closes the section for good;
  - a section whose time runs out closes by itself, and the next one opens;
  - time not used is lost, never carried on;
  - with clock times, a student who finishes early waits for the next section to open, with a countdown.
- Off, students move freely between all sections, as on a paper without sections. Section times don't apply.
- **Inside each section**, one at a time only (`sectionFlow`, and a section's own `flow`):
  - **Go back allowed** (`free`): students move back and forth between the open section's questions;
  - **Forward only** (`forward`): one question at a time, only the open one sent; **Next question →** (asked first when it isn't answered) leaves it, and it is final; the section's last question has **Next section →** (or Submit). A forward-only section always shows one question at a time, even on a one-page paper;
  - a section says **Same as the quiz** (`flow: null`), or its own rule.
- Recorded for the teacher: each section entered and left, and how (moved on, time ran out, missed, handed in from it), and in a forward-only section each question left ("Moved on from Q3", with "not answered" if so). It shows in the student's Log and in the Excel **Sections** sheet, with each section's marks.
- Per-question timers (strict timing) don't combine with sections. A quiz with sections is never strict.

**Non-functional**
- The server's clock decides. Every move is a conditional write, so a double tap, a retry or two tabs never skip a section.
- Answers already on their way when a section ends still count (3 s grace). Answers held offline follow the late-answer rules, bounded by their section's close.
- A whole class opening a clock section at once must not arrive in the same instant.

## Estimates

Classes of 60–300 students and up to about 5,000 at once, as for any quiz. A section adds no request while a student works.
- **Next section:** one request per student per section.
- **Next question (forward only):** one request per student per question left, like Next on a one-way paper.
- **A section ending by its clock:** one request from each device, or the next poll if offline.
- **Waiting for a clock start:** the existing poll, plus one look spread over 0.3–2 s when it opens.
- **Storage:** the section state is a few fields and one small log entry per section on the paper (at most 20 sections).

## API

| | |
|---|---|
| `POST /api/test-attempts/:id/next-section` `{ sectionId, auto? }` | Closes the open section `sectionId` and opens the next one, or hands the paper in after the last. A repeat for a section already closed returns the paper as it stands. |
| `POST /api/test-attempts/:id/section-question-next` `{ sectionId, at }` | Forward only: leaves question `at` of the open section `sectionId` for the next one. A repeat, or one meant for another question, returns the paper as it stands. |
| `POST /api/tests`, `PUT /api/admin/tests/:code/paper` | Take `sections[]` (`id, name, mix, answerLimit, flow, timeMode, minutes, startsAt, endsAt`), `sectionsInOrder`, `sectionFlow`, and each question's `sectionId`. |

Errors:
- `409 SECTION_OPEN`: `auto`, but the server still has time on the section.
- `409 NOT_IN_ORDER`: the quiz doesn't sit its sections in order.
- `409 NOT_FORWARD`, `409 LAST_QUESTION`: Next question in a section that isn't forward only, or on its last question.
- On an answer:
  - `409 SECTION_CLOSED`: the question isn't in the open section, or its time is over.
  - `409 ANSWER_LIMIT`: "answer any N" is already reached;
  - `409 QUESTION_LEFT`, `409 QUESTION_AHEAD`: forward only, a question already left (final) or not reached yet.

The student's paper view gains:
- `sections[]`: name, count, answer limit and status of each section;
- `section`: the open one (one at a time only), with `endsAt`, `endsSection`, `waiting`, `opensAt`, `last` and `next`; forward only, also `forward`, `at`, `count`, `lastQuestion`, `answeredBefore` and `track` (each question's number and, for those left, whether it was answered);
- `sectionId` on each question.

## Data model

- **Test:**
  - `sections: [{ id, name, mix, answerLimit, flow, timeMode, minutes, startsAt, endsAt }]` (`[]` for none; `flow` null follows the quiz);
  - `sectionsInOrder`;
  - `sectionFlow`: `free` or `forward`;
  - `questions[].sectionId`.
- **Attempt** (one at a time only): `sections: { index, enteredAt, extraAt, log: [{ sectionId, enteredAt, closedAt, how }], at, moves: [{ sectionId, questionId, at }] }`.
  - `at` is the open question's place in a forward-only section (0 when a section opens); `moves` keeps the newest 200 "Next question" moves.
  - `enteredAt` is null while the section waits for its clock start.
  - `extraAt` is `extraMs` when the section opened, so a pause, extension or outage during it moves its end too.
- **No migration:** older tests have no `sections` and behave as before. A paper's question draw (`paperBasis`) hashes the same as before for a test without sections.
- **Fixed once the test starts:** the sections, how students move through them, and which section a question is in, like the question mix. A copy of a quiz turns clock sections into minutes.

## Design

- **Drawing a paper** (`question-bank.js selectedAttemptQuestions`): each section draws its own mix, with the random or spread draw, shuffled within itself. The paper is the sections in order.
- **Moving between sections** (`resolveSections`, run on every look at the paper by `syncSections`):
  - a section whose end (plus grace) has passed closes as `time`;
  - the next one opens when the server first gets to it, or waits for its clock start;
  - a clock window that was over before the student reached it is `missed`;
  - the last section closing hands the paper in, as `time`.
- **Forward only inside a section:** an answer is taken only for the question at `at`, and its write also matches `sections.at`, so an answer racing a move can't land on a question already left. A question left takes no late answer.
- **The test's own end** still applies on top of section times.

## Failure modes

- **Offline at a section's end:** the server closes it on the next contact, at its real end time. Answers made before then are taken as late answers when that is allowed.
- **Device clock wrong:** countdowns use the server clock (`useCountdown`). `auto` moves are refused while the server still has time.
- **Two moves at once:** the write matches `sections.index` and `sections.enteredAt` (and, for Next question, `sections.at`), so only one lands. The other returns the paper as it stands.
- **Offline in a forward-only section:** the next question isn't on the device, and an answer must reach the server before it becomes final, so Next question waits for the connection (the page says so). The section's own end still closes it on time.
- **"Answer any N" race:** answers are checked again inside the paper's write queue (`serializePaperWrite`), so two answers sent at once can't both get past the limit.

## Security

- Every route goes through the existing test-taker auth and paper ownership checks.
- Questions in other sections are never sent. Every answer is checked against the open section and the answer limit on the server.

## Trade-offs

- **Chosen:** spare time is lost; early finishers wait for clock starts; no per-question timers inside sections. These were the user's choices, and they keep the timing engine simple.
- **Rejected:** carrying spare time forward; running sections on top of strict timing. That second one would need the sealed-question machinery to know about section ends.
- **Forward only without timers:** a forward-only section is the one-way paper's rule without its per-question clock, so it needs no sealed questions sent ahead; the cost is that Next question needs the server (one request, as for Next section).
- **Not done yet:**
  - a live control to move a section's clock times for everyone while the test runs (Extend time moves only the test's end).
