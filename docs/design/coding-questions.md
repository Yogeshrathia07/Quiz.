# Coding questions on one PC

**Status:** proposal, not built.

Students write code in the paper (LeetCode style). Their code runs against example tests while they work, and against hidden tests for their marks. This design runs it all on **the one PC that already serves the quiz**, without slowing the quiz down or losing any work when many students press Run at once.

The rule everything below follows: **the quiz comes first.** Saving answers, check-ins and Submit must stay as fast as they are today. Code runs get whatever capacity is left. When that runs out, students are told to wait; nothing fails.

## Requirements

**Functional**
- A new question type, **Code**. The teacher sets:
  - the problem;
  - the languages allowed (first: Python, C, C++, Java, JavaScript);
  - starting code per language;
  - **example tests** the student sees;
  - **hidden tests**, each with its marks;
  - time and memory limits.
- The student writes in a code editor. The code **auto-saves** like any answer, offline too, through the existing answer queue.
- **Run**: the code runs against the example tests and the student sees the output, or a compile or runtime error.
- After **Submit**, hidden tests run in the background. Marks = the sum of the tests passed. Until graded, the paper shows *being marked*, as short answers do.
- The teacher sees the code, each test's result, and can change the marks by hand, as today. **Grade again** re-runs a paper.
- Every rule that applies to answers applies to code: sections, forward only, deadlines, late answers, Cancel result.

**Non-functional** (300 students, the largest class planned)

| What | Target |
|---|---|
| Saving an answer, check-ins, Submit | No slower than without code (p95 under 300 ms on this PC) |
| Run, at the end-of-exam rush | p95 wait under 10 s; beyond capacity, a clear "busy, try again in N s", never an error page |
| Lost code or answers | None, including through a server restart, runner crash or lost connection |
| Grading after the exam | All papers marked within 30 minutes of closing |
| Student code | Never runs outside the sandbox; no network; no access to the server, the database or other students |
| Runner down | The quiz works normally; Run says it is unavailable; grading waits and resumes |

## Estimates

| Figure | Value | Basis |
|---|---|---|
| Students coding at once | 300 | largest class |
| Code questions per paper | 2 | typical |
| Run rate, normal | 1 per student every 1–2 min, so **3–5 runs/s** | observed habit on judge sites |
| Run rate, last minutes | up to 1 per student every 20–30 s, so **10–15 runs/s** offered | everyone checking before Submit |
| CPU per run | about 1 s average (Python 0.1–0.3 s; C/C++/Java 1–2 s with compiling) | |
| Capacity on this PC | **4–5 runs/s** (4 parallel slots, see below) | |
| Grading after close | 300 × 2 × 10 hidden tests = **6,000 runs**, about 25 min at 4/s | |
| Read/write ratio for code | about 1 write (Run, save) to 5 reads (polls for the result) | |
| Storage | code under 64 KB, typically 2 KB; last 3 runs kept per question per student: about **4 MB per exam** | |

**What this means:** at the end-of-exam rush, demand (10–15/s) is about three times what this PC can run (4–5/s). The design must **absorb** short bursts in a queue and **refuse politely** beyond that. Phase 3 (Run on the student's own device for Python and JavaScript) removes most of that peak.

## This PC

- Intel i5-1335U: 2 fast cores and 8 efficiency cores, 12 threads. 15.7 GB of memory. Windows 11 Home.
- The quiz already handles 1,000 simultaneous Submits on it in 0.74 s (README, `npm run check:load`).
- **Judge0 runs only on Linux** and needs `systemd.unified_cgroup_hierarchy=0` set on Ubuntu 22.04 (Judge0's own docs). So it runs in an **Ubuntu 22.04 virtual machine** (VirtualBox) with a **fixed share of the PC: 6 threads and 5 GB**. WSL2 may also work, but Judge0's cgroup requirement is untested there: try it in the first spike before relying on it.
- Fixing the VM's share is what protects the quiz. However busy the runner gets, Windows, Node and MongoDB keep the other 6 threads and about 10 GB.

## Design

```
                 page files ──► CDN (cached; the PC serves each file once)
Students ─────────────────────────────────────────────────────────────┐
   │  answers, check-ins, Submit (unchanged)                           │
   │  POST code-runs ─► 202 {jobId}     GET code-runs/:id ─► result    │
   ▼                                                                   │
┌──────────────────────────── this PC (Windows) ──────────────────────┴────┐
│  Quiz server (Node, web process)       never runs code; only queues it   │
│        │  writes jobs / reads results                                    │
│        ▼                                                                 │
│  MongoDB   tests · registrations · codeJobs (the queue)                  │
│        ▲  claims jobs (one atomic write each)                            │
│        │                                                                 │
│  Code dispatcher (Node, separate process)   at most N jobs at once       │
│        │  HTTP + secret token, host-only network                         │
│        ▼                                                                 │
│  ┌─ Ubuntu VM: 6 threads, 5 GB (fixed) ───────────────────────────────┐ │
│  │  Judge0: sandbox per run, no network, CPU/memory/process limits    │ │
│  └────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

**1. The quiz process never runs code.** It only checks the request, writes a job and answers at once (`202`). Its work per Run is one small write, like saving an answer.

**2. One durable queue, in MongoDB** (`codeJobs`). It survives restarts, needs nothing new to run, and at 15 jobs a second it is far below what MongoDB handles. A job is taken with **one atomic update** ("the oldest waiting job, now mine until T"), as the results-email queue already does. Two takers can never get the same job.

**3. A separate dispatcher process** takes jobs and sends them to Judge0. It is a separate process so its work, a crash or a stuck call never touches the event loop that saves answers. It runs at most **`CODE_SLOTS`** jobs at once (default 4) and keeps one slot for Runs while grading during an exam.

**4. Admission control:**
- **at most one Run every 10 s per student**, with a new Run cancelling their older waiting one;
- **a queue limit** (`CODE_QUEUE_MAX`, default 60, about 15 s of work). Beyond it, Run is refused with `503 RUNNER_BUSY` and `retryInMs`, and the page counts down;
- the result poll (`GET …/code-runs/:jobId`) is **added to the traffic guard's pollable list** (`isPollableRequest` in `src/services/traffic.js`), so in a burst it is dropped before anything that carries an answer, exactly as other polls are today;
- answers, Submit and the code save itself are **never** refused for code reasons.

**5. Priorities.** A Run (a student is waiting) is always taken before grading (nobody waiting). During the exam, grading uses at most `CODE_SLOTS − 1` slots, and only while no Run waits. Once the test is closed, grading gets all slots.

**6. Results reach the page** by short polling: every 1 s for the first 10 s, then every 3 s, stopping at a result or after 60 s. These polls are cheap reads of one small document, and repeatable, so they can be shed first. Later, the existing live-update stream can push the result instead.

**7. Caching.** Nothing new. The question, its limits and its hidden tests come from the test settings the server already caches (shared across processes by Redis when there are several); a test edit already invalidates that cache. The dispatcher reads the hidden tests when it takes a grading job, so a test fixed after the exam is used by **Grade again**. Result polls read one small job document by its id; they are not cached, since a job changes within seconds.

**8. The same queue serves later growth unchanged.** A co-faculty PC running the same dispatcher (asking for jobs over HTTPS with its own key) just takes jobs too. Run on the student's own device (phase 3) only removes jobs.

## Job lifecycle

```
 queued ──claim──► running ──Judge0 done──► done
   ▲                  │
   │   lease expired  │  Judge0 error / unreachable
   └──────────────────┘   (attempt + 1, back off 2 s, 4 s, 8 s)
                          after 3 attempts ──► failed (teacher sees it; Grade again)
 queued ──newer Run from the same student, same question──► cancelled
```

- **Lease:** a running job belongs to its taker until `leaseUntil` (30 s for a Run, 120 s for a grading job). If no result comes by then (crash, VM restart), it goes back to `queued`.
- **Idempotent:**
  - a Run carries the page's own `requestId`, so a retried request returns the same job instead of making a second one;
  - a result is stored only if the job is still `running` and owned by that taker (a conditional write), so a late or duplicate result changes nothing.
- **Grading** is one job per answer. It runs that answer's hidden tests as one Judge0 batch and stores every test's verdict together.
- **Grading starts** when a paper is handed in (any way: the student, the clock, Close, the teacher). An answer changed after that (Reopen paper) is graded again.

## API

All routes use the existing session checks. A student route needs the student's own open attempt (`requireTestTaker`, as answers do); a teacher route needs the test's owner.

**Student**

| Request | Body / reply | Errors |
|---|---|---|
| `POST /api/test-attempts/:attemptId/answer` (existing) | adds `code` (≤ 64 KB) and `language` for a Code question; offline queue and late-answer rules unchanged | as today, plus `400 CODE_TOO_LARGE`, `400 BAD_LANGUAGE` |
| `POST /api/test-attempts/:attemptId/code-runs` | `{ questionId, language, code, input?, requestId }` → **`202`** `{ jobId, position, etaSeconds }` | `400 CODE_TOO_LARGE`, `400 BAD_LANGUAGE`, `400 INPUT_TOO_LARGE` (8 KB); `403 NOT_A_CODE_QUESTION`, `403` the paper is not open (locked, paused, outside the venue, section closed); `409 PAPER_SUBMITTED`; `429 RUN_TOO_SOON` `{ retryInMs }`; `503 RUNNER_BUSY` `{ retryInMs }`; `503 RUNNER_DOWN` |
| `GET /api/test-attempts/:attemptId/code-runs/:jobId` | `{ status: queued, running, done, failed or cancelled; position?; result? }`. A result is `{ verdict, compileOutput?, tests: [{ name, passed, verdict, stdout ≤ 8 KB, expected (example tests only), timeMs, memoryKb }] }` | `404` not theirs or unknown; may be shed (`503 SERVER_BUSY`, retried) |

`input` is the student's own custom input box, run as one extra unmarked test. Hidden tests are **never** in any student reply: not their inputs, outputs or count.

**Teacher**

| Request | Reply |
|---|---|
| `GET /api/admin/tests/:code/code-queue` | `{ runner: { state: up, busy or down; lastSeenAt }, waiting: { run, grade }, running, papers: { graded, waiting, failed }, failed: [up to 50 newest, with reason] }`: counts only, so no paging; the full list of failed papers is the Results tab's own filter |
| `POST /api/admin/tests/:code/code-grading` | `{ registrationIds? }` (none = all handed in) → `202 { queued }`; refused while results are frozen |
| Review and Excel (existing) | each Code answer: the code, its language, each hidden test's name, verdict, time and marks |

**Internal, dispatcher to Judge0** (never reachable by students):
- `POST /submissions/batch?base64_encoded=true` and `GET /submissions/batch?tokens=…`;
- every request carries the `X-Auth-Token` secret;
- limits are sent per submission: `cpu_time_limit`, `wall_time_limit`, `memory_limit`, `max_processes_and_or_threads`, `max_file_size`;
- Judge0 itself is configured with `allow_enable_network=false` and `enable_network=false` (its defaults are **true**), `AUTHN_TOKEN` set (its default is **off**), and `max_queue_size` above `CODE_QUEUE_MAX`.

## Data model

**`tests.questions[]`, a Code question** (stored with the test, as other questions are):
```js
{ type: 'code',
  prompt, marks,
  languages: ['python', 'cpp', 'java'],
  starter: { python: '…', cpp: '…' },
  examples: [{ name, input, output }],             // sent to the student
  hidden:   [{ name, input, output, marks }],      // never leaves the server
  limits:   { cpuSeconds: 2, memoryMb: 128 },
  compare:  'trimmed' }                            // trailing spaces and blank lines ignored
```

**`registrations.attempt.answers[]`, a Code answer** (the student's own document, as today):
```js
{ questionId, language, code, answeredAt,
  grading: { status: 'waiting' | 'done' | 'failed', gradedAt,
             tests: [{ name, passed, verdict, timeMs }], marks } }
```
`marks` feeds the existing marking, analysis, release and Excel code unchanged: a Code answer is "to be marked" until its grading is `done`.

**`codeJobs`** (new collection; one document per Run or grading job):
```js
{ _id: jobId, kind: 'run' | 'grade', priority: 0 | 1,
  testCode, registrationId, questionId, requestId,
  language, code, input?,                       // grading: the answer's code at hand-in
  status, takenBy, leaseUntil, attempts,
  createdAt, startedAt, finishedAt,
  result }                                      // as the student or the grading stores it
```

| Index | Serves |
|---|---|
| `{ status: 1, priority: 1, createdAt: 1 }` | taking the next job, Runs first, oldest first |
| `{ status: 1, leaseUntil: 1 }` | finding expired leases |
| `{ registrationId: 1, questionId: 1, kind: 1, createdAt: -1 }` | the student's latest Run, cancelling older ones, the paper's grading |
| `{ testCode: 1, kind: 1, status: 1 }` | the teacher's queue panel |
| `{ requestId: 1 }`, unique, partial (Runs only) | a retried Run returns the same job |
| `{ finishedAt: 1 }`, TTL 7 days, partial (Runs only) | old Runs disappear; grading results live in the answer |

**Migration:** additive only. A new question type, new optional fields and a new collection; existing tests and papers are untouched. The JSON quiz template gains the Code question; files without it import as before.

## Failure modes

| What fails | What happens | Recovery |
|---|---|---|
| **Judge0 or the VM down** | Run replies `503 RUNNER_DOWN`; the editor says "Code runner unavailable. Your code is saved." Grading jobs wait | The dispatcher checks Judge0 every 10 s; when it answers, waiting jobs run. The teacher panel shows *runner down* |
| **Runner overloaded** | The queue reaches `CODE_QUEUE_MAX`; new Runs get `503 RUNNER_BUSY` with a countdown | Clears as jobs finish; nothing is lost |
| **Dispatcher crashes or is restarted** | Its running jobs keep their lease until it expires | They return to `queued` and run again (`attempts + 1`) |
| **A job keeps failing** | After 3 attempts it is `failed`, with the reason | The teacher sees it in the panel; **Grade again** |
| **Quiz server restarted mid-exam** | Jobs are in MongoDB, not memory, so none is lost; pages retry their polls | Nothing to do |
| **MongoDB down** | The whole quiz is down, as today; answers and code wait on the device and are sent when it is back | As today |
| **Internet drops (one student)** | They keep writing; code saves on the device; Run needs a connection and says so | Sent when back |
| **Infinite loop, fork bomb, huge memory, huge output** | Killed by Judge0's CPU, wall-time, process and memory limits; output cut at 8 KB per test | Verdict: Time limit, Memory limit or Runtime error |
| **Program tries the network or the disk** | No network in the sandbox; files limited to 1 MB inside the run's own box, deleted after | — |
| **This PC sleeps, restarts or loses power** | Everything stops, as today | Operations below: plugged in, no sleep, update hours outside exams, UPS for PC and router |

Timeouts:
- dispatcher to Judge0: 10 s per request;
- a whole Run: 30 s lease;
- page to server: as other requests (8 s, retried).

Retries back off (2 s, 4 s, 8 s, with jitter) so a struggling runner is not hammered.

## Security

- **Authentication and authorisation on every route:** students only on their own open attempt; teachers only on their own tests; the runner endpoint is not on the public server at all.
- **Hidden tests** are stripped from every student reply, as correct options are today, and are never sent to the browser.
- **Judge0 is reachable only from this PC:** VirtualBox host-only network, bound to that address, with its `AUTHN_TOKEN` set. Student programs have **no network** (`allow_enable_network=false`, `enable_network=false`).
- **Input validation:**
  - language from the question's own allowed list;
  - code ≤ 64 KB, input ≤ 8 KB;
  - limits only from the question, never from the request.
- **Secrets in environment variables:** `JUDGE0_URL`, `JUDGE0_TOKEN`. They are never sent to the browser or written to logs.
- **No student code or names in logs:** a job is logged by its id, language, timings and verdict.
- **Output is shown as plain text** in the page, never as HTML, so printed output cannot run in anyone's browser.
- **Never run student code in the teacher's browser.** The teacher sees the server's test results.
- **Pasting into the editor** is recorded like other copy and paste (an integrity sign), since a large paste is a strong copying clue.

## Observability

- **One log line per job:** `{ jobId, kind, language, queueMs, runMs, verdict, attempts }`.
- **`/api/admin/performance` gains** queue length by kind, wait p50 and p95, runs per minute, verdict counts, refusals (`RUN_TOO_SOON`, `RUNNER_BUSY`), runner state and the dispatcher's last heartbeat.
- **`/healthz`** gains `codeRunner: up | down`. A down runner leaves the quiz healthy (`200`): it is reported, not fatal.
- **The teacher's panel** shows the runner's state, jobs waiting, papers waiting to be graded and failed jobs.

## Capacity plan and load test

`npm run check:load` gains a coding phase (`CODE=1`), run on a throwaway database, **never while the live site is in use**:

1. 300 students, 2 Code questions, each pressing Run every 20–60 s for 10 minutes, with a final rush in the last minute while everyone also saves answers and submits.
2. **Pass:**
   - answer save and Submit p95 within 10% of the same run without code;
   - Run wait p95 under 10 s outside the rush;
   - every refusal a `429` or `503` with `retryInMs`, never a `5xx` failure;
   - zero lost answers or code;
   - all grading done within 30 minutes of closing.
3. Repeat with the VM stopped: the quiz numbers must be unchanged and every Run must report `RUNNER_DOWN`.

**Operations on exam days:** the PC plugged in and on a wired connection; sleep off; Windows update active hours covering the exam; other apps closed; the VM started and `/healthz` showing `codeRunner: up` before the exam opens.

## Phases

1. **Spike:**
   - Judge0 in an Ubuntu VM on this PC (check WSL2 too);
   - measure real runs per second per language;
   - confirm the network is blocked and the token is required.
2. **Grading only:** the Code question, editor, auto-save, hidden tests graded after Submit. No Run yet. This adds no load during the exam.
3. **Run with example tests:** queue limits, rate limit, polling, teacher panel.
4. **Run on the student's device for Python and JavaScript** (Pyodide, in a Web Worker with a time limit). Server Runs remain for C, C++ and Java. Removes most of the rush load.
5. **Later:** function-style (LeetCode) questions, a similar-code check after the exam, a co-faculty PC as a second dispatcher.

## Decisions

**Judge0 in a VM on this PC.** Chosen over:
- a hand-made Docker sandbox: getting isolation right is hard, and a mistake exposes the PC;
- a paid hosted judge: a cost per run, and students' code leaves the PC;
- running code only in the browser: results can be faked and hidden tests would have to be sent to students.

Cost: a Linux VM to keep running on exam days.

**MongoDB as the queue.** Chosen over Redis with a job library: MongoDB is already there and durable, atomic claims are a pattern already used here (results email), and 15 jobs/s is small. Redis would be one more thing to install and keep running on this PC (YAGNI). Revisit if one quiz ever needs hundreds of runs per second.

**A separate dispatcher process.** Chosen over running jobs inside the web process: a slow or stuck Judge0 call, or a crash, must never touch the process that saves answers. Cost: one more process to start, managed by the same start script.

**Run is asynchronous** (`202`, then poll). Chosen over keeping the request open until the result: an open request ties up a connection for seconds, and the traffic guard counts it against answers during the rush. Polls are cheap and can be shed first.

**Tests read input and print output first.** Function-style (LeetCode) questions need wrapper code for each language; they come later, on the same queue and runner.

**A fixed share of the PC for the VM.** Chosen over letting the runner use whatever is free: the quiz must keep its CPU and memory at the worst moment. The cost is some idle capacity when the runner is quiet, which grading after the exam uses.
