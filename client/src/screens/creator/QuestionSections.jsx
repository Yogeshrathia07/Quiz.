import { AlertTriangle, ArrowDown, ArrowUp, ChevronsDown, ChevronsUp, Layers, MoreVertical, Settings, Trash2 } from 'lucide-react';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { Stepper } from '../../components/FormControls.jsx';
import { QuestionMixPicker } from '../../components/QuestionMixPicker.jsx';
import { DateTimeField, minutesAfter, nowValue } from '../../components/DateTimeField.jsx';
import { PickMenu } from '../../components/PickMenu.jsx';
import { mixTotal } from '../../lib/quiz.js';
import { SECTION_FLOW_OPTIONS, SECTION_TIME_OPTIONS, canMoveHeading, sectionLine, sectionPool, sectionQuestions, sectionSeconds } from '../../lib/sections.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * A section's clock window to start from: right after the clock section
 * before it ends, else the test's own start, else five minutes from now -
 * running for as long as its questions usually take.
 */
function defaultWindow(sections, position, testStart) {
  const before = sections.slice(0, position).reverse().find((section) => section.timeMode === 'clock' && section.endsAt);
  const startsAt = before?.endsAt || testStart || nowValue(5);
  const minutes = Math.max(5, Math.ceil(sectionSeconds(sections[position], false) / 60));
  return { startsAt, endsAt: minutesAfter(startsAt, minutes) };
}

/**
 * A section's heading in the question list: its name and, in a line, its
 * questions, how many each student gets, "answer any" and its time. Beside it:
 *   gear   the section's settings - how many of its questions each student
 *          gets, "answer any N", its time - opened under the heading (a tap
 *          on its name does the same).
 *   dots   a menu, not once the test has started: move the heading one
 *          question up (the last question of the section above joins this
 *          one) or down (this one's first question joins the section above) -
 *          only where that leaves no section empty (canMoveHeading); move the
 *          whole section above or below another; remove it (its questions
 *          join the one before).
 */
export function SectionGroupHead({ section, position, sections, questions, inOrder, quizFlow = 'free', open, locked, onToggle, onHeading, onMoveTo, onRemove, problem = null }) {
  const nameOf = (entry, index) => entry.name || `Section ${index + 1}`;
  const name = nameOf(section, position);
  const items = [
    canMoveHeading(sections, questions, position, -1) && { label: 'Move up one question', icon: ArrowUp, onSelect: () => onHeading(-1) },
    canMoveHeading(sections, questions, position, 1) && { label: 'Move down one question', icon: ArrowDown, onSelect: () => onHeading(1) },
    ...sections.map((other, index) => (index === position ? null : {
      label: index < position ? `Move above ${nameOf(other, index)}` : `Move below ${nameOf(other, index)}`,
      icon: index < position ? ChevronsUp : ChevronsDown,
      onSelect: () => onMoveTo(index)
    })),
    { label: 'Remove section', icon: Trash2, danger: true, onSelect: onRemove }
  ];
  return (
    <div className={`question-section-head${open ? ' is-open' : ''}`}>
      <button type="button" className="question-section-toggle" id={`section-${section.id}-head`} aria-expanded={open}
        aria-controls={`section-${section.id}-settings`} onClick={onToggle}>
        <Layers size={17} className="question-section-icon" aria-hidden="true"/>
        <span className="question-section-text">
          <strong>{name}</strong>
          <small className={sectionQuestions(questions, section.id).length ? undefined : 'is-empty'}>
            {sectionLine(section, questions, inOrder, quizFlow)}
            {/* Its clock times clash: said here too, so it shows with the settings closed. */}
            {problem && <span className="question-section-problem"><AlertTriangle size={13} aria-hidden="true"/>Time clash</span>}
          </small>
        </span>
      </button>
      <div className="section-card-tools">
        <button type="button" className={`icon-button${open ? ' is-on' : ''}`} aria-label={`Settings for ${name}`} aria-expanded={open}
          aria-controls={`section-${section.id}-settings`} title="Section settings: questions each student gets, answer any, moving, time" onClick={onToggle}>
          <Settings size={16} aria-hidden="true"/>
        </button>
        {!locked && <ActionMenu label={`More for ${name}`} icon={MoreVertical} trigger="icon" items={items}/>}
      </div>
    </div>
  );
}

/**
 * A section's settings, under its heading: its name, how many of its questions
 * each student gets, "answer any N" and - sat one at a time - how students move
 * inside it (as the quiz says, `quizFlow`, or its own choice) and its time.
 * Fixed once the test has started (`locked`).
 */
export function SectionSettings({ section, position, sections, questions, inOrder, quizFlow = 'free', locked, testStart, onUpdate, onOpenSettings = null, problem = null }) {
  const id = section.id;
  const own = sectionQuestions(questions, id).length;
  const drawn = mixTotal(section.mix);
  const limit = Number(section.answerLimit) > 0 ? Math.min(Number(section.answerLimit), drawn) : drawn;
  // Inside it: '' follows the quiz, said in the first choice.
  const flowOptions = [
    { value: '', title: 'Same as the quiz', description: `${quizFlow === 'forward' ? 'Forward only' : 'Go back allowed'}, as set in Question settings.` },
    ...SECTION_FLOW_OPTIONS
  ];
  const setMode = (timeMode) => onUpdate({
    timeMode,
    ...(timeMode === 'clock' && !(section.startsAt && section.endsAt) ? defaultWindow(sections, position, testStart) : {})
  });
  return (
    <div className="section-card" id={`section-${id}-settings`} role="group" aria-labelledby={`section-${id}-head`}>
      <div className="section-card-part">
        <label className="field-label" htmlFor={`section-${id}-name`}>Section name</label>
        <input id={`section-${id}-name`} name={`section-${id}-name`} className="text-input section-card-name" required maxLength="80"
          placeholder={`Section ${position + 1}`} value={section.name} disabled={locked} onChange={(event) => onUpdate({ name: event.target.value })}/>
      </div>
      {own > 0 && (
        <>
          <div className="section-card-part">
            <span className="field-label">Questions each student gets <span className="field-optional">from its {plural(own, 'question')}</span></span>
            <QuestionMixPicker pool={sectionPool(questions, id)} mix={section.mix} disabled={locked} idPrefix={`section-${id}-mix`}
              onChange={(mix) => onUpdate({ mix })}/>
          </div>
          {drawn > 0 && (
            <div className="section-card-row">
              <Stepper id={`section-${id}-answer`} label="Students answer" value={limit} min={1} max={drawn} unit={`of ${drawn}`} disabled={locked}
                info={`Answer any ${limit < drawn ? limit : 'N'} of them: a student can answer at most this many of the ${drawn} they get. Lower it below ${drawn} to let them choose.`}
                onChange={(value) => onUpdate({ answerLimit: value === '' || Number(value) >= drawn ? '' : value })}/>
            </div>
          )}
        </>
      )}
      {!inOrder && onOpenSettings && (
        // A section's own time applies only when sections are sat one at a time: that switch is in Question settings.
        <p className="help section-card-note">
          A time for each section, or forward only inside it: choose One section at a time in{' '}
          <button type="button" className="link-button" onClick={onOpenSettings}>Question settings</button>.
        </p>
      )}
      {inOrder && (
        <div className="section-card-row">
          <PickMenu id={`section-${id}-flow`} label="Inside this section" options={flowOptions} value={section.flow || ''} disabled={locked}
            onChange={(flow) => onUpdate({ flow })}/>
        </div>
      )}
      {inOrder && (
        <div className="section-card-row section-card-time">
          <PickMenu id={`section-${id}-time`} label="Time" options={SECTION_TIME_OPTIONS} value={section.timeMode || 'none'} disabled={locked} onChange={setMode}/>
          {section.timeMode === 'minutes' && (
            <Stepper id={`section-${id}-minutes`} label="Minutes" value={section.minutes} min={1} max={24 * 60} step={5} unit="min" disabled={locked}
              onChange={(minutes) => onUpdate({ minutes })}/>
          )}
          {section.timeMode === 'clock' && (
            <div className="section-card-clock">
              <div className="section-card-when">
                <label className="field-label" htmlFor={`section-${id}-opens`}>Opens</label>
                <DateTimeField id={`section-${id}-opens`} label="Opens" value={section.startsAt} adder={false} onChange={(startsAt) => onUpdate({ startsAt })}/>
              </div>
              <div className="section-card-when">
                <label className="field-label" htmlFor={`section-${id}-ends`}>Ends</label>
                <DateTimeField id={`section-${id}-ends`} label="Ends" value={section.endsAt} defaultAmount={30} addFrom={() => section.startsAt}
                  onChange={(endsAt) => onUpdate({ endsAt })}/>
              </div>
            </div>
          )}
          {section.timeMode === 'clock' && problem && <p className="help is-bad section-card-problem" role="alert">{problem}</p>}
        </div>
      )}
    </div>
  );
}
