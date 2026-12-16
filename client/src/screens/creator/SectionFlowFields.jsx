import { PickMenu } from '../../components/PickMenu.jsx';
import { BETWEEN_SECTIONS_OPTIONS, SECTION_FLOW_OPTIONS, sectionFlowLine } from '../../lib/sections.js';

/**
 * With sections, under Moving through the paper: how students go through
 * them. Between sections: all open at once, or one at a time
 * (`sectionsInOrder`). One at a time, inside each section: going back allowed,
 * or forward only (`sectionFlow`) - a section may say otherwise in its own
 * settings. A line under them says what students meet. Both are fixed once
 * the test has started (`started`). `onChange` takes the fields to change.
 */
export function SectionFlowFields({ values, onChange, started = false }) {
  const inOrder = values.sectionsInOrder === true;
  const flow = values.sectionFlow === 'forward' ? 'forward' : 'free';
  return (
    <div className="form-wide section-flow-fields">
      <div className="section-flow-picks">
        <PickMenu id="create-between-sections" label="Between sections" options={BETWEEN_SECTIONS_OPTIONS} value={inOrder ? 'order' : 'free'} disabled={started}
          onChange={(value) => onChange({ sectionsInOrder: value === 'order' })}/>
        {inOrder && (
          <PickMenu id="create-inside-sections" label="Inside each section" options={SECTION_FLOW_OPTIONS} value={flow} disabled={started}
            onChange={(value) => onChange({ sectionFlow: value })}/>
        )}
      </div>
      <p className="help section-flow-line">
        {sectionFlowLine(values.sections || [], inOrder, flow, values.questionLayout === 'all')}
        {started && ' Fixed once the test has started.'}
      </p>
    </div>
  );
}
