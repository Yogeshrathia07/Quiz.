import { Fragment } from 'react';
import { QuestionPaper } from './QuestionPaper.jsx';
import { groupBySection, sectionLine } from './section-limits.js';

/**
 * Every question on one scrolling page. Each still saves as you go and each
 * still renders read-only once the server marks it final, so the only thing
 * that differs from the one-at-a-time paper is how much you can see at once.
 */
export function QuestionList({ questions, onSave, connection, attemptId = null, onFiles, showProblem, sections = [], progress = null, total = questions.length }) {
  // With sections moved between freely, each one under its own heading, with "answer any N" and how many are answered.
  const groups = sections.length ? groupBySection(questions, sections) : [{ section: null, questions }];
  return (
    <div className="q-list">
      {groups.map((group, position) => (
        <Fragment key={group.section?.id ?? `group-${position}`}>
          {group.section && groups.length > 1 && (
            <h2 className="q-list-section">{group.section.name}<small>{sectionLine(progress?.get(group.section.id))}</small></h2>
          )}
          {group.questions.map((question) => (
            <QuestionPaper key={question.id} question={question} total={total} onSave={onSave} connection={connection} attemptId={attemptId} onFiles={onFiles} showProblem={showProblem}/>
          ))}
        </Fragment>
      ))}
    </div>
  );
}
