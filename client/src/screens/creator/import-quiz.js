import { DEFAULT_TYPE_MARKS, DEFAULT_TYPE_SECONDS, MAX_OPTIONS, MIN_OPTIONS, QUESTION_TYPES, clampMix, mixTotal, newQuestion, poolCounts } from '../../lib/quiz.js';
import { localDateTime, numberInRange } from '../../lib/format.js';
import { MAX_SECTIONS, newSection, sectionLetterName, sectionsMix } from '../../lib/sections.js';

const text = (value) => String(value ?? '').trim();


/** Marks from the file: more than 0 and at most 100, to two places - else none. */
function marksIn(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 100 ? Math.round(number * 100) / 100 : null;
}

function importedOptions(question) {
  const source = Array.isArray(question.options) ? question.options : [];
  return source.map((option) => text(typeof option === 'object' && option ? option.text ?? option.label ?? '' : option));
}

function importedQuestion(question, index) {
  const prompt = text(question.prompt ?? question.question ?? question.text);
  const said = String(question.type || 'mcq').toLowerCase();
  // A file-upload question is kept as a short answer with its rules (it counts as one in the mix).
  const upload = said === 'file' ? { accept: ['pictures', 'pdf'], maxFiles: 1, maxMB: 5, camera: 'allowed', ...(question.upload || {}) } : null;
  const type = said === 'file' ? 'short' : said;
  if (prompt.length < 3 || !QUESTION_TYPES.includes(type)) throw new Error(`Question ${index + 1} is incomplete.`);
  // Strict timing: the question's own time in seconds (0 = no limit), if the file gives one.
  const timeSeconds = numberInRange(question.timeSeconds ?? question.time_seconds, 0, 3600, null);
  // What it is worth, if the file says (else its type's marks).
  const marks = marksIn(question.marks ?? question.points);
  if (type === 'short') return { ...newQuestion(), prompt, type, options: [], correctOptions: [], timeSeconds, marks, upload };

  const options = importedOptions(question);
  if (options.length < MIN_OPTIONS || options.some((option) => !option)) throw new Error(`Question ${index + 1} needs at least ${MIN_OPTIONS} options.`);
  if (options.length > MAX_OPTIONS) throw new Error(`Question ${index + 1} has ${options.length} options; ${MAX_OPTIONS} at most.`);

  const rawCorrect = question.correctOptions ?? question.correctOption ?? question.correctAnswer ?? question.answer ?? question.correct;
  const values = Array.isArray(rawCorrect) ? rawCorrect : rawCorrect === undefined ? [] : [rawCorrect];
  // Correct answers may be given as option indexes or as the exact option text.
  const correctOptions = [...new Set(values.map((value) => {
    const candidate = text(value);
    if (/^\d+$/.test(candidate) && Number(candidate) < options.length) return String(Number(candidate));
    const found = options.findIndex((option) => option.toLowerCase() === candidate.toLowerCase());
    return found >= 0 ? String(found) : null;
  }))];
  if (!correctOptions.length || correctOptions.includes(null)) throw new Error(`Question ${index + 1} needs valid correctOptions.`);

  return {
    prompt,
    type: type === 'msq' || correctOptions.length > 1 ? 'msq' : 'mcq',
    options,
    correctOptions,
    timeSeconds,
    marks
  };
}

const validTime = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
};

/** "forward" (forward only) or "free" (go back allowed), as a file may say it; '' for anything else. */
const flowOf = (value) => {
  const said = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  return said === 'forward' || said === 'forward only' ? 'forward' : said === 'free' || said === 'go back allowed' ? 'free' : '';
};

/**
 * Sections from the file (lib/sections.js), each with its own questions:
 *   { "name": "Part A", "questions": [...], "questionMix": { "mcq": 2 },
 *     "answerAny": 2, "minutes": 20, "flow": "forward" }  - or "startsAt" and
 *     "endsAt" for clock times; "flow" ("forward" or "free") only to differ
 *     from the quiz's "sectionFlow".
 * Returns the sections in the form's shape and the questions, each with its section.
 */
function importedSections(rawSections) {
  if (rawSections.length > MAX_SECTIONS) throw new Error(`A quiz can have at most ${MAX_SECTIONS} sections.`);
  const questions = [];
  const sections = rawSections.map((rawSection, position) => {
    const id = position + 1;
    const name = text(rawSection?.name ?? rawSection?.title) || sectionLetterName(position);
    if (!Array.isArray(rawSection?.questions) || !rawSection.questions.length) throw new Error(`${name} has no questions. Give it a "questions" list.`);
    const own = rawSection.questions.map((question) => ({ ...importedQuestion(question, questions.length), sectionId: id }));
    // Pushed one by one, so a later question's number in an error counts every section before it.
    for (const question of own) questions.push(question);
    const pool = poolCounts(own);
    const rawMix = rawSection.questionMix ?? rawSection.question_mix;
    const mix = rawMix && typeof rawMix === 'object' ? clampMix(rawMix, pool) : pool;
    if (!mixTotal(mix)) throw new Error(`${name}: its questionMix gives each student no questions.`);
    const answerAny = numberInRange(rawSection.answerAny ?? rawSection.answer_any ?? rawSection.answerLimit, 1, mixTotal(mix), null);
    const minutes = numberInRange(rawSection.minutes ?? rawSection.durationMinutes ?? rawSection.duration_minutes, 1, 24 * 60, null);
    const startsAt = validTime(rawSection.startsAt ?? rawSection.starts_at ?? rawSection.opensAt);
    const endsAt = validTime(rawSection.endsAt ?? rawSection.ends_at);
    const clock = Boolean(startsAt && endsAt && endsAt > startsAt);
    return {
      ...newSection(id, position),
      name,
      mix,
      answerLimit: answerAny && answerAny < mixTotal(mix) ? answerAny : '',
      // Inside it, when sat one at a time: its own rule, or '' for the quiz's.
      flow: flowOf(rawSection.flow),
      // Clock times when both are given, else minutes; used only when the sections are sat one at a time.
      timeMode: clock ? 'clock' : minutes ? 'minutes' : 'none',
      minutes: minutes || 20,
      startsAt: clock ? localDateTime(startsAt) : '',
      endsAt: clock ? localDateTime(endsAt) : ''
    };
  });
  return { sections, questions };
}

/** Turns an uploaded quiz JSON file into the creator form's own state. */
export function normalizeImport(raw, defaults) {
  const source = Array.isArray(raw) ? { questions: raw } : raw;
  const rawSections = Array.isArray(source?.sections) && source.sections.length ? source.sections : null;
  if (rawSections && Array.isArray(source.questions) && source.questions.length) {
    throw new Error('With sections, put every question inside its section’s "questions" list, not in a "questions" list of its own.');
  }
  if (!source || (!rawSections && !Array.isArray(source.questions))) throw new Error('JSON must contain a questions array, or a sections array with the questions in each section.');
  const typeSeconds = QUESTION_TYPES.reduce((times, type) => ({
    ...times,
    [type]: numberInRange((source.typeSeconds ?? source.type_seconds ?? {})[type], 0, 3600, DEFAULT_TYPE_SECONDS[type])
  }), {});
  const typeMarks = QUESTION_TYPES.reduce((marks, type) => ({
    ...marks,
    [type]: marksIn((source.typeMarks ?? source.type_marks ?? {})[type]) ?? DEFAULT_TYPE_MARKS[type]
  }), {});
  const sectioned = rawSections ? importedSections(rawSections) : null;
  // A question given its type's own time or marks is following that default:
  // kept so, and changing the default later still reaches it.
  const questions = (sectioned ? sectioned.questions : source.questions.map(importedQuestion)).map((question) => ({
    ...question,
    timeSeconds: question.timeSeconds !== null && question.timeSeconds === typeSeconds[question.type] ? null : question.timeSeconds,
    marks: question.marks !== null && question.marks === typeMarks[question.type] ? null : question.marks
  }));
  if (!questions.length) throw new Error('Add at least one question.');

  const rawStart = source.startsAt ?? source.startAt ?? source.opensAt ?? source.opens_at;
  const parsedStart = rawStart ? new Date(rawStart) : null;
  const rawEnd = source.endsAt ?? source.endAt ?? source.ends_at ?? source.closesAt ?? source.closes_at;
  const parsedEnd = rawEnd ? new Date(rawEnd) : null;
  const hasEnd = Boolean(parsedEnd && !Number.isNaN(parsedEnd.getTime()));
  const hasStart = Boolean(parsedStart && !Number.isNaN(parsedStart.getTime()));
  const untimed = source.untimed === true || source.noTimeLimit === true || source.no_time_limit === true;
  const duration = numberInRange(source.durationMinutes ?? source.duration_minutes, 1, 24 * 60, null);
  // "durationFrom": "student" - each student gets the duration from their own Begin.
  const ownTime = (source.durationFrom ?? source.duration_from) === 'student';
  const releaseMode = source.resultReleaseMode ?? source.result_release_mode;

  return {
    questions,
    details: {
      ...defaults,
      title: text(source.title ?? source.name),
      instructions: text(source.instructions ?? source.description),
      // A start time in the file schedules the test; an end time, a duration
      // or "no time limit" says how it ends. Anything left out stays manual.
      startMode: hasStart ? 'scheduled' : defaults.startMode,
      opensAt: hasStart ? localDateTime(parsedStart) : defaults.opensAt,
      endMode: untimed ? 'manual' : hasEnd ? 'at' : duration ? (ownTime ? 'each' : 'duration') : defaults.endMode,
      endsAt: hasEnd ? localDateTime(parsedEnd) : defaults.endsAt,
      durationMinutes: duration || defaults.durationMinutes,
      fullscreenExitLimit: numberInRange(source.fullscreenExitLimit ?? source.fullscreen_exit_limit, 0, 20, 3),
      violationAction: ['record', 'warn', 'lock', 'warn_lock'].includes(source.violationAction ?? source.violation_action) ? (source.violationAction ?? source.violation_action) : 'lock',
      fullscreenAbsenceLimitSeconds: numberInRange(source.fullscreenAbsenceLimitSeconds ?? source.fullscreen_absence_limit_seconds, 0, 3600, 10),
      warningsBeforeLock: numberInRange(source.warningsBeforeLock ?? source.warnings_before_lock, 0, 20, 0),
      shuffleQuestions: source.shuffleQuestions ?? source.shuffle_questions ?? true,
      questionLayout: ['one', 'all'].includes(source.questionLayout ?? source.question_layout) ? (source.questionLayout ?? source.question_layout) : 'one',
      allowGuests: source.allowGuests ?? source.allow_guests ?? false,
      requirePrivateWindow: source.requirePrivateWindow ?? source.require_private_window ?? false,
      devices: ['any', 'phone', 'laptop'].includes(source.devices) ? source.devices : 'any',
      locationRequired: source.locationRequired ?? source.location_required ?? false,
      locationRadiusMeters: numberInRange(source.locationRadiusMeters ?? source.location_radius_meters, 10, 100000, 250),
      locationLatitude: source.locationLatitude ?? source.location_latitude ?? '',
      locationLongitude: source.locationLongitude ?? source.location_longitude ?? '',
      resultReleaseMode: ['instant', 'after_quiz', 'admin'].includes(releaseMode) ? releaseMode : 'instant',
      // Sections take the place of per-question timers.
      strictTiming: !sectioned && (source.strictTiming === true || source.strict_timing === true),
      strictNext: (source.strictNext ?? source.strict_next) !== false,
      strictPrevious: source.strictPrevious === true || source.strict_previous === true,
      questionDraw: ['spread', 'random'].includes(source.questionDraw ?? source.question_draw) ? (source.questionDraw ?? source.question_draw) : defaults.questionDraw,
      typeSeconds,
      typeMarks,
      sections: sectioned ? sectioned.sections : [],
      // "sectionsInOrder": true - one section at a time, asked before moving on, each with its own time.
      sectionsInOrder: Boolean(sectioned) && (source.sectionsInOrder === true || source.sections_in_order === true),
      // "sectionFlow": "forward" - inside each section, one question at a time, final once left.
      sectionFlow: flowOf(source.sectionFlow ?? source.section_flow) === 'forward' ? 'forward' : 'free'
    },
    questionMix: sectioned ? sectionsMix(sectioned.sections) : source.questionMix ?? source.question_mix ?? null,
    // Tells the form to stop auto-tracking the estimate: the file said when.
    hasEndTime: hasEnd || Boolean(duration)
  };
}
