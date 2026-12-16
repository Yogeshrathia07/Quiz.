import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Layers, Plus } from 'lucide-react';
import { marksLabel, questionMarksFor } from '../../lib/quiz.js';
import { promptPreview } from '../../lib/text-format.js';
import { MAX_SECTIONS } from '../../lib/sections.js';
import { QuestionEditor } from './QuestionEditor.jsx';
import { SectionGroupHead, SectionSettings } from './QuestionSections.jsx';

const TYPE_TITLES = { mcq: 'Single choice', msq: 'Multiple choice', short: 'Short answer' };
/** On a narrow phone, as the test's overview names them: the row's details then fit one line. */
const TYPE_SHORT = { mcq: 'MCQ', msq: 'MSQ', short: 'Short answer' };

/**
 * The question bank as a list, one row a question: its number, its words, and
 * its type, options and marks. A row opens its editor under it (one at a
 * time). Folded editors stay in the page, so the form still checks every
 * question when the test is saved - CreatorScreen opens the one that needs it.
 *
 * Sections (lib/sections.js) live here too: Add section beside Add question
 * splits the paper, and then each section is a heading over its questions,
 * with its own Add question; the heading opens the section's settings. With
 * sections, One section at a time is set in Question settings (CreatorScreen).
 *
 *   onSections({ sections?, sectionsInOrder?, add?, remove?, heading?, moveTo? }) - CreatorScreen does the work.
 *
 * No question is added over one not finished yet (no words, an empty option,
 * no right answer): that one opens instead, and says what it needs
 * (`onUnfinished`). Done folds a question away only once it is finished.
 *
 * A section's arrows and Move section change the list under the pointer, so
 * the list holds still around the section moved (its heading stays where it
 * was on screen), the questions slide to their new places, and the question
 * that changed section is marked for a moment.
 */
const SLIDE_MS = 240;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
/** What scrolls the list: the form on a computer, the page on a phone (as when a question opens). */
const scrollerOf = (node) => {
  const form = node?.closest('.creator-form');
  return form && window.matchMedia('(min-width:701px)').matches ? form : null;
};

export function QuestionTable({
  questions, active = true, openIndex, onOpen, onChange, onRemove, onAdd, typeMarks,
  sections = [], inOrder = false, sectionFlow = 'free', sectionsLocked = false, testStart = null, onSections = () => {}, onUnfinished = () => {}, onOpenSettings = () => {}, timeProblems = new Map()
}) {
  const list = useRef(null);
  // Which section's settings are open, by id (a new section opens its own).
  const [openSection, setOpenSection] = useState(null);
  // The question just scrolled to: one only moved elsewhere in the list (a section moved) is not scrolled to again.
  const scrolledTo = useRef(null);
  useLayoutEffect(() => {
    if (!active || openIndex === null) { scrolledTo.current = null; return; }
    const openKey = questions[openIndex]?.key ?? `at-${openIndex}`;
    if (openKey === scrolledTo.current) return;
    scrolledTo.current = openKey;
    const row = list.current?.querySelector(`[data-question-index="${openIndex}"]`);
    if (!row) return;
    // Measure after the previous editor has folded. Scrolling before that
    // layout change leaves the selected question displaced by its height.
    const form = row.closest('.creator-form');
    if (form && window.matchMedia('(min-width:701px)').matches) {
      form.scrollTo({ top: Math.max(0, form.scrollTop + row.getBoundingClientRect().top - form.getBoundingClientRect().top - 12), behavior: 'auto' });
    } else {
      const nav = document.querySelector('.creator-bar');
      const headerBottom = document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0;
      // Use where the sticky strip will settle, not its current position
      // before scrolling. Its initial page inset otherwise adds an extra gap.
      const under = nav ? Math.max(headerBottom, parseFloat(getComputedStyle(nav).top) || 0) + nav.offsetHeight : headerBottom;
      window.scrollTo({ top: Math.max(0, window.scrollY + row.getBoundingClientRect().top - under - 12), behavior: 'auto' });
    }
  }, [active, openIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  // A section move: where things were on screen just before it, to hold the list still and slide the questions.
  const pendingMove = useRef(null);
  const [movedKey, setMovedKey] = useState(null);
  const captureMove = (sectionId, moved = null) => {
    const anchor = list.current?.querySelector(`[data-section-id="${sectionId}"]`);
    const tops = new Map([...(list.current?.querySelectorAll('[data-row-key]') || [])].map((node) => [node.dataset.rowKey, node.getBoundingClientRect().top]));
    const move = { sectionId, anchorTop: anchor ? anchor.getBoundingClientRect().top : null, tops, moved };
    pendingMove.current = move;
    // A move refused (it would empty a section) changes nothing: forget it before the next paint.
    requestAnimationFrame(() => { if (pendingMove.current === move) pendingMove.current = null; });
  };
  useLayoutEffect(() => {
    const move = pendingMove.current;
    if (!move) return;
    pendingMove.current = null;
    const anchor = list.current?.querySelector(`[data-section-id="${move.sectionId}"]`);
    if (anchor && move.anchorTop !== null) {
      const shift = anchor.getBoundingClientRect().top - move.anchorTop;
      const scroller = scrollerOf(anchor);
      if (shift && scroller) scroller.scrollTop += shift;
      else if (shift) window.scrollBy(0, shift);
    }
    if (!reducedMotion()) {
      for (const node of list.current?.querySelectorAll('[data-row-key]') || []) {
        const before = move.tops.get(node.dataset.rowKey);
        const delta = before === undefined ? 0 : before - node.getBoundingClientRect().top;
        if (Math.abs(delta) >= 1) node.animate?.([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
    if (move.moved) setMovedKey(move.moved);
  }, [questions, sections]);
  useEffect(() => {
    if (!movedKey) return undefined;
    const timer = window.setTimeout(() => setMovedKey(null), 1400);
    return () => window.clearTimeout(timer);
  }, [movedKey]);

  // The first question not finished - in the list's order - and the field to point at; or, with `only`, that question's.
  const unfinished = (only = null) => {
    const rows = [...(list.current?.querySelectorAll('[data-question-index]') || [])]
      .filter((node) => only === null || Number(node.dataset.questionIndex) === only);
    for (const node of rows) {
      const field = [...node.querySelectorAll('input, textarea, select')].find((entry) => entry.willValidate && !entry.validity.valid);
      if (field) return field;
    }
    return null;
  };
  // Adding over an unfinished question opens that one instead.
  const whenFinished = (then) => {
    const field = unfinished();
    if (field) onUnfinished(field);
    else then();
  };
  const done = (index) => {
    const field = unfinished(index);
    if (field) { field.focus?.(); field.reportValidity?.(); return; }
    onOpen(null);
  };

  const sectionNames = new Map(sections.map((section, position) => [section.id, section.name || `Section ${position + 1}`]));
  const row = (question, index) => {
    const open = openIndex === index;
    const words = promptPreview(question.prompt);
    return (
      <li key={question.key ?? index} className={`question-row${open ? ' is-open' : ''}${question.key && question.key === movedKey ? ' is-moved' : ''}`}
        data-question-index={index} data-row-key={question.key}>
        <button type="button" className="question-row-head" aria-expanded={open} aria-controls={`question-editor-${index}`}
          onClick={() => onOpen(open ? null : index)}>
          <span className="question-row-number">{index + 1}</span>
          {/* Open, its words are in the editor below: not written out a second time here. */}
          <span className={`question-row-words${words || open ? '' : ' is-empty'}`}>{open ? '' : words || 'Not written yet - tap to write it'}</span>
          <span className="question-row-meta">
            <span className="question-chip">
              <span className="question-chip-long">{question.upload ? 'File upload' : TYPE_TITLES[question.type]}</span>
              <span className="question-chip-short">{question.upload ? 'File' : TYPE_SHORT[question.type]}</span>
            </span>
            {question.type !== 'short' && <span className="question-chip">{question.options.length} options</span>}
            <span className="question-chip">{marksLabel(questionMarksFor(question, typeMarks))}</span>
          </span>
          <ChevronDown size={18} className="question-row-caret" aria-hidden="true"/>
        </button>
        <div id={`question-editor-${index}`} className="question-row-editor" hidden={!open}>
          <QuestionEditor question={question} index={index} canRemove={questions.length > 1} onChange={onChange} onRemove={onRemove}
            typeMarks={typeMarks} onPapers={question.onPapers || 0} sections={sections} onDone={() => done(index)}
            sectionLocked={sectionsLocked && question.id !== undefined && question.id !== null}/>
        </div>
      </li>
    );
  };
  const indexed = questions.map((question, index) => ({ question, index }));
  // A new section comes with its first question, opened for writing (CreatorScreen); its heading opens its settings.
  const addSection = () => whenFinished(() => onSections({ add: true }));
  const addSectionButton = !sectionsLocked && (
    <button type="button" className="button button-secondary question-add" disabled={sections.length >= MAX_SECTIONS} onClick={addSection}>
      <Layers size={16} aria-hidden="true"/>{sections.length >= MAX_SECTIONS ? `${MAX_SECTIONS} sections at most` : 'Add section'}
    </button>
  );

  if (!sections.length) {
    return (
      <div className="question-table" ref={list}>
        <ol className="question-rows">{indexed.map(({ question, index }) => row(question, index))}</ol>
        <div className="question-table-actions">
          <button type="button" className="button button-secondary question-add" onClick={() => whenFinished(() => onAdd())}>
            <Plus size={16} aria-hidden="true"/>Add question
          </button>
          {addSectionButton}
        </div>
      </div>
    );
  }

  const homeless = indexed.filter(({ question }) => !sectionNames.has(question.sectionId));
  return (
    <div className="question-table" ref={list}>
      {sections.map((section, position) => {
        const own = indexed.filter(({ question }) => question.sectionId === section.id);
        const name = sectionNames.get(section.id);
        const settingsOpen = openSection === section.id;
        return (
          <section key={section.id} className={`question-section${settingsOpen ? ' is-open' : ''}`} aria-label={name} data-section-id={section.id}>
            <SectionGroupHead section={section} position={position} sections={sections} questions={questions} inOrder={inOrder} quizFlow={sectionFlow} problem={timeProblems.get(section.id) || null}
              open={settingsOpen} locked={sectionsLocked} onToggle={() => setOpenSection(settingsOpen ? null : section.id)}
              onHeading={(step) => {
                // The question that changes section: the last one above the heading, or the first one under it.
                const giving = step < 0 ? sections[position - 1] : section;
                const theirs = indexed.filter(({ question }) => question.sectionId === giving?.id);
                captureMove(section.id, (step < 0 ? theirs.at(-1) : theirs[0])?.question.key ?? null);
                onSections({ heading: { index: position, step } });
              }}
              onMoveTo={(to) => { captureMove(section.id); onSections({ moveTo: { from: position, to } }); }}
              onRemove={() => onSections({ remove: position })}/>
            {settingsOpen && (
              <SectionSettings section={section} position={position} sections={sections} questions={questions} inOrder={inOrder} quizFlow={sectionFlow} locked={sectionsLocked}
                problem={timeProblems.get(section.id) || null}
                testStart={testStart} onOpenSettings={onOpenSettings} onUpdate={(patch) => onSections({ sections: sections.map((entry) => (entry.id === section.id ? { ...entry, ...patch } : entry)) })}/>
            )}
            {own.length > 0 && <ol className="question-rows">{own.map(({ question, index }) => row(question, index))}</ol>}
            <button type="button" className="button button-secondary button-small question-add" onClick={() => whenFinished(() => onAdd(section.id))}>
              {/* Read out as it shows, then which section: "Add question to Part A". */}
              <Plus size={15} aria-hidden="true"/>{own.length ? <>Add question<span className="sr-only"> to {name}</span></> : `Add the first question to ${name}`}
            </button>
          </section>
        );
      })}
      {homeless.length > 0 && (
        // Not in any section (never expected): listed, so each can be opened and given one.
        <section className="question-section is-homeless" aria-label="Not in a section">
          <p className="help is-warning">Not in a section yet: open each one and choose its section.</p>
          <ol className="question-rows">{homeless.map(({ question, index }) => row(question, index))}</ol>
        </section>
      )}
      {addSectionButton && <div className="question-table-actions">{addSectionButton}</div>}
    </div>
  );
}
