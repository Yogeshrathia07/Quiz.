import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownAZ, ArrowRight, ArrowUpDown, BarChart3, ChartColumnBig, ChartPie, Check, CheckCheck, ChevronDown, ChevronRight, ClipboardPaste, Clock, Download,
  FileQuestionMark, ListChecks, ListFilter, ListOrdered, Info, Lock, LogOut, MessageSquareText, PenLine, History, Search, ShieldCheck, SlidersHorizontal,
  TrendingDown, TrendingUp, Trophy, UserCheck, UserX, Users, X
} from 'lucide-react';
import { ChoiceMenu } from '../../components/ChoiceMenu.jsx';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { InfoTip } from '../../components/InfoTip.jsx';
import { Modal } from '../../components/Modal.jsx';
import { durationLabel, shortDateTime } from '../../lib/format.js';
import { useFitToScreen } from '../../lib/fit-to-screen.js';
import { useFloatingPanel } from '../../lib/useFloatingPanel.js';
import { applyFilters, optionCounts } from '../../lib/filters.js';
import { BANDS, PENDING_BAND, STATE_NAMES, bandOf, cellOf, compute, inBar, questionMatches, rangeOf, spanOf, studentMatches } from './analysis-compute.js';
import { TYPE_WORD, marksText, percentText, plural, useOverview } from './TestOverview.jsx';
import { QuestionStatisticsModal } from './modals/QuestionStatisticsModal.jsx';
import { AnswerAnalysisView } from './AnswerAnalysisView.jsx';
import { FeedbackView } from './FeedbackView.jsx';
import { useAnswerFilters } from './useAnswerFilters.js';
import { initialsOf } from './review.js';
import { encodeAnswerFilters } from './answer-filters.js';

/*
 * The Analysis tab, one screen tall, in the views the switch at the top
 * chooses between: Charts (six figures, the score bands and the marks
 * chart), Questions (every question's average), Answer analysis, the Rank
 * list (every paper, answer by answer) and Feedback (what the class said
 * after handing in, by student). Each view's toolbar has only what it uses:
 *   Charts     - Students, Questions (which count) and Filter (rules: above or
 *                below average, marking, flags, a marks or rank range)
 *   Questions  - find a question (its number or words), Students, and the order
 *   Rank list  - find a student, Students, Questions, Sort & filter, Download
 * Students and Questions are pickers: a search that narrows the list, ticks,
 * All / None and Tick or Untick those shown. Search finds; ticks decide what
 * counts. A bar or a score band pressed ticks its students (Ctrl/Cmd adds it to
 * those ticked), the same ticks the Students picker shows, and the bars and the
 * ring light up the students ticked against the class. Every figure comes from
 * compute() (analysis-compute.js) over the questions ticked and the students
 * ticked and filtered - one source, so they always agree - and the view, the
 * questions and the bars are kept in the address (?view=list&qs=1,2,5&bins=5;
 * not q, the dashboard's search).
 */

/**
 * The score bands' colours, low to high, from the colour scheme's accents:
 * red (below 30%), orange (30-50%), yellow (50-70%), green (70-80%), teal
 * (80-90%), blue (90-100%); grey for still to mark. The red stays darker than
 * the orange beside it even to red-green colour-blind eyes, and the legend
 * names each band beside its colour.
 */
const BAND_COLOURS = { 90: '#0E95E4', 80: '#4DA5B5', 70: '#2FB67C', 50: '#F5C842', 30: '#F49D37', 0: '#EF4444', [PENDING_BAND]: '#5F6673' };
/**
 * The bars' colours (the marks chart, the question averages): the scheme's
 * blue, darkest for the lowest band and lightest for the best, so on the dark
 * card the better marks stand out. The donut keeps its own colours above.
 */
const BAR_COLOURS = { 90: '#E3F1F8', 80: '#9DCBE3', 70: '#5FA9CC', 50: '#2B93C9', 30: '#1A7DAB', 0: '#136790' };
/** The most bars the marks chart is ever asked for (papers out of different marks are charted in percent). */
const MAX_BARS = 100;
/** A bar narrower than this is too thin to press (a finger's 24 px): the chart makes fewer, wider ones. */
const MIN_BAR_PX = 24;
/**
 * The most bars that can each mean something: one per possible score along
 * whole marks (0 to the full marks - 43 for a paper out of 42), however many
 * students there are; in percent, MAX_BARS.
 */
const maxBarsOf = (histogram) => (histogram?.unit === 'marks' && Number.isFinite(histogram.top)
  ? Math.max(1, Math.min(MAX_BARS, Math.floor(histogram.top) + 1))
  : MAX_BARS);
const barsOf = (value, max = MAX_BARS) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number >= 1 && number <= max ? number : null;
};
const VIEWS = [
  { id: 'charts', label: 'Charts', icon: ChartPie },
  { id: 'questions', label: 'Questions', icon: ChartColumnBig },
  { id: 'answers', label: 'Answer analysis', icon: ListChecks },
  { id: 'list', label: 'Rank list', icon: ListOrdered },
  { id: 'feedback', label: 'Feedback', icon: MessageSquareText }
];
// The longest name: every open view is as wide as this one, so the switch keeps one width whichever is open.
const LONGEST_VIEW = VIEWS.reduce((longest, view) => (view.label.length > longest.length ? view.label : longest), '');

const minutes = (seconds) => {
  if (seconds === null || seconds === undefined) return '—';
  const total = Math.round(seconds / 60);
  return total >= 60 ? `${Math.floor(total / 60)}h ${total % 60}m` : `${total}m`;
};
/** A question's average as a share of what it is worth, or null with nothing marked. */
const averagePercent = (question) => (question.average === null || !question.worth ? null : (question.average / question.worth) * 100);

/* ------------------------------------------------------ filters and orders */

const FILTER_GROUPS = [
  {
    id: 'mark', title: 'Marking',
    options: [
      { id: 'mark:done', label: 'Fully marked', test: (row) => row.counted },
      { id: 'mark:pending', label: 'Still to mark', test: (row) => row.band === PENDING_BAND }
    ]
  },
  {
    id: 'flag', title: 'While writing',
    options: [
      { id: 'flag:left', label: 'Left the page', test: (row) => row.flags.includes('left') },
      { id: 'flag:locked', label: 'Locked', test: (row) => row.flags.includes('locked') },
      { id: 'flag:copy', label: 'Copy or paste', test: (row) => row.flags.includes('copy') },
      { id: 'flag:none', label: 'Nothing flagged', test: (row) => row.flags.includes('none') }
    ]
  }
];
const FILTER_ICONS = {
  'avg:above': { icon: TrendingUp, tone: 'ok' },
  'avg:below': { icon: TrendingDown, tone: 'warn' },
  'med:above': { icon: TrendingUp, tone: 'ok' },
  'med:below': { icon: TrendingDown, tone: 'warn' },
  'mark:done': { icon: CheckCheck, tone: 'ok' },
  'mark:pending': { icon: PenLine, tone: 'warn' },
  'flag:left': { icon: LogOut, tone: 'warn' },
  'flag:locked': { icon: Lock, tone: 'bad' },
  'flag:copy': { icon: ClipboardPaste, tone: 'warn' },
  'flag:none': { icon: ShieldCheck, tone: 'ok' }
};

const LIST_SORTS = [
  { id: 'rank', label: 'Rank', icon: Trophy, directions: [{ id: 'asc', label: 'Best first' }, { id: 'desc', label: 'Last first' }] },
  { id: 'total', label: 'Marks', icon: BarChart3, directions: [{ id: 'desc', label: 'Highest first' }, { id: 'asc', label: 'Lowest first' }] },
  { id: 'name', label: 'Name', icon: ArrowDownAZ, directions: [{ id: 'asc', label: 'A–Z' }, { id: 'desc', label: 'Z–A' }] },
  { id: 'time', label: 'Time taken', icon: Clock, directions: [{ id: 'asc', label: 'Fastest first' }, { id: 'desc', label: 'Slowest first' }] }
];
const CHART_SORTS = [
  { id: 'number', label: 'Question number', icon: ListOrdered, directions: [{ id: 'asc', label: 'First to last' }, { id: 'desc', label: 'Last to first' }] },
  { id: 'average', label: 'Average', icon: BarChart3, directions: [{ id: 'asc', label: 'Hardest first' }, { id: 'desc', label: 'Easiest first' }] },
  { id: 'pending', label: 'Still to mark', icon: PenLine, directions: [{ id: 'desc', label: 'Most first' }, { id: 'asc', label: 'Fewest first' }] }
];
/** 'q3-desc' (sorted by the question in column 3) or 'total-desc' as compute()'s { key, dir }. */
const listSortOf = (sort) => {
  const [field, dir] = String(sort).split('-');
  return { key: /^q\d+$/.test(field) ? Number(field.slice(1)) : field, dir };
};

/** Questions in the chart's order. */
function orderQuestions(figures, sort) {
  const [field, dir] = sort.split('-');
  const sign = dir === 'desc' ? -1 : 1;
  const value = (question) => (field === 'average' ? averagePercent(question) : field === 'pending' ? question.pending : question.number);
  return [...figures].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if ((x === null) !== (y === null)) return x === null ? 1 : -1;
    return sign * ((x ?? 0) - (y ?? 0)) || a.number - b.number;
  });
}

/* --------------------------------------------------------- the address */

const fromAddress = (key) => new URLSearchParams(window.location.search).get(key);
const ADDRESS_KEYS = ['view', 'qs', 'bins', 'aq'];
function initialChoices(questions) {
  const asked = fromAddress('qs');
  const numbers = asked === 'none' ? [] : asked ? asked.split(',').map(Number) : null;
  const selected = numbers ? new Set(questions.flatMap((question, column) => (numbers.includes(question.number) ? [column] : []))) : new Set(questions.map((_question, column) => column));
  // None asked for: as many as suit the paper (analysis-compute.js markBars).
  const bins = barsOf(fromAddress('bins'));
  const view = fromAddress('view');
  return { view: ['list', 'questions', 'answers', 'feedback'].includes(view) ? view : 'charts', selected, bins };
}

/* --------------------------------------------------------------- widgets */

function Tile({ label, value, sub }) {
  return <div className="an-tile" title={sub ? `${label}: ${value} · ${sub}` : `${label}: ${value}`}><strong>{value}</strong><span>{label}{sub ? <small> · {sub}</small> : null}</span></div>;
}

/** A press with Ctrl, Cmd or Shift held: add to what is picked rather than pick only this. */
const adding = (event) => Boolean(event?.ctrlKey || event?.metaKey || event?.shiftKey);

/**
 * Score bands as a ring: a slice per band and one for papers still to mark,
 * each with its count and share in the legend. A band - its slice or its
 * legend line - ticks its students (`onPick`, Ctrl/Cmd to add it); the band
 * picked stays lit, and pressing it again lets it go. With some students
 * unticked, each slice is lit for those ticked and faint for the rest, and
 * the legend says how many of each band are ticked.
 */
function Donut({ bands, picked = [], onPick }) {
  const [hover, setHover] = useState(null);
  const total = bands.reduce((sum, band) => sum + band.count, 0);
  const lit = bands.reduce((sum, band) => sum + (band.lit ?? band.count), 0);
  const narrowed = lit < total;
  // A slim ring, so the middle has room for its words.
  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  const shown = bands.filter((band) => band.count > 0);
  // Between two bands, just a hairline of the card showing through.
  const gap = shown.length > 1 ? 0.7 : 0;
  // Pointing at a slice or its legend line - or, pointing at none, the band picked: that band stands out, and the middle says its count.
  const pointed = bands.find((band) => band.id === hover && band.count > 0) || bands.find((band) => picked.includes(band.id) && band.count > 0) || null;
  const point = (id) => ({ onPointerEnter: () => setHover(id), onPointerLeave: () => setHover((current) => (current === id ? null : current)) });
  let offset = 0;
  return (
    <div className="an-donut-box">
    <div className={`an-donut${pointed ? ' is-pointing' : ''}`}>
      <svg viewBox="0 0 140 140" role="img" aria-label={`Score bands: ${bands.map((band) => `${band.label} ${band.count}`).join(', ')}`}>
        <circle cx="70" cy="70" r={radius} fill="none" stroke="var(--bg-raised)" strokeWidth="13"/>
        {shown.map((band) => {
          const length = (band.count / total) * circumference;
          // Its ticked students first, lit; the rest after them, faint (the gap closes the band).
          const litLength = ((band.lit ?? band.count) / total) * circumference;
          const restLength = length - litLength;
          const on = pointed?.id === band.id ? ' is-on' : '';
          const slice = (part, from, span, last) => (
            <circle key={`${band.id}-${part}`} cx="70" cy="70" r={radius} fill="none" stroke={BAND_COLOURS[band.id]} strokeWidth={on ? 17 : 13}
              strokeDasharray={`${Math.max(0, span - (last ? gap : 0))} ${circumference}`} strokeDashoffset={-from} transform="rotate(-90 70 70)"
              className={`an-slice${part === 'rest' ? ' is-unticked' : ''}${on}`} {...point(band.id)} onClick={(event) => onPick?.(band.id, adding(event))}/>
          );
          const parts = [
            litLength > 0 && slice('lit', offset, litLength, restLength <= 0),
            restLength > 0 && slice('rest', offset + litLength, restLength, true)
          ];
          offset += length;
          return parts;
        })}
        {/* The middle: the class at rest; pointing at a band, three short lines - which band, how many (in the
            band's colour, tying it to its slice), and what they are. Its share is on its legend line. */}
        {pointed ? <>
          <text x="70" y="53" textAnchor="middle" className="an-donut-band">{pointed.label}</text>
          <text x="70" y="80" textAnchor="middle" className="an-donut-total"
            style={pointed.id === PENDING_BAND ? undefined : { fill: BAND_COLOURS[pointed.id] }}>{pointed.count}</text>
          <text x="70" y="95" textAnchor="middle" className="an-donut-word">{pointed.count === 1 ? 'student' : 'students'}</text>
        </> : narrowed ? <>
          {/* Some unticked: how many are ticked, of the class. */}
          <text x="70" y="68" textAnchor="middle" className="an-donut-total">{lit}</text>
          <text x="70" y="86" textAnchor="middle" className="an-donut-word">of {total} {total === 1 ? 'student' : 'students'}</text>
        </> : <>
          <text x="70" y="68" textAnchor="middle" className="an-donut-total">{total}</text>
          <text x="70" y="86" textAnchor="middle" className="an-donut-word">{total === 1 ? 'student' : 'students'}</text>
        </>}
      </svg>
      <ul className="an-legend">
        {bands.map((band) => (
          <li key={band.id} className={`${band.count ? '' : 'is-empty'}${pointed?.id === band.id ? ' is-on' : ''}`.trim() || undefined} {...(band.count ? point(band.id) : {})}>
            <button type="button" className="an-legend-button" disabled={!band.count && !picked.includes(band.id)} aria-pressed={picked.includes(band.id)}
              data-tip={picked.includes(band.id) ? 'Show everyone again (Ctrl-click to take this band away)'
                : `Pick the ${plural(band.count, 'student')} in ${band.id === PENDING_BAND ? 'Still to mark' : band.label} · Ctrl-click to add them`}
              onClick={(event) => onPick?.(band.id, adding(event))}>
              <i style={{ background: BAND_COLOURS[band.id] }} aria-hidden="true"/>
              <span className="an-legend-label">{band.label}</span>
              <span className="an-legend-count">{narrowed ? `${band.lit ?? band.count} of ${band.count}` : band.count} · {band.share}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
    </div>
  );
}

const ON_BARS = [{ id: 'count', label: 'Students' }, { id: 'share', label: '% of class' }];

/** A bar's marks, short: '7', '6–7'. */
const barMarks = (bin) => {
  const end = bin.last ? bin.to : bin.to - 1;
  return bin.from === end ? `${bin.from}` : `${bin.from}–${end}`;
};
/** A bar in words, for its tip and its chip: '7 marks', '6–7 marks', with part marks '7 to under 8 marks'; or '40–50%'. */
const barWords = (bin, fractions) => {
  if (bin.unit !== 'marks') return `${Math.round(bin.from)}–${Math.round(bin.to)}%`;
  if (fractions && !bin.last) return `${bin.from} to under ${bin.to} marks`;
  // One mark only for exactly 1: '1 mark', but '0 marks', '5 marks', '6–7 marks'.
  const end = bin.last ? bin.to : bin.to - 1;
  return `${barMarks(bin)} ${bin.from === 1 && end === 1 ? 'mark' : 'marks'}`;
};

/**
 * How many bars: as suit the paper (Auto), or any whole number typed from 1
 * to as many as the paper has possible scores (maxBarsOf). Along whole marks
 * the chart may make a few fewer (never a bar no score can land in), and it
 * says what it made.
 */
function BarsChoice({ bins, setBins, histogram }) {
  const [text, setText] = useState(bins === null ? '' : String(bins));
  useLayoutEffect(() => { setText(bins === null ? '' : String(bins)); }, [bins]);
  const maxBars = maxBarsOf(histogram);
  const typedBars = barsOf(text, maxBars);
  const made = histogram.bins.length;
  const outcome = histogram.unit === 'marks'
    ? `${plural(made, 'bar')} for ${marksText(histogram.fullMarks)} marks, ${histogram.step === 1 ? 'one for each mark' : `${histogram.step} marks to a bar`}${
      histogram.capped ? ' - as many as this width has room to press'
        : bins === null || bins === made ? '' : bins > histogram.top + 1 ? ` - there are only ${histogram.top + 1} possible scores` : ` - as near ${bins} as whole marks allow`}.`
    : `${plural(made, 'bar')} of ${marksText(Math.round(histogram.step * 10) / 10)}% each: the papers are out of different marks${histogram.capped ? ', and this width has room for no more' : ''}.`;
  return (
    <fieldset className="an-option">
      <legend>Bars</legend>
      <div className="an-bars-choice">
        <input className="text-input" type="number" inputMode="numeric" min="1" max={maxBars} step="1" value={text} placeholder={`1–${maxBars}`}
          aria-label={`Number of bars, 1 to ${maxBars}`}
          onChange={(event) => {
            setText(event.target.value);
            if (event.target.value.trim() === '') { setBins(null); return; }
            const next = barsOf(event.target.value, maxBars);
            if (next) setBins(next);
          }}/>
        {/* Back to as suit the paper; any other number is typed. */}
        <div className="an-bars-suggest">
          <button type="button" className={bins === null ? 'is-on' : undefined} aria-pressed={bins === null} onClick={() => setBins(null)}>Auto</button>
        </div>
      </div>
      {text.trim() !== '' && !typedBars
        ? <p className="an-option-note">
          A whole number from 1 to {maxBars}{histogram.unit === 'marks' ? ` - one bar for each possible score, 0 to ${marksText(Math.floor(histogram.top))}` : ''}.
        </p>
        : <p className="an-option-help">{outcome}</p>}
    </fieldset>
  );
}

/** The marks chart's options, behind its Edit button: how many bars, what the bars say, the average and median lines. */
function ChartOptions({ bins, setBins, histogram, onBars, setOnBars, lines, setLines }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style, isDialog } = useFloatingPanel(open, setOpen, 'right', { dialog: true });
  const choice = (label, options, value, onPick) => (
    <fieldset className="an-option">
      <legend>{label}</legend>
      <div className="an-option-choices" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button key={String(option.id)} type="button" role="radio" aria-checked={value === option.id} className={value === option.id ? 'is-on' : undefined}
            onClick={() => onPick(option.id)}>{option.label}</button>
        ))}
      </div>
    </fieldset>
  );
  return (
    <div className="an-edit" ref={holder}>
      <button type="button" className={`an-edit-button${open ? ' is-open' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}>
        <SlidersHorizontal size={15} aria-hidden="true"/>Edit
      </button>
      {open && createPortal(<>
        {isDialog && <div className="filter-backdrop" data-panel-backdrop="" aria-hidden="true" onClick={() => setOpen(false)}/>}
        <div ref={panel} className={`filter-panel an-options cols-1${isDialog ? ' is-dialog' : ''}`} role="dialog" aria-label="Marks chart options" style={style}>
          <div className="filter-panel-head">
            <strong>Marks chart</strong>
            <button type="button" className="filter-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}><X size={17} aria-hidden="true"/></button>
          </div>
          <div className="an-options-body">
            <BarsChoice bins={bins} setBins={setBins} histogram={histogram}/>
            {choice('Numbers on the bars', ON_BARS, onBars, setOnBars)}
            {choice('Average and median lines', [{ id: true, label: 'Show' }, { id: false, label: 'Hide' }], lines, setLines)}
          </div>
          <div className="filter-panel-foot">
            <button type="button" className="button button-quiet button-small" onClick={() => { setBins(null); setOnBars('count'); setLines(true); }}>Reset</button>
            <button type="button" className="button button-primary button-small" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      </>, document.body)}
    </div>
  );
}

/** An element's width, kept up to date. */
function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  return [ref, width];
}

/**
 * The marks chart: how many students scored in each bar - along whole marks
 * when every paper is out of the same marks (one bar a mark on a short paper),
 * else in equal slices of 0-100% - with the group's average and median as two
 * lines, named in the key above. A bar says its count on hover; pressing it
 * ticks its students (`onPick`, Ctrl/Cmd to add it), and pressing the bar
 * picked lets it go. With some students unticked, each bar is lit up to the
 * share of it that is ticked and faint above. An empty bar keeps a sliver,
 * so every bar is there to see. Each bar's count is
 * on it while the bars are wide enough for it; the marks under them thin out
 * as they narrow. Its options are behind Edit.
 */
function Histogram({ histogram, stats, bins, setBins, onBars, setOnBars, lines, setLines, picked = [], onPick, onWidth }) {
  const [plotRef, plotWidth] = useWidth();
  // How many bars the chart has room for (MIN_BAR_PX each) is the tab's to decide: it works the bars out.
  useEffect(() => { if (plotWidth) onWidth?.(plotWidth); }, [plotWidth, onWidth]);
  const most = Math.max(...histogram.bins.map((bin) => bin.count), 0);
  const total = histogram.bins.reduce((sum, bin) => sum + bin.count, 0);
  const label = (count) => (onBars === 'share' ? `${total ? Math.round((count / total) * 100) : 0}%` : String(count));
  const byMarks = histogram.unit === 'marks';
  const full = histogram.fullMarks;
  const weights = histogram.bins.map((bin) => bin.weight || 1);
  const slots = weights.reduce((sum, weight) => sum + weight, 0);
  const columns = weights.map((weight) => `minmax(0, ${weight}fr)`).join(' ');
  const slotWidth = slots ? plotWidth / slots : 0;
  // Along whole marks a score sits in the middle of its own slot: 0 in the first, the full marks in the last.
  const placeOf = (percent) => (byMarks ? ((percent / 100) * full + 0.5) / (histogram.top + 1) * 100 : percent);
  const markers = lines ? [
    stats.average !== null && { id: 'average', word: 'Average', value: stats.average },
    stats.median !== null && { id: 'median', word: 'Median', value: stats.median }
  ].filter(Boolean) : [];
  const valueText = (percent) => (byMarks ? `${marksText(Math.round((percent / 100) * full * 10) / 10)}/${marksText(full)}` : percentText(percent));
  const isPicked = (bin) => picked.some((pick) => pick.unit === bin.unit && pick.from === bin.from && pick.to === bin.to && pick.last === bin.last);
  const litOf = (index) => histogram.lit?.[index] ?? histogram.bins[index].count;
  const narrowed = histogram.bins.some((bin, index) => litOf(index) < bin.count);
  // The marks under the bars: as many as fit, the rest skipped evenly.
  const axisLabels = histogram.bins.map((bin) => barMarks(bin));
  const widest = Math.max(...axisLabels.map((text) => text.length), 1);
  const every = byMarks && slotWidth ? Math.max(1, Math.ceil((widest * 7 + 8) / (slotWidth * (histogram.step || 1)))) : 1;
  const note = byMarks
    ? `${histogram.step === 1 ? 'Students on each mark' : `Students by marks, ${histogram.step} to a bar`}, out of ${marksText(full)}${onBars === 'share' ? ', as a share of those shown' : ''}. Click a bar to pick them.`
    : `Students in each band of marks${onBars === 'share' ? ', as a share of those shown' : ''}. Click a bar to pick them.`;
  return (
    <section className="card an-card an-histogram" aria-label="Marks">
      <header className="an-card-head">
        <h2>Marks</h2>
        <p className="an-note">{note}</p>
        {markers.length > 0 && (
          <ul className="an-mkeys" aria-label="Lines on the chart">
            {markers.map((marker) => <li key={marker.id} className={`is-${marker.id}`}><i aria-hidden="true"/>{marker.word} {valueText(marker.value)}</li>)}
          </ul>
        )}
        <ChartOptions bins={bins} setBins={setBins} histogram={histogram} onBars={onBars} setOnBars={setOnBars} lines={lines} setLines={setLines}/>
      </header>
      <figure className="ov-spread an-bars">
        {/* The two axes named: how many students up the side, their marks along the bottom. */}
        <span className="an-axis-title is-y" aria-hidden="true">{onBars === 'share' ? 'Share of students' : 'Students'}</span>
        <div className="ov-spread-plot" ref={plotRef} style={{ gridTemplateColumns: columns }} role="group" aria-label="Marks chart: press a bar to list its students">
          {histogram.bins.map((bin, index) => {
            const words = barWords(bin, histogram.fractions);
            const tip = `${words}: ${plural(bin.count, 'student')}${total ? ` (${Math.round((bin.count / total) * 100)}%)` : ''}${narrowed && bin.count ? `, ${litOf(index)} ticked` : ''}`;
            const on = isPicked(bin);
            // Lit up to the share ticked, faint above it.
            const share = bin.count ? litOf(index) / bin.count : 1;
            const colour = BAR_COLOURS[bandOf(byMarks ? (((bin.from + (bin.last ? bin.to : bin.to - 1)) / 2) / full) * 100 : (bin.from + bin.to) / 2)];
            const fill = share >= 1 ? colour : `linear-gradient(to top, ${colour} ${share * 100}%, color-mix(in srgb, ${colour} 28%, transparent) ${share * 100}%)`;
            // Its number on it when the bar is wide enough for that number.
            const roomy = slotWidth * weights[index] >= label(bin.count).length * 7 + 4;
            return (
              <button key={bin.index} type="button" className={`ov-spread-col${on ? ' is-picked' : ''}`} disabled={!bin.count && !on} aria-pressed={on}
                data-tip={on ? `${tip} · press again to show everyone` : bin.count ? `${tip} · press to pick them, Ctrl-click to add them` : tip} aria-label={tip}
                onClick={(event) => onPick?.(bin, adding(event))}>
                {bin.count > 0 && (roomy || bin.count === most) && <span className="ov-spread-label">{label(bin.count)}</span>}
                {/* In the colour of the score band its middle falls in; an empty bar a sliver. */}
                <span className={`ov-spread-bar${bin.count ? '' : ' is-zero'}`} style={bin.count ? { height: `${(bin.count / most) * 100}%`, background: fill } : undefined}/>
              </button>
            );
          })}
          {markers.map((marker) => (
            <span key={marker.id} className={`an-marker is-${marker.id}`} style={{ left: `${Math.min(100, Math.max(0, placeOf(marker.value)))}%` }} aria-hidden="true"/>
          ))}
        </div>
        {byMarks ? (
          <figcaption className="an-axis" style={{ gridTemplateColumns: columns }} aria-hidden="true">
            {axisLabels.map((text, index) => <span key={histogram.bins[index].index}>{index % every === 0 ? text : ''}</span>)}
          </figcaption>
        ) : <figcaption className="ov-spread-axis" aria-hidden="true"><span>0%</span><span>50%</span><span>100%</span></figcaption>}
        <span className="an-axis-title is-x" aria-hidden="true">{byMarks ? `Marks (out of ${marksText(full)})` : 'Marks (%)'}</span>
      </figure>
    </section>
  );
}

/** A question's name, cut to fit a tip. */
const questionName = (question) => {
  const prompt = String(question.prompt || 'Picture question').replace(/\s+/g, ' ').trim();
  return `Q${question.number} · ${prompt.length > 110 ? `${prompt.slice(0, 107).trimEnd()}…` : prompt}`;
};
/**
 * The tip on a question, at once on hover (components/HoverTips): its name,
 * and how many got it right - as a number and a share of the answers marked.
 */
const questionTip = (question) => `${questionName(question)}\n${question.marked
  ? `${question.right} of ${question.marked} correct · ${Math.round((question.right / question.marked) * 100)}%`
  : 'Not marked yet'}`;
/** The tip's edge in the colour of how the question went. */
const questionTone = (question) => {
  const percent = question.marked ? (question.right / question.marked) * 100 : null;
  return percent === null ? null : percent >= 90 ? 'info' : percent >= 70 ? 'ok' : percent >= 50 ? 'warn' : 'danger';
};

/** The tallest a question's row grows to when there is room to spare. */
const QUESTION_ROW_MAX = 56;

/**
 * Every question's average (those the search finds), as a share of what it
 * is worth: one column, a row each - its number and type, the question
 * itself, a bar in its score band's colour, the average, and how many got it
 * right. A row opens its outcome and option statistics; hovering it shows the tip.
 */
function QuestionChart({ figures, query = '', onPick }) {
  return (
    <section className="card an-card an-qchart" aria-label="Question averages">
      <header className="an-card-head">
        <h2>Question averages</h2>
        <p className="an-note">Average marks on each question. Click a row for outcomes and option selections.</p>
        <ul className="an-qlegend" aria-label="Colours">
          {BANDS.map((band) => <li key={band.id}><i style={{ background: BAR_COLOURS[band.id] }} aria-hidden="true"/>{band.label}</li>)}
        </ul>
      </header>
      {figures.length ? (
        <div className="an-qbars" style={{ gridTemplateRows: `repeat(${figures.length}, minmax(36px, 1fr))`, maxHeight: '100%', height: `min(100%, ${figures.length * QUESTION_ROW_MAX}px)` }}>
          {figures.map((question) => {
            const percent = averagePercent(question);
            return (
              <button key={question.id} type="button" className="an-qbar" data-tip={questionTip(question)} data-tip-tone={questionTone(question) || undefined}
                aria-label={`${questionTip(question)}. Open question statistics.`} aria-haspopup="dialog" onClick={() => onPick(question.column)}>
                <span className="an-qbar-label">Q{question.number}</span>
                <span className="an-qbar-sub">{question.pending ? <em>{question.pending} ?</em> : TYPE_WORD[question.type]}</span>
                <span className="an-qbar-text">{question.prompt || 'Picture question'}</span>
                <span className="an-qbar-track">
                  <span className="an-qbar-fill" style={{ width: percent === null ? 0 : `${Math.max(1, percent)}%`, background: percent === null ? undefined : BAR_COLOURS[bandOf(percent)] }}/>
                </span>
                <span className="an-qbar-value">{percent === null ? '—' : percentText(percent)}</span>
                <span className="an-qbar-right">{question.marked ? <><b>{question.right}</b>/{question.marked} right</> : 'Not marked'}</span>
              </button>
            );
          })}
        </div>
      ) : <p className="an-empty">{query.trim() ? `No question matches “${query.trim()}”. Try its number, like 5 or Q5, or a word from it.` : 'This paper has no questions.'}</p>}
    </section>
  );
}

/** One question's numbers, in words: its average, how many are marked, left blank, still to mark. */
const questionFacts = (question) => [
  question.average === null ? 'Nothing marked yet' : `Average ${marksText(question.average)} of ${marksText(question.worth)} (${percentText(averagePercent(question))})`,
  `${question.marked} marked`,
  question.blank ? `${question.blank} left blank` : null,
  question.pending ? `${question.pending} still to mark` : null
].filter(Boolean).join(' · ');

/**
 * Which questions count: a small tile per question - its number and average -
 * by type, with quick picks; the charts and the rank list use only the ticked
 * ones. The search (a number, "Q5", words from the question, or its type)
 * only narrows the tiles, and Tick / Untick shown act on those it finds. A
 * question is read in full in the strip at the foot: the one under the
 * pointer, or focused, or the one just tapped. Opens as a window (a sheet on
 * a phone), so a paper of any length fits without scrolling sideways.
 */
function QuestionPicker({ figures, selected, setSelected }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style, isDialog } = useFloatingPanel(open, setOpen, 'right', { dialog: 'always' });
  const [reading, setReading] = useState(null);
  const [query, setQuery] = useState('');
  useEffect(() => { if (!open) { setReading(null); setQuery(''); } }, [open]);
  const found = query.trim() ? figures.filter((question) => questionMatches(question, query)) : figures;
  const foundColumns = found.map((question) => question.column);
  const types = ['mcq', 'msq', 'short'].filter((type) => found.some((question) => question.type === type));
  const allTypes = ['mcq', 'msq', 'short'].filter((type) => figures.some((question) => question.type === type));
  const every = figures.length;
  const summary = selected.size === every ? 'All questions' : selected.size === 0 ? 'No questions' : `${selected.size} of ${every} questions`;
  const only = (type) => setSelected(new Set(figures.filter((question) => question.type === type).map((question) => question.column)));
  const toggle = (column) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(column)) next.delete(column); else next.add(column);
    return next;
  });
  const read = figures.find((question) => question.column === reading) || null;
  return (
    <div className="filter-menu an-qpicker" ref={holder}>
      <button type="button" className={`button button-secondary filter-trigger${selected.size !== every ? ' is-active' : ''}${open ? ' is-open' : ''}`}
        aria-expanded={open} aria-haspopup="dialog" aria-label={`Questions: ${summary}`} title={`Questions: ${summary}`} onClick={() => setOpen((value) => !value)}>
        <FileQuestionMark size={16} aria-hidden="true"/>
        <span className="filter-trigger-label toolbar-text">{summary}</span>
        <ChevronDown className="toolbar-chevron" size={15} strokeWidth={2.5} aria-hidden="true"/>
      </button>
      {open && createPortal(<>
        {isDialog && <div className="filter-backdrop" data-panel-backdrop="" aria-hidden="true" onClick={() => setOpen(false)}/>}
        <div ref={panel} className={`filter-panel an-qpanel cols-3${isDialog ? ' is-dialog' : ''}`} role="dialog" aria-label="Questions" style={style}>
          <div className="filter-panel-head">
            <strong>Questions</strong>
            <span>{selected.size} of {every} ticked</span>
            <button type="button" className="filter-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}><X size={17} aria-hidden="true"/></button>
          </div>
          <label className="search-field an-panel-search">
            <Search size={15} aria-hidden="true"/>
            <input className="text-input" type="search" name="analysis-pick-questions" placeholder="Find a question: 5, Q5, words or MCQ" value={query}
              onChange={(event) => setQuery(event.target.value)} aria-label="Find a question"/>
          </label>
          <div className="an-qpanel-quick" role="group" aria-label="Quick picks">
            {query.trim() ? <>
              <button type="button" disabled={!found.length || found.every((question) => selected.has(question.column))}
                onClick={() => setSelected((current) => new Set([...current, ...foundColumns]))}>Tick {found.length} shown</button>
              <button type="button" disabled={!found.some((question) => selected.has(question.column))}
                onClick={() => setSelected((current) => new Set([...current].filter((column) => !foundColumns.includes(column))))}>Untick shown</button>
            </> : <>
              <button type="button" onClick={() => setSelected(new Set(figures.map((question) => question.column)))}>All</button>
              <button type="button" onClick={() => setSelected(new Set())}>None</button>
              {allTypes.length > 1 && allTypes.map((type) => <button key={type} type="button" onClick={() => only(type)}>{TYPE_WORD[type]} only</button>)}
            </>}
          </div>
          {/* A mouse reads a question by pointing; a finger always "leaves" when it lifts, so a tap reads it through the click instead. */}
          <div className="an-qpanel-body" onPointerLeave={(event) => { if (event.pointerType === 'mouse') setReading(null); }}>
            {!found.length && <p className="an-panel-empty">No question matches “{query.trim()}”.</p>}
            {types.map((type) => {
              const group = found.filter((question) => question.type === type);
              const ticked = group.filter((question) => selected.has(question.column)).length;
              return (
                <section key={type} className="an-qgroup" aria-label={TYPE_WORD[type]}>
                  <h3>{TYPE_WORD[type]}<span>{ticked} of {group.length}</span></h3>
                  <div className="an-qgrid">
                    {group.map((question) => {
                      const on = selected.has(question.column);
                      const percent = averagePercent(question);
                      return (
                        <button key={question.id} type="button" className={`an-qtile${on ? ' is-on' : ''}${reading === question.column ? ' is-reading' : ''}`}
                          aria-pressed={on} aria-label={`Q${question.number}: ${question.prompt || 'Picture question'}. ${questionFacts(question)}`}
                          onPointerEnter={(event) => { if (event.pointerType === 'mouse') setReading(question.column); }} onFocus={() => setReading(question.column)}
                          onClick={() => { toggle(question.column); setReading(question.column); }}>
                          <span className="an-qtile-box" aria-hidden="true">{on && <Check size={11} strokeWidth={3.4}/>}</span>
                          <b>Q{question.number}</b>
                          <small>{percent === null ? '—' : percentText(percent)}</small>
                          {question.pending > 0 && <em className="an-qtile-wait" title={`${question.pending} still to mark`}>{question.pending}?</em>}
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
          <div className={`an-qread${read ? ' has-question' : ''}`} aria-live="polite">
            {read ? <>
              <p className="an-qread-title">
                <b>Q{read.number}</b><span>{TYPE_WORD[read.type]}</span>
                <span className={selected.has(read.column) ? 'is-in' : 'is-out'}>{selected.has(read.column) ? 'Counted' : 'Not counted'}</span>
              </p>
              <p className="an-qread-prompt">{read.prompt || 'A question with a picture only.'}</p>
              <p className="an-qread-facts">{questionFacts(read)}</p>
            </> : <p className="an-qread-hint">Point at a question - or tap it - to read it in full. Tapping also ticks or unticks it.</p>}
          </div>
          <div className="filter-panel-foot">
            <button type="button" className="button button-primary button-small" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      </>, document.body)}
    </div>
  );
}

/** A paper's marks in the Students picker: its % once fully marked. */
const markOf = (row) => (row.counted ? percentText(row.percent) : row.inSelection && row.pending ? 'To mark' : '—');

/** The Students picker's orders (within the ticked, and within the rest); its column heads set them too. */
const PICK_SORTS = [{ options: [
  { id: 'name-asc', label: 'Name A–Z' },
  { id: 'name-desc', label: 'Name Z–A' },
  { id: 'marks-desc', label: 'Marks: highest first' },
  { id: 'marks-asc', label: 'Marks: lowest first' },
  { id: 'rank-asc', label: 'Rank: best first' },
  { id: 'time-asc', label: 'Time: fastest first' },
  { id: 'time-desc', label: 'Time: slowest first' },
  { id: 'sap-asc', label: 'SAP ID' }
] }];
const byName = (a, b) => String(a.student.name || '').localeCompare(String(b.student.name || ''));
/** By a number that some rows have not got (not marked, no rank, no time): those last, whichever way. */
const byValue = (read, sign) => (a, b) => {
  const [x, y] = [read(a), read(b)];
  if ((x === null) !== (y === null)) return x === null ? 1 : -1;
  return sign * ((x ?? 0) - (y ?? 0)) || byName(a, b);
};
const percentOf = (row) => (row.counted ? row.percent : null);
const secondsOf = (row) => (Number.isFinite(row.student.seconds) ? row.student.seconds : null);
const PICK_ORDER = {
  'name-asc': byName,
  'name-desc': (a, b) => byName(b, a),
  'marks-desc': byValue(percentOf, -1),
  'marks-asc': byValue(percentOf, 1),
  'rank-asc': byValue((row) => row.rank, 1),
  'time-asc': byValue(secondsOf, 1),
  'time-desc': byValue(secondsOf, -1),
  'sap-asc': (a, b) => String(a.student.sapId || '').localeCompare(String(b.student.sapId || ''), undefined, { numeric: true }) || byName(a, b)
};
/** The list's column heads: what each sorts by, first one way and then the other. */
const PICK_COLUMNS = [
  { id: 'name', label: 'Student', sorts: ['name-asc', 'name-desc'] },
  { id: 'marks', label: 'Marks', sorts: ['marks-desc', 'marks-asc'] },
  { id: 'score', label: 'Score', sorts: ['marks-desc', 'marks-asc'] },
  { id: 'rank', label: 'Rank', sorts: ['rank-asc'] },
  { id: 'time', label: 'Time', sorts: ['time-asc', 'time-desc'] },
  { id: 'flags', label: 'Flags', sorts: null }
];
const PICK_ICONS = { 'tick:on': { icon: UserCheck, tone: 'ok' }, 'tick:off': { icon: UserX, tone: 'muted' }, ...FILTER_ICONS };
const NO_SPAN = { from: null, to: null };

/**
 * Which students count. A window of one size whatever it shows: on the left
 * the same filters as the charts' (ranges of marks or rank, the class average
 * and median, marking, what was recorded while writing) and two of its own
 * (ticked or not, the score band), each with how many it holds; on the right
 * every paper - the tick, initials, name and SAP ID, marks, score, rank, time
 * taken and flags - the ticked always first, then the rest, each in the order
 * chosen (Sort, or a column's head). The search and the filters only narrow
 * the list; All / None, or once narrowed Tick and Untick all those shown (a
 * batch by its SAP ID, the students below average who left the page). On a
 * phone the filters are a view of their own, behind Filters. Everyone is
 * ticked at first. What is kept is who is unticked (`excluded`, their ids),
 * so a paper handed in later counts at once. The bars and the score bands
 * tick from here too (AnalysisView choose); a change made here is the
 * teacher's own (`onChange`). `groups` are the charts' own filter groups.
 */
function StudentPicker({ rows, excluded, onChange, groups, classFigures }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style, isDialog } = useFloatingPanel(open, setOpen, 'right', { dialog: 'always' });
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState([]);
  const [marks, setMarks] = useState({ unit: 'marks', ...NO_SPAN });
  const [rank, setRank] = useState(NO_SPAN);
  const [sort, setSort] = useState('name-asc');
  // A phone: the filters or the list, one at a time.
  const [filtering, setFiltering] = useState(false);
  const resetFilters = () => { setPicked([]); setMarks({ unit: 'marks', ...NO_SPAN }); setRank(NO_SPAN); };
  // Each opening starts on everyone, the list in view; the order chosen stays.
  useEffect(() => { if (!open) { setQuery(''); resetFilters(); setFiltering(false); } }, [open]);
  const out = useMemo(() => new Set(excluded), [excluded]);
  const isOn = (row) => !out.has(String(row.student.id));
  const every = rows.length;
  const ticked = rows.filter(isOn).length;
  const pickGroups = [
    { id: 'tick', title: 'Ticks', options: [
      { id: 'tick:on', label: 'Ticked', test: isOn },
      { id: 'tick:off', label: 'Not ticked', test: (row) => !isOn(row) }
    ] },
    { id: 'band', title: 'Score band', options: [
      ...BANDS.map((band) => ({ id: `band:${band.id}`, label: band.label, band: band.id, test: (row) => row.band === band.id })),
      { id: `band:${PENDING_BAND}`, label: 'Still to mark', band: PENDING_BAND, test: (row) => row.band === PENDING_BAND }
    ] },
    ...groups
  ];
  // The ranges as the charts read them: an open end is no limit, a backwards one no filter.
  const marksSpan = marks.from === null && marks.to === null ? null
    : spanOf({ from: marks.from ?? 0, to: marks.to ?? (marks.unit === 'marks' ? Infinity : 100) });
  const rankSpan = rank.from === null && rank.to === null ? null : spanOf({ from: rank.from ?? 1, to: rank.to ?? Infinity });
  const inRanges = (row) => (!marksSpan || (row.counted && (() => {
    const value = marks.unit === 'marks' ? row.secured : row.percent;
    return value >= marksSpan.from - 1e-9 && value <= marksSpan.to + 1e-9;
  })())) && (!rankSpan || (row.rank !== null && row.rank >= rankSpan.from && row.rank <= rankSpan.to));
  const searched = rows.filter((row) => studentMatches(row.student, query) && inRanges(row));
  const counts = optionCounts(searched, pickGroups);
  const found = applyFilters(searched, pickGroups, picked);
  const order = PICK_ORDER[sort] || byName;
  // The ticked first, always; each part in the order chosen.
  const tickedRows = found.filter(isOn).sort(order);
  const restRows = found.filter((row) => !isOn(row)).sort(order);
  const foundIds = found.map((row) => String(row.student.id));
  const filterCount = picked.length + (marksSpan ? 1 : 0) + (rankSpan ? 1 : 0);
  const narrowed = query.trim() !== '' || filterCount > 0;
  const summary = ticked === every ? 'All students' : ticked === 0 ? 'No students' : `${ticked} of ${every} students`;
  const toggle = (id) => onChange(out.has(id) ? excluded.filter((entry) => entry !== id) : [...excluded, id]);
  const togglePick = (id) => setPicked((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const row = (entry) => {
    const id = String(entry.student.id);
    const on = isOn(entry);
    return (
      <label key={id} className={`filter-option an-sp-row${on ? ' is-on' : ''}`}>
        <input type="checkbox" name="analysis-student" value={id} checked={on} onChange={() => toggle(id)}/>
        <span className="filter-box" aria-hidden="true">{on && <Check size={13} strokeWidth={3.2}/>}</span>
        <span className="person-avatar" aria-hidden="true">{initialsOf(entry.student.name)}</span>
        <span className="an-sp-who">
          <span className="an-sp-name" title={entry.student.name}>{entry.student.name || 'Student'}</span>
          {entry.student.sapId && <span className="an-sp-id">{entry.student.sapId}</span>}
        </span>
        <span className="an-sp-marks">{entry.inSelection ? `${marksText(entry.secured)}/${marksText(entry.max)}` : '—'}</span>
        <span className="an-sp-mark">
          {entry.band && <i style={{ background: BAND_COLOURS[entry.band] }} aria-hidden="true"/>}{markOf(entry)}
        </span>
        <span className="an-sp-rank">{entry.rank ? `#${entry.rank}` : '—'}</span>
        <span className="an-sp-time">{minutes(entry.student.seconds)}</span>
        <span className="an-sp-flags"><Flags flags={entry.student.flags || {}}/></span>
      </label>
    );
  };
  // Headed only when both parts are there: a list of only the ticked needs no heading.
  const headed = tickedRows.length > 0 && restRows.length > 0;
  const head = (column) => {
    if (!column.sorts) return <span key={column.id} className={`an-sp-col is-${column.id}`}>{column.label}</span>;
    const on = column.sorts.includes(sort);
    const next = on ? column.sorts[(column.sorts.indexOf(sort) + 1) % column.sorts.length] : column.sorts[0];
    const way = on ? (sort.endsWith('desc') ? 'descending' : 'ascending') : undefined;
    return (
      <button key={column.id} type="button" className={`an-sp-col is-${column.id}${on ? ' is-on' : ''}`} aria-sort={way} onClick={() => setSort(next)}
        data-tip={`Sort by ${column.label.toLowerCase()}`}>
        {column.label}{on && <span aria-hidden="true">{sort.endsWith('desc') ? ' ↓' : ' ↑'}</span>}
      </button>
    );
  };
  return (
    <div className="filter-menu an-spicker" ref={holder}>
      <button type="button" className={`button button-secondary filter-trigger${ticked !== every ? ' is-active' : ''}${open ? ' is-open' : ''}`}
        aria-expanded={open} aria-haspopup="dialog" aria-label={`Students: ${summary}`} title={`Students: ${summary}`} onClick={() => setOpen((value) => !value)}>
        <Users size={16} aria-hidden="true"/>
        <span className="filter-trigger-label toolbar-text">{summary}</span>
        <ChevronDown className="toolbar-chevron" size={15} strokeWidth={2.5} aria-hidden="true"/>
        {/* Shown only when the button is down to its icon: some are unticked. */}
        {ticked !== every && <span className="filter-trigger-badge" aria-hidden="true">{ticked}</span>}
      </button>
      {open && createPortal(<>
        {isDialog && <div className="filter-backdrop" data-panel-backdrop="" aria-hidden="true" onClick={() => setOpen(false)}/>}
        <div ref={panel} className={`filter-panel an-qpanel an-spanel${isDialog ? ' is-dialog' : ''}${filtering ? ' is-filtering' : ''}`} role="dialog" aria-label="Students" style={style}>
          <div className="filter-panel-head">
            <strong>Students</strong>
            <span>{ticked} of {every} ticked{narrowed ? ` · ${found.length} shown` : ''}</span>
            <button type="button" className="filter-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}><X size={17} aria-hidden="true"/></button>
          </div>
          <div className="an-sp-bar">
            <label className="search-field an-panel-search">
              <Search size={15} aria-hidden="true"/>
              <input className="text-input" type="search" name="analysis-pick-students" placeholder="Find: name or SAP ID (part of it)" value={query}
                onChange={(event) => setQuery(event.target.value)} aria-label="Find students"/>
            </label>
            <ChoiceMenu label="Sort" value={sort} groups={PICK_SORTS} onChange={setSort}/>
            {/* A phone: the filters are a view of their own. */}
            <button type="button" className={`an-sp-filter-toggle${filterCount ? ' is-active' : ''}`} aria-pressed={filtering} onClick={() => setFiltering((value) => !value)}>
              <ListFilter size={16} aria-hidden="true"/>Filters{filterCount > 0 && <span className="an-sp-filter-count">{filterCount}</span>}
            </button>
          </div>
          <div className="an-sp-body">
            <aside className="an-sp-filters" aria-label="Filter the students">
              <div className="an-sp-filters-head">
                <strong>Filter</strong>
                <button type="button" className="an-sp-reset" disabled={!filterCount} onClick={resetFilters}>Reset</button>
              </div>
              <RangesFilter marks={marks} setMarks={setMarks} rank={rank} setRank={setRank} rows={rows} classFigures={classFigures}/>
              {pickGroups.map((group) => (
                <fieldset key={group.id} className="filter-group">
                  <legend>{group.title}</legend>
                  {group.options.map((option) => {
                    const on = picked.includes(option.id);
                    const look = PICK_ICONS[option.id];
                    return (
                      <label key={option.id} className={`filter-option${on ? ' is-on' : ''}`}>
                        <input type="checkbox" name="analysis-pick-filter" value={option.id} checked={on} onChange={() => togglePick(option.id)}/>
                        <span className="filter-box" aria-hidden="true">{on && <Check size={13} strokeWidth={3.2}/>}</span>
                        {option.band ? <i className="an-sp-dot" style={{ background: BAND_COLOURS[option.band] }} aria-hidden="true"/>
                          : look && <look.icon className={`filter-icon tone-${look.tone || 'muted'}`} size={16} aria-hidden="true"/>}
                        <span className="filter-label" title={option.label}>{option.label}</span>
                        <span className="filter-count">{counts[option.id]}</span>
                      </label>
                    );
                  })}
                </fieldset>
              ))}
              <button type="button" className="button button-primary button-small an-sp-show" onClick={() => setFiltering(false)}>
                Show {plural(found.length, 'student')}
              </button>
            </aside>
            <section className="an-sp-main" aria-label="Students to count">
              <div className="an-qpanel-quick an-sp-picks" role="group" aria-label="Quick picks">
                {narrowed ? <>
                  <button type="button" disabled={!found.length || found.every(isOn)}
                    onClick={() => { const drop = new Set(foundIds); onChange(excluded.filter((id) => !drop.has(id))); }}>Tick {found.length} shown</button>
                  <button type="button" disabled={!found.some(isOn)} onClick={() => onChange([...new Set([...excluded, ...foundIds])])}>Untick shown</button>
                </> : <>
                  <button type="button" disabled={ticked === every} onClick={() => onChange([])}>All</button>
                  <button type="button" disabled={ticked === 0} onClick={() => onChange(rows.map((entry) => String(entry.student.id)))}>None</button>
                </>}
              </div>
              <div className="an-sp-cols">
                <span className="an-sp-col is-pad" aria-hidden="true"/>
                {PICK_COLUMNS.map(head)}
              </div>
              <div className="an-qpanel-body an-sp-list">
                {!found.length && <div className="an-panel-empty">
                  <p>{query.trim() ? `No student matches “${query.trim()}”${filterCount ? ' with these filters' : ''}.` : 'No student matches these filters.'}</p>
                  {filterCount > 0 && <button type="button" className="an-shown-clear" onClick={resetFilters}>Reset filters</button>}
                </div>}
                {headed && <p className="an-sp-group">Ticked · {tickedRows.length}</p>}
                {tickedRows.map(row)}
                {headed && <p className="an-sp-group">Not ticked · {restRows.length}</p>}
                {restRows.map(row)}
              </div>
            </section>
          </div>
          <div className="filter-panel-foot">
            <button type="button" className="button button-primary button-small" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      </>, document.body)}
    </div>
  );
}

/** A typed number, or null for an empty box (that end left open). */
const typed = (text) => (String(text).trim() === '' ? null : Number(text));

/**
 * One from-to row of the Ranges block: two boxes, either left empty for an
 * open end, and Min and Max to fill an end with the lowest or highest there
 * is - full marks, the last rank - without having to know it. Whatever is
 * typed is used as it is; under it, how many students it takes.
 */
function SpanRow({ title, suffix, lowest, highest, step, span, setSpan, countIn, noun, extra = null }) {
  const [from, setFrom] = useState(span.from === null ? '' : String(span.from));
  const [to, setTo] = useState(span.to === null ? '' : String(span.to));
  // A Clear or Reset from outside shows in the boxes at once, before the next paint.
  useLayoutEffect(() => { setFrom(span.from === null ? '' : String(span.from)); setTo(span.to === null ? '' : String(span.to)); }, [span.from, span.to]);
  const low = typed(from);
  const high = typed(to);
  const valid = (low === null || Number.isFinite(low)) && (high === null || Number.isFinite(high))
    && (low === null || high === null || low <= high) && (low === null || low >= 0);
  const open = low === null && high === null;
  // Whatever is typed is kept; a range that makes no sense (backwards, say) filters nothing until it does.
  const commit = (nextFrom, nextTo) => {
    const a = typed(nextFrom);
    const b = typed(nextTo);
    if ((a === null || Number.isFinite(a)) && (b === null || Number.isFinite(b))) setSpan({ ...span, from: a, to: b });
  };
  const count = valid ? countIn(low ?? lowest, high ?? highest) : null;
  const end = (which) => {
    const isFrom = which === 'from';
    const value = isFrom ? from : to;
    const fill = String(isFrom ? lowest : highest);
    return (
      <div className="an-span-end">
        <input className="text-input" type="number" name={`range-${title.toLowerCase()}-${isFrom ? 'from' : 'to'}`} inputMode="decimal" step={step} min="0" value={value} placeholder={isFrom ? 'From' : 'To'}
          aria-label={`${title} ${isFrom ? 'from' : 'to'}${suffix ? ` (${suffix})` : ''}`}
          onChange={(event) => { if (isFrom) { setFrom(event.target.value); commit(event.target.value, to); } else { setTo(event.target.value); commit(from, event.target.value); } }}/>
        <button type="button" className="an-span-fill" onClick={() => { if (isFrom) { setFrom(fill); commit(fill, to); } else { setTo(fill); commit(from, fill); } }}
          aria-label={`${title} ${isFrom ? 'from the lowest' : 'to the highest'} (${fill}${suffix})`} data-tip={`${isFrom ? 'Lowest' : 'Highest'}: ${fill}${suffix}`}>
          {isFrom ? 'Min' : 'Max'}
        </button>
      </div>
    );
  };
  return (
    <div className="an-span">
      <div className="an-span-head">
        <span className="an-span-title">{title}</span>
        {extra}
        {!open && <button type="button" className="an-span-fill an-span-clear" onClick={() => setSpan({ ...span, from: null, to: null })}>Clear</button>}
      </div>
      <div className="an-span-row">
        {end('from')}
        <span className="an-span-to" aria-hidden="true">–</span>
        {end('to')}
        {suffix && <b className="an-span-unit">{suffix}</b>}
      </div>
      <p className={`an-range-count${valid ? '' : ' is-wrong'}`} aria-live="polite">
        {!valid ? 'From must be 0 or more, and no more than To.'
          : open ? 'Any'
            : <><strong>{count.within}</strong> of {plural(count.of, noun)}</>}
      </p>
    </div>
  );
}

/**
 * Ranges, at the top of Sort & filter: marks - in marks or as a % of the
 * ticked questions - and rank. Fully marked papers only: one still to mark
 * has no final mark or rank yet ("Still to mark" under Marking finds those).
 */
function RangesFilter({ marks, setMarks, rank, setRank, rows, classFigures }) {
  const marked = rows.filter((row) => row.counted);
  const percentUnit = marks.unit !== 'marks';
  const fullMarks = classFigures.maxMarks || 0;
  return (
    <fieldset className="an-range">
      <legend>Ranges</legend>
      <SpanRow
        key={marks.unit}
        title="Marks" suffix={percentUnit ? '%' : ''} lowest={0} highest={percentUnit ? 100 : fullMarks} step="any" span={marks} setSpan={setMarks} noun="paper"
        countIn={(low, high) => ({ of: marked.length, within: marked.filter((row) => { const value = percentUnit ? row.percent : row.secured; return value >= low - 1e-9 && value <= high + 1e-9; }).length })}
        extra={(
          <div className="an-unit" role="radiogroup" aria-label="Marks in">
            {[{ id: 'marks', label: 'Marks' }, { id: 'percent', label: '%' }].map((option) => (
              <button key={option.id} type="button" role="radio" aria-checked={marks.unit === option.id} className={marks.unit === option.id ? 'is-on' : undefined}
                onClick={() => { if (marks.unit !== option.id) setMarks({ unit: option.id, from: null, to: null }); }}>{option.label}</button>
            ))}
          </div>
        )}
      />
      <SpanRow
        title="Rank" suffix="" lowest={1} highest={classFigures.lastRank || 1} step="1" span={rank} setSpan={setRank} noun="student"
        countIn={(low, high) => ({ of: marked.length, within: marked.filter((row) => row.rank !== null && row.rank >= low && row.rank <= high).length })}
      />
    </fieldset>
  );
}

const CELL_RESULT = { O: 'Right', P: 'Part marks', W: 'Wrong', B: 'Left blank' };
const CELL_TONE = { O: 'ok', P: 'warn', W: 'danger', Q: 'warn' };
/** One answer in the rank list: its marks, coloured by how it went (? not marked yet, – blank); its question and the result on hover. */
/**
 * One answer's tile. A click opens that very answer in the marking window -
 * to mark one still to mark (?), or to see or change any other.
 */
function Cell({ cell, question, onOpen }) {
  const result = cell.state === '.' ? 'Not on their paper' : cell.state === 'Q' ? 'Not marked yet · click to mark'
    : `${CELL_RESULT[cell.state]} · ${marksText(cell.marks)} of ${marksText(question.worth)}`;
  const tip = `${questionName(question)}\n${result}`;
  if (cell.state === '.') return <td className="an-cell is-none" data-tip={tip}/>;
  const text = cell.state === 'Q' ? '?' : cell.state === 'B' ? '–' : marksText(cell.marks);
  return (
    <td className={`an-cell is-${cell.state}`} data-tip={tip} data-tip-tone={CELL_TONE[cell.state]}>
      <button type="button" className="an-cell-open" onClick={onOpen}>
        {text}<span className="sr-only">{` - Q${question.number}, ${cell.state === 'Q' ? 'not marked yet: mark it' : `${CELL_RESULT[cell.state]}: open it`}`}</span>
      </button>
    </td>
  );
}

/** What they did while writing, a line each - the Flags button's tip. */
const flagLines = (flags) => [
  flags.left > 0 && `Left the page ${plural(flags.left, 'time')}`,
  flags.locked > 0 && `Locked ${plural(flags.locked, 'time')}`,
  flags.copyPaste > 0 && `Tried to copy or paste ${plural(flags.copyPaste, 'time')}`
].filter(Boolean);

function Flags({ flags }) {
  const items = [
    flags.left > 0 && { key: 'left', icon: LogOut, count: flags.left, tip: `Left the page ${plural(flags.left, 'time')}` },
    flags.locked > 0 && { key: 'locked', icon: Lock, count: flags.locked, tip: `Locked ${plural(flags.locked, 'time')}` },
    flags.copyPaste > 0 && { key: 'copy', icon: ClipboardPaste, count: flags.copyPaste, tip: `Tried to copy or paste ${plural(flags.copyPaste, 'time')}` }
  ].filter(Boolean);
  if (!items.length) return <span className="an-flags-none">—</span>;
  return (
    <span className="an-flags">
      {items.map((item) => <span key={item.key} className={`an-flag is-${item.key}`}><item.icon size={13} aria-hidden="true"/>{item.count}</span>)}
    </span>
  );
}

/** The answer tiles' colours, in words - inline when the list has room, behind Key when it has not. */
const CELL_KEY = [
  { state: 'O', label: 'Right', meaning: 'Full marks for the answer' },
  { state: 'P', label: 'Part marks', meaning: 'Some of its marks' },
  { state: 'W', label: 'Wrong', meaning: 'No marks' },
  { state: 'B', label: 'Blank', meaning: 'Left unanswered - counts as 0' },
  { state: 'Q', label: 'Not marked yet', meaning: 'A short answer waiting for your marks' },
  { state: 'none', label: 'Not on their paper', meaning: 'This question was not in their draw' }
];

/**
 * The key as one button, for a list too narrow to show it beside its title
 * (a phone, a small window): the colours, the badges and how ranks are
 * given, in a window of their own.
 */
function KeyButton({ summary }) {
  const [open, setOpen] = useState(false);
  const { holder, panel, style, isDialog } = useFloatingPanel(open, setOpen, 'right', { dialog: true });
  return (
    <div className="an-key-holder" ref={holder}>
      <button type="button" className="an-key-button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}>
        <Info size={15} aria-hidden="true"/>Key
      </button>
      {open && createPortal(<>
        {isDialog && <div className="filter-backdrop" data-panel-backdrop="" aria-hidden="true" onClick={() => setOpen(false)}/>}
        <div ref={panel} className={`filter-panel an-keypanel cols-1${isDialog ? ' is-dialog' : ''}`} role="dialog" aria-label="How to read the rank list" style={style}>
          <div className="filter-panel-head">
            <strong>How to read the list</strong>
            <button type="button" className="filter-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}><X size={17} aria-hidden="true"/></button>
          </div>
          <div className="an-keypanel-body">
            <p className="an-keypanel-summary">{summary}</p>
            <h3>Each answer</h3>
            <ul className="an-keylist">
              {CELL_KEY.map((entry) => (
                <li key={entry.state}><i className={`is-${entry.state}`} aria-hidden="true"/><b>{entry.label}</b><span>{entry.meaning}</span></li>
              ))}
            </ul>
            <h3>Ranks and marks</h3>
            <ul className="an-keylist is-marks">
              <li><span className="an-rank-no is-top is-1" aria-hidden="true">1</span><b>Top three</b><span>Gold, silver and bronze</span></li>
              <li><span className="an-rank-wait" aria-hidden="true">—</span><b>Not ranked</b><span>Until every answer is marked - and never on 0 marks</span></li>
              <li><em aria-hidden="true">+6?</em><b>Still to come</b><span>The most its unmarked answers can add</span></li>
            </ul>
          </div>
          <div className="filter-panel-foot">
            <button type="button" className="button button-primary button-small" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      </>, document.body)}
    </div>
  );
}

/**
 * One student at a glance, for a list too narrow to show their marks and
 * answers (a phone, a small window): their rank, marks and time, how many
 * answers went each way, and every question on their paper as a tile - with
 * the way on to their paper, to mark it, and to their activity log.
 */
function StudentCard({ row, questions, columns, onClose, onReview, onLog }) {
  const cells = columns.map((column) => ({ column, question: questions[column], ...cellOf(row.student, column, questions) }))
    .filter((cell) => cell.state !== '.');
  const counts = Object.fromEntries(['O', 'P', 'W', 'B', 'Q'].map((state) => [state, cells.filter((cell) => cell.state === state).length]));
  const { flags } = row.student;
  const flagWords = [
    flags.left > 0 && `left the page ${plural(flags.left, 'time')}`,
    flags.locked > 0 && `locked ${plural(flags.locked, 'time')}`,
    flags.copyPaste > 0 && `tried to copy or paste ${plural(flags.copyPaste, 'time')}`
  ].filter(Boolean);
  return (
    <Modal label={`${row.student.name}: marks and answers`} onClose={onClose} className="an-student-sheet">
      <header className="an-student-head">
        {row.rank ? <span className={`an-rank-no${row.rank <= 3 ? ` is-top is-${row.rank}` : ''}`}>{row.rank}</span>
          : <span className="an-rank-wait" title={row.counted ? 'No rank on 0 marks' : 'Not ranked until every answer is marked'}>—</span>}
        <div>
          <h2>{row.student.name}</h2>
          <p>{[row.student.sapId, row.rank ? `Rank ${row.rank}` : 'Not ranked yet', `${minutes(row.student.seconds)} taken`].filter(Boolean).join(' · ')}</p>
        </div>
      </header>
      <div className="an-student-score">
        <strong>{row.inSelection ? marksText(row.secured) : '—'}<small>/{marksText(row.max)}</small></strong>
        <span className="an-student-pct">{percentText(row.percent)}</span>
        {row.pendingMax > 0 && <em>+ up to {marksText(row.pendingMax)} still to mark</em>}
      </div>
      <ul className="an-student-counts" aria-label="Answers">
        {CELL_KEY.filter((entry) => entry.state !== 'none').map((entry) => (
          <li key={entry.state} className={`is-${entry.state}${counts[entry.state] ? '' : ' is-zero'}`}><b>{counts[entry.state]}</b>{entry.label}</li>
        ))}
      </ul>
      <h3 className="an-student-title">Question by question</h3>
      <div className="an-student-grid">
        {cells.map((cell) => (
          <button key={cell.column} type="button" className={`an-student-tile is-${cell.state}`} onClick={() => { onClose(); onReview(row.student.id, cell.question.id); }}
            title={`Q${cell.question.number}: ${STATE_NAMES[cell.state]} - ${cell.question.prompt || 'Picture question'}`}>
            <b>Q{cell.question.number}</b>
            <small>{cell.state === 'Q' ? '?' : cell.state === 'B' ? '–' : `${marksText(cell.marks)}/${marksText(cell.question.worth)}`}</small>
            <span className="sr-only">{`, ${STATE_NAMES[cell.state]}: ${cell.state === 'Q' ? 'mark it' : 'open it'}`}</span>
          </button>
        ))}
      </div>
      {flagWords.length > 0 && <p className="an-student-flags"><LogOut size={14} aria-hidden="true"/>While writing: {flagWords.join(', ')}</p>}
      <div className="an-student-actions">
        <button type="button" className="button button-secondary" onClick={onClose}>Close</button>
        <button type="button" className="button button-secondary" onClick={() => { onClose(); onLog(row.student.id, { sapId: row.student.sapId, name: row.student.name }); }}>
          <History size={16} aria-hidden="true"/>Log
        </button>
        <button type="button" className="button button-primary" onClick={() => { onClose(); onReview(row.student.id); }}>
          <PenLine size={16} aria-hidden="true"/>Open the paper to mark
        </button>
      </div>
    </Modal>
  );
}

const ROW = 34;
/** An answer tile's narrowest and widest: with room to spare it grows towards the widest, and Flags keeps FLAGS_ROOM. */
const TILE = 34;
const TILE_MOST = 46;
const FLAGS_ROOM = 170;
/** Over this many rows the list draws only those in view (and a few either side). */
const WINDOW_FROM = 150;

function RankList({ view, questions, sort, setSort, onReview, onLog, summary, total }) {
  const scroller = useRef(null);
  const [card, setCard] = useState(null);
  const cardRow = card ? view.rows.find((row) => row.student.id === card) : null;
  const [frame, setFrame] = useState({ top: 0, height: 600 });
  useEffect(() => {
    const element = scroller.current;
    if (!element) return undefined;
    const measure = () => setFrame({ top: element.scrollTop, height: element.clientHeight });
    measure();
    element.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    return () => { element.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, []);
  // A wide window and few questions: the tiles grow into the room (easier to read and to click)
  // rather than leaving it all to Flags. Flags takes whatever is left, so its width says how much there is.
  const [tile, setTile] = useState(TILE);
  const count = view.columns.length;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !count) return undefined;
    const fit = () => {
      const flags = element.querySelector('thead th.an-col-flags');
      if (!flags || !flags.offsetWidth) { setTile(TILE); return; }
      setTile((current) => {
        const spare = flags.offsetWidth - FLAGS_ROOM + count * (current - TILE);
        return Math.max(TILE, Math.min(TILE_MOST, TILE + Math.floor(spare / count)));
      });
    };
    fit();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [count]);
  const rows = view.shown;
  const windowed = rows.length > WINDOW_FROM;
  const first = windowed ? Math.max(0, Math.floor(frame.top / ROW) - 10) : 0;
  const last = windowed ? Math.min(rows.length, Math.ceil((frame.top + frame.height) / ROW) + 10) : rows.length;
  const [sortField, sortDir] = sort.split('-');
  const header = (field, label, extra = '', firstWay = 'asc', tip = null) => {
    const on = sortField === field;
    const next = () => setSort(`${field}-${on ? (sortDir === 'asc' ? 'desc' : 'asc') : firstWay}`);
    return (
      <th key={field} className={`${extra}${on ? ' is-sorted' : ''}`} aria-sort={on ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={next} data-tip={tip?.text} data-tip-tone={tip?.tone || undefined}>{label}{on ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}</button>
      </th>
    );
  };
  const columnCount = 7 + view.columns.length;
  return (
    <section className="an-sheet" aria-label="Rank list">
      <header className="an-sheet-head">
        <h2>Rank list</h2>
        <p>{summary}</p>
        <div className="an-key" aria-label="Key">
          {CELL_KEY.map((entry) => <span key={entry.state} className={`is-${entry.state}`}><i/>{entry.label}</span>)}
        </div>
        <KeyButton summary={summary}/>
      </header>
      <div className="an-table" ref={scroller} style={{ '--tile': `${tile}px` }}>
        <table>
          <thead>
            <tr>
              {header('rank', 'Rank', 'an-sticky an-col-rank')}
              {header('name', 'Student', 'an-sticky an-col-name')}
              {header('total', 'Marks', 'an-sticky an-col-total', 'desc')}
              <th className="an-sticky an-col-pct">%</th>
              {view.columns.map((column) => header(`q${column}`, `Q${questions[column].number}`, 'an-col-q', 'desc',
                { text: questionTip(view.questions[column]), tone: questionTone(view.questions[column]) }))}
              {header('time', 'Time', 'an-col-time')}
              <th className="an-col-flags">Flags</th>
              <th className="an-col-more"><span className="sr-only">Marks and answers</span></th>
            </tr>
          </thead>
          <tbody>
            {windowed && first > 0 && <tr className="an-spacer" style={{ height: first * ROW }}><td colSpan={columnCount}/></tr>}
            {rows.slice(first, last).map((row) => (
              <tr key={row.student.id} className={row.counted ? undefined : 'is-unranked'}>
                <td className="an-sticky an-col-rank">
                  {row.rank ? <span className={`an-rank-no${row.rank <= 3 ? ` is-top is-${row.rank}` : ''}`}>{row.rank}</span>
                    : <span className="an-rank-wait" data-tip={row.counted ? 'No rank on 0 marks' : 'Not ranked until every answer is marked'}>—</span>}
                </td>
                <td className="an-sticky an-col-name">
                  <button type="button" className="an-name" onClick={() => onReview(row.student.id)} title={`${row.student.name}${row.student.sapId ? ` · ${row.student.sapId}` : ''} - open the paper`}>
                    {row.student.name}
                  </button>
                </td>
                <td className="an-sticky an-col-total">
                  {row.inSelection ? <>{marksText(row.secured)}<small>/{marksText(row.max)}</small>{row.pendingMax ? <em title={`Up to ${marksText(row.pendingMax)} more once marked`}> +{marksText(row.pendingMax)}?</em> : null}</> : '—'}
                </td>
                <td className="an-sticky an-col-pct">
                  {row.percent === null ? '—' : (
                    <span className="an-pct"><b>{percentText(row.percent)}</b><span className="an-pct-track"><i style={{ width: `${Math.min(100, row.percent)}%` }}/></span></span>
                  )}
                </td>
                {view.columns.map((column) => (
                  <Cell key={column} cell={cellOf(row.student, column, questions)} question={questions[column]} onOpen={() => onReview(row.student.id, questions[column].id)}/>
                ))}
                <td className="an-col-time">{minutes(row.student.seconds)}</td>
                <td className="an-col-flags">
                  {/* Their activity log - the Students tab's Log - with the way on to their answers. */}
                  <button type="button" className="an-flags-button" onClick={() => onLog(row.student.id, { sapId: row.student.sapId, name: row.student.name })}
                    data-tip={[...flagLines(row.student.flags), 'Open their activity log'].join('\n')} data-tip-tone={flagLines(row.student.flags).length ? 'warn' : undefined}>
                    <Flags flags={row.student.flags}/>
                    <span className="sr-only">{` - open ${row.student.name}'s activity log`}</span>
                  </button>
                </td>
                <td className="an-col-more">
                  <button type="button" className="an-row-card" onClick={() => setCard(row.student.id)} aria-label={`${row.student.name}: marks and answers`} data-tip="Marks and answers">
                    <ChevronRight size={17} aria-hidden="true"/>
                  </button>
                </td>
              </tr>
            ))}
            {windowed && last < rows.length && <tr className="an-spacer" style={{ height: (rows.length - last) * ROW }}><td colSpan={columnCount}/></tr>}
          </tbody>
        </table>
        {!rows.length && <p className="an-empty">{total ? 'Nobody here matches: the search, the students ticked or a filter leaves them out. Clear all shows everyone.' : 'No papers yet.'}</p>}
      </div>
      {/* On <body>: the list is a size container, which would hold a full-screen window inside it. */}
      {cardRow && createPortal(<StudentCard row={cardRow} questions={questions} columns={view.columns} onClose={() => setCard(null)} onReview={onReview} onLog={onLog}/>, document.body)}
    </section>
  );
}

/** The list as it stands - filters, ticked questions and order - as a CSV file. */
function exportCsv(code, view, questions) {
  // A name typed to look like a formula (= + - @) stays text when the file opens in Excel.
  const quote = (value) => {
    const text = String(value ?? '');
    const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const head = ['Rank', 'Name', 'SAP ID', 'Marks', 'Up to (to mark)', 'Out of', 'Percent', 'Time (min)', 'Left the page', 'Locked', 'Copy or paste',
    ...view.columns.map((column) => `Q${questions[column].number}`)];
  const lines = view.shown.map((row) => [
    row.rank ?? '', row.student.name, row.student.sapId ?? '', row.inSelection ? row.secured : '', row.pendingMax || '', row.max || '',
    row.percent === null ? '' : Math.round(row.percent * 10) / 10, row.student.seconds === null ? '' : Math.round(row.student.seconds / 60),
    row.student.flags.left, row.student.flags.locked, row.student.flags.copyPaste,
    ...view.columns.map((column) => {
      const cell = cellOf(row.student, column, questions);
      return cell.state === 'Q' ? 'to mark' : cell.state === 'B' ? 'blank' : cell.state === '.' ? '' : cell.marks;
    })
  ]);
  const blob = new Blob([[head, ...lines].map((line) => line.map(quote).join(',')).join('\r\n')], { type: 'text/csv' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${code}-analysis.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* ------------------------------------------------------------------ the tab */

/**
 * Beside the code in the page's header: an (i) that shows the test's details on
 * a click - when it was held, how long, its marks, its papers, how many are
 * shown, how far marking has got - and, to its right, just the date it was held.
 */
function HeaderLine({ items, date }) {
  return <span className="dash-meta-box">
    <InfoTip label="About this test"><span className="info-tip-list">{items.map((item) => <span key={item}>{item}</span>)}</span></InfoTip>
    {date && <span className="dash-meta-date">{date}</span>}
  </span>;
}

function AnalysisView({ test, matrix, onReview, onLog, answerFilter, onAnswerFilterChange, onMatching, headerLine = null }) {
  const { questions } = matrix;
  const answers = useAnswerFilters({ code: test.code, questions, students: matrix.students, revision: matrix.serverTime, raw: answerFilter, onChange: onAnswerFilterChange });
  const answerReady = !answers.result.active || answers.result.status === 'ready';
  const [choices, setChoices] = useState(() => initialChoices(questions));
  // The Rank list's search (find a student) and the Questions view's (find a question): each only in its own view.
  const [search, setSearch] = useState('');
  const [questionSearch, setQuestionSearch] = useState('');
  // Answer analysis's own: who in its list of students, found by name or SAP ID.
  const [answerSearch, setAnswerSearch] = useState('');
  const [ticked, setTicked] = useState([]);
  const [marks, setMarks] = useState({ unit: 'marks', from: null, to: null });
  const [rank, setRank] = useState({ from: null, to: null });
  const [listSort, setListSort] = useState('rank-asc');
  const [chartSort, setChartSort] = useState('number-asc');
  const [onBars, setOnBars] = useState('count');
  const [lines, setLines] = useState(true);
  // Who is unticked in the Students picker (their ids): everyone else counts. And the bars and score bands that
  // ticked them, while the ticks are just theirs: [{ key, kind: 'bar' | 'band', label, ids, bin | id }].
  const [excluded, setExcluded] = useState([]);
  const [picks, setPicks] = useState([]);
  const [questionColumn, setQuestionColumn] = useState(null);
  // The marks chart's width, measured: never more bars than it has room to press.
  const [plotWidth, setPlotWidth] = useState(0);
  const maxBars = plotWidth ? Math.max(1, Math.floor(plotWidth / MIN_BAR_PX)) : null;
  const { view: mode, selected, bins } = choices;
  const answerMode = mode === 'answers';
  // Feedback has no students to search, filter or rank: the toolbar keeps only the switch.
  const feedbackMode = mode === 'feedback';
  const studentTools = !answerMode && !feedbackMode;
  const set = (patch) => setChoices((current) => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }));
  const filters = useMemo(() => ({
    search: mode === 'list' ? search : '',
    excluded: answerMode ? [] : excluded,
    studentIds: answers.result.active ? answers.result.ids || [] : null,
    // Marks in %: an open end is 0 or 100. In marks, or a rank: an open end has no limit.
    range: answerMode || marks.unit === 'marks' ? null : { from: marks.from ?? 0, to: marks.to ?? 100 },
    marksRange: !answerMode && marks.unit === 'marks' && (marks.from !== null || marks.to !== null) ? { from: marks.from ?? 0, to: marks.to ?? Infinity } : null,
    rankRange: !answerMode && (rank.from !== null || rank.to !== null) ? { from: rank.from ?? 1, to: rank.to ?? Infinity } : null,
    average: answerMode ? [] : ticked.filter((id) => id.startsWith('avg:')).map((id) => id.slice(4)),
    median: answerMode ? [] : ticked.filter((id) => id.startsWith('med:')).map((id) => id.slice(4)),
    marking: answerMode ? [] : ticked.filter((id) => id.startsWith('mark:')).map((id) => id.slice(5)),
    flags: answerMode ? [] : ticked.filter((id) => id.startsWith('flag:')).map((id) => id.slice(5))
  }), [mode, search, excluded, ticked, marks, rank, answers.result.active, answers.result.ids, answerMode]);
  const sortKey = useMemo(() => listSortOf(listSort), [listSort]);
  const view = useMemo(() => compute(matrix, { selected, bins, byMarks: true, maxBars, filters, sort: sortKey }), [matrix, selected, bins, maxBars, filters, sortKey]);
  // Other bars: the students ticked stay, but no longer as "that bar".
  const setBins = (value) => { set({ bins: value }); setPicks([]); };
  const everyId = useMemo(() => matrix.students.map((student) => String(student.id)), [matrix.students]);
  const clearTicks = () => { setExcluded([]); setPicks([]); };
  // Ticked by hand in the Students picker: the bars and bands no longer say who.
  const setTicks = (next) => { setExcluded(next); setPicks([]); };
  /**
   * A bar or a score band pressed: just its students ticked, the rest unticked; pressed again, everyone again.
   * With Ctrl/Cmd (`add`), once some are unticked: its students ticked as well - or, picked already, taken away.
   */
  const choose = (pick, add) => {
    const already = picks.some((entry) => entry.key === pick.key);
    const only = (list) => {
      const inside = new Set(list.flatMap((entry) => entry.ids));
      setExcluded(everyId.filter((id) => !inside.has(id)));
      setPicks(list);
    };
    if (add && excluded.length) {
      // Added to ticks made by hand: they stay the teacher's own.
      if (!picks.length) { const inside = new Set(pick.ids); setExcluded(excluded.filter((id) => !inside.has(id))); return; }
      const next = already ? picks.filter((entry) => entry.key !== pick.key) : [...picks, pick];
      if (next.length) only(next); else clearTicks();
      return;
    }
    if (already && picks.length === 1) { clearTicks(); return; }
    only([pick]);
  };
  const idsOf = (fits) => view.rows.filter(fits).map((row) => String(row.student.id));
  const pickBand = (id, add) => choose({
    key: `band:${id}`, kind: 'band', id, ids: idsOf((row) => row.band === id),
    label: id === PENDING_BAND ? 'Still to mark' : `Score band ${BANDS.find((band) => band.id === id)?.label ?? ''}`
  }, add);
  const pickBar = (bin, add) => {
    const full = marksText(view.histogram.fullMarks ?? view.classFigures.maxMarks);
    const bar = { unit: bin.unit, from: bin.from, to: bin.to, last: bin.last };
    choose({
      key: `bar:${bin.unit}:${bin.from}:${bin.to}:${bin.last}`, kind: 'bar', bin: bar, ids: idsOf((row) => inBar(row, bar)),
      label: bin.unit !== 'marks' ? `Marks ${barWords(bin)}` : `Marks ${view.histogram.fractions && !bin.last ? `${bin.from} to under ${bin.to}` : barMarks(bin)} of ${full}`
    }, add);
  };
  // Other questions ticked: the bars and bands are worked out afresh, so the ticks are no longer "that bar".
  useEffect(() => { setPicks([]); }, [selected]);

  // The choices in the address, so a reload or a shared link opens the same view; gone again on leaving the tab.
  useEffect(() => {
    const url = new URL(window.location.href);
    const keep = (key, value) => (value === null ? url.searchParams.delete(key) : url.searchParams.set(key, value));
    const all = selected.size === questions.length;
    keep('view', mode === 'charts' ? null : mode);
    keep('qs', all ? null : selected.size ? [...selected].sort((a, b) => a - b).map((column) => questions[column].number).join(',') : 'none');
    keep('bins', bins === null ? null : String(bins));
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, [mode, selected, bins, questions]);
  useEffect(() => () => {
    const url = new URL(window.location.href);
    ADDRESS_KEYS.forEach((key) => url.searchParams.delete(key));
    window.history.replaceState(window.history.state, '', url);
  }, []);
  // A question no longer ticked cannot order the list.
  useEffect(() => {
    const { key } = listSortOf(listSort);
    if (typeof key === 'number' && !selected.has(key)) setListSort('rank-asc');
  }, [selected, listSort]);

  const fullyMarked = matrix.students.filter((student) => !student.st.includes('Q')).length;
  const marked = matrix.students.length ? Math.round((fullyMarked / matrix.students.length) * 100) : 0;
  const { stats } = view;
  const inMarks = stats.fullMarks !== null;
  const figure = (marksValue, percent) => (inMarks && marksValue !== null ? `${marksText(marksValue)}/${marksText(stats.fullMarks)}` : percentText(percent));
  const ran = test.startedAt && test.closedAt ? (Date.parse(test.closedAt) - Date.parse(test.startedAt)) / 1000 : null;
  const meta = [
    test.startedAt && `Held ${shortDateTime(test.startedAt)}`,
    ran !== null && ran >= 60 ? `ran ${durationLabel(ran)}` : test.durationMinutes ? `${test.durationMinutes} min` : null,
    stats.fullMarks !== null && `${marksText(stats.fullMarks)} marks`,
    `${plural(test.questionCount, 'question')} each`,
    `${plural(matrix.students.length, 'paper')}`
  ].filter(Boolean).join(' · ');
  const { classFigures } = view;
  const groups = useMemo(() => {
    const versus = (id, word, value) => ({
      id, title: `Class ${word}${value === null ? '' : ` · ${percentText(value)}`}`,
      options: [
        { id: `${id}:above`, label: `At or above ${word}`, test: (row) => row.counted && value !== null && row.percent >= value - 1e-9 },
        { id: `${id}:below`, label: `Below ${word}`, test: (row) => row.counted && value !== null && row.percent < value - 1e-9 }
      ]
    });
    return [versus('avg', 'average', classFigures.average), versus('med', 'median', classFigures.median), ...FILTER_GROUPS];
  }, [classFigures.average, classFigures.median]);
  const labels = Object.fromEntries(groups.flatMap((group) => group.options.map((option) => [option.id, option.label])));
  const percentOn = rangeOf(filters.range);
  const marksOn = spanOf(filters.marksRange);
  const rankOn = spanOf(filters.rankRange);
  const end = (value) => (value === Infinity ? 'max' : marksText(value));
  const rangeChips = [
    percentOn && { key: 'range', text: `Marks ${marksText(percentOn.from)}–${marksText(percentOn.to)}%`, clear: () => setMarks({ unit: 'percent', from: null, to: null }) },
    marksOn && { key: 'marks', text: `Marks ${end(marksOn.from)}–${end(marksOn.to)} of ${marksText(classFigures.maxMarks)}`, clear: () => setMarks({ unit: 'marks', from: null, to: null }) },
    rankOn && { key: 'rank', text: `Rank ${end(rankOn.from)}–${end(rankOn.to)}`, clear: () => setRank({ from: null, to: null }) }
  ].filter(Boolean);
  // Who is ticked: the bar or band that ticked them, or how many of the class.
  const outNow = new Set(excluded);
  const tickedCount = everyId.filter((id) => !outNow.has(id)).length;
  const ticksChip = tickedCount < everyId.length && {
    key: 'ticks',
    text: picks.length === 1 ? `${picks[0].label} · ${plural(tickedCount, 'student')}`
      : picks.length > 1 ? `${picks.length} groups · ${plural(tickedCount, 'student')}`
        : `${tickedCount} of ${everyId.length} students`,
    clear: clearTicks
  };
  const chips = [
    ...(ticksChip ? [ticksChip] : []),
    ...rangeChips,
    ...ticked.map((id) => ({ key: id, text: labels[id], clear: () => setTicked((current) => current.filter((entry) => entry !== id)) }))
  ];
  // How many the figures are for, once more than the ticks narrow them (the ticks' chip says its own count).
  const searching = mode === 'list' && search.trim() !== '';
  const showCount = studentTools && (chips.length > (ticksChip ? 1 : 0) || searching);
  const clearAll = () => { clearTicks(); setTicked([]); setMarks({ unit: 'marks', from: null, to: null }); setRank({ from: null, to: null }); setSearch(''); };
  const rankBy = (column) => { setListSort(`q${column}-desc`); set({ view: 'list' }); };
  const filterQuestion = (patch) => {
    const id = String(questions[questionColumn].id);
    const existing = answers.value.questions.find((condition) => condition.id === id) || { id, states: [], optionMatch: 'all', options: {} };
    // Answer analysis looks at one question at a time: this question's choice replaces any other.
    answers.apply({ mode: 'all', questions: [{ ...existing, ...patch(existing) }] });
    void answers.load(id);
    const url = new URL(window.location.href); url.searchParams.set('aq', id);
    window.history.replaceState(window.history.state, '', url);
    setQuestionColumn(null); set({ view: 'answers' });
  };
  // A question the list is sorted by: in the Sort group, so the menu says so.
  const sortedColumn = listSortOf(listSort).key;
  const listSorts = typeof sortedColumn === 'number' && questions[sortedColumn]
    ? [...LIST_SORTS, { id: `q${sortedColumn}`, label: `Q${questions[sortedColumn].number} marks`, icon: ListChecks, directions: [{ id: 'desc', label: 'Highest first' }, { id: 'asc', label: 'Lowest first' }] }]
    : LIST_SORTS;
  const pendingAnswers = view.questions.reduce((sum, question) => sum + (selected.has(question.column) ? question.pending : 0), 0);
  const listSummary = [
    `${plural(stats.ranked, 'paper')} ranked`,
    stats.onZero ? `${stats.onZero} on 0 marks (no rank)` : null,
    stats.pendingPapers ? `${stats.pendingPapers} waiting for marking (unranked, at the bottom)` : null,
    stats.average !== null ? `average ${percentText(stats.average)}` : null,
    'level marks share a rank, the faster first'
  ].filter(Boolean).join(' · ');

  return (
    <div className={`an-view is-${mode}`}>
      <section className="card an-bar">
        {headerLine ? createPortal(<HeaderLine items={[...meta.split(' · '), studentTools && `Showing ${view.shown.length} of ${matrix.students.length}`, `Marking ${marked}% done`].filter(Boolean)}
          date={test.startedAt ? shortDateTime(test.startedAt) : ''}/>, headerLine) : <div className="an-meta">
          <p title={meta}>{meta}</p>
          {studentTools && <span className="an-count">Showing {view.shown.length} of {matrix.students.length}</span>}
          <span className="an-progress" title={`${fullyMarked} of ${matrix.students.length} papers fully marked`}>Marking {marked}% done</span>
        </div>}
        <div className="an-filters">
          {/* Search finds; the pickers decide what counts. The Rank list finds a student, Questions a question. */}
          {mode === 'list' && <label className="search-field an-search">
            <Search size={15} aria-hidden="true"/>
            <input className="text-input" type="search" name="analysis-search" placeholder="Find a student: name or SAP ID" value={search}
              onChange={(event) => setSearch(event.target.value)} aria-label="Find a student in the rank list"/>
          </label>}
          {mode === 'questions' && <label className="search-field an-search">
            <Search size={15} aria-hidden="true"/>
            <input className="text-input" type="search" name="analysis-question-search" placeholder="Find a question: 5, Q5 or words" value={questionSearch}
              onChange={(event) => setQuestionSearch(event.target.value)} aria-label="Find a question"/>
          </label>}
          {answerMode && <label className="search-field an-search">
            <Search size={15} aria-hidden="true"/>
            <input className="text-input" type="search" name="answer-analysis-find" placeholder="Find a student: name or SAP ID" value={answerSearch}
              onChange={(event) => setAnswerSearch(event.target.value)} aria-label="Find a student in the answer analysis list"/>
          </label>}
          {studentTools && <StudentPicker rows={view.rows} excluded={excluded} onChange={setTicks} groups={groups} classFigures={classFigures}/>}
          {(mode === 'charts' || mode === 'list') && <QuestionPicker figures={view.questions} selected={selected}
            setSelected={(next) => set((current) => ({ selected: typeof next === 'function' ? next(current.selected) : next }))}/>}
          {(mode === 'charts' || mode === 'list') && <FilterMenu
            groups={groups} rows={view.rows} selected={ticked} onChange={setTicked} icons={FILTER_ICONS}
            title={mode === 'list' ? 'Sort & filter the rank list' : 'Filter the charts'} allLabel="Everyone"
            total={matrix.students.length} shown={view.shown.length}
            sorts={mode === 'list' ? listSorts : null} sort={listSort} onSort={setListSort}
            sortHint="Or click a column in the list - a question's too."
            extra={<RangesFilter marks={marks} setMarks={setMarks} rank={rank} setRank={setRank} rows={view.rows} classFigures={classFigures}/>}
            extraActive={rangeChips.length} extraLabel={rangeChips.length === 1 ? rangeChips[0].text : null}
            onReset={() => { setMarks({ unit: 'marks', from: null, to: null }); setRank({ from: null, to: null }); }}
          />}
          {/* The Questions view only puts its rows in order. */}
          {mode === 'questions' && <FilterMenu groups={[]} rows={[]} selected={[]} onChange={() => {}} icon={ArrowUpDown}
            title="Order of the questions" sorts={CHART_SORTS} sort={chartSort} onSort={setChartSort}/>}
          {mode === 'list' && <button type="button" className="button button-secondary an-export" disabled={!answerReady} onClick={() => exportCsv(test.code, view, questions)}
            aria-label="Download the rank list as it stands (the students and questions ticked), as a CSV file" data-tip="Download the rank list (CSV)">
            <Download size={16} aria-hidden="true"/>
          </button>}
          {studentTools && chips.map((chip) => (
            <button key={chip.key} type="button" className="an-chip" onClick={chip.clear} title={chip.key === 'ticks' ? 'Tick everyone again' : 'Remove this filter'}>{chip.text}<X size={13} aria-hidden="true"/></button>
          ))}
          {mode === 'charts' && picks.length > 0 && <button type="button" className="an-chip-link" onClick={() => set({ view: 'list' })}>
            List them<ArrowRight size={14} aria-hidden="true"/>
          </button>}
          {showCount && <span className="an-shown" role="status">
            Showing {view.stats.inGroup} of {matrix.students.length}
            <button type="button" className="an-shown-clear" onClick={clearAll}>Clear all</button>
          </span>}
          {/* A Google-style button group (view-switch.css): the open view shows its name, the others their icons;
              the name sits in two spans so it can fold open and shut rather than pop. Under each face, unseen,
              the same with the longest name: it sets the width, so every open view is as wide as the longest. */}
          <div className="an-views" role="group" aria-label="View">
            {VIEWS.map((option) => (
              <button key={option.id} type="button" aria-pressed={mode === option.id} onClick={() => set({ view: option.id })} aria-label={option.label} data-tip={option.label}>
                <span className="an-face"><option.icon size={16} aria-hidden="true"/><span className="an-word"><span>{option.label}</span></span></span>
                <span className="an-face an-face-sizer" aria-hidden="true"><option.icon size={16}/><span className="an-word"><span>{LONGEST_VIEW}</span></span></span>
              </button>
            ))}
          </div>
        </div>
        {studentTools && answers.result.active && <div className={`an-answer-status${answers.result.status === 'error' ? ' is-error' : ''}`} role="status">
          <span>{answers.result.status === 'loading' ? 'Loading answer analysis…' : answers.result.status === 'error'
            ? answers.result.errors.map((error) => error.message).join(' · ')
            : `Answer analysis · ${answers.result.ids.length} of ${matrix.students.length} submitted students`}</span>
          <div className="answer-cohort-actions" role="group" aria-label="Answer analysis actions">
            {answerReady && onMatching && <>
              <button className="button button-secondary button-small" type="button" onClick={() => onMatching('responses', encodeAnswerFilters(answers.value, questions))}>Matching results</button>
              <button className="button button-secondary button-small" type="button" onClick={() => onMatching('students', encodeAnswerFilters(answers.value, questions))}>Matching students</button>
            </>}
            <button className="button button-secondary button-small" type="button" onClick={() => set({ view: 'answers' })}>Answer analysis</button>
            <button className="button button-secondary button-small" type="button" onClick={answers.clear}>Clear</button>
          </div>
        </div>}
      </section>

      {answerMode ? <AnswerAnalysisView questions={questions} students={matrix.students} answers={answers} search={answerSearch}
        onReview={onReview} onLog={onLog} onMatching={onMatching}/> : feedbackMode ? <FeedbackView code={test.code} revision={matrix.serverTime}/> : !answerReady ? <section className="card ov-panel" aria-busy={answers.result.status === 'loading'}>
        <p className="ov-empty">{answers.result.status === 'loading' ? 'Loading the responses needed by this analysis…' : 'Answer analysis could not be loaded. Open Answer analysis to retry, or clear it.'}</p>
      </section> : mode === 'charts' ? <>
        <div className="an-charts">
          <div className="an-tiles">
            <Tile label={answers.result.active ? 'Matching students' : 'Attempted'} value={answers.result.active ? stats.inGroup : stats.attempted}
              sub={answers.result.active ? 'Submitted papers' : `${stats.absent} ${test.isClosed ? 'absent' : 'not begun'}${stats.writing ? `, ${stats.writing} writing` : ''}${stats.cancelled ? `, ${stats.cancelled} cancelled (not counted)` : ''}`}/>
            <Tile label="Average" value={figure(stats.averageMarks, stats.average)} sub={inMarks ? percentText(stats.average) : null}/>
            <Tile label="Median" value={figure(stats.medianMarks, stats.median)} sub={inMarks ? percentText(stats.median) : null}/>
            <Tile label="Highest" value={figure(stats.highestMarks, stats.highest)} sub={inMarks ? percentText(stats.highest) : null}/>
            <Tile label="Lowest" value={figure(stats.lowestMarks, stats.lowest)} sub={inMarks ? percentText(stats.lowest) : null}/>
            <Tile label="To mark" value={stats.pendingPapers} sub={stats.pendingPapers ? plural(pendingAnswers, 'answer') : 'all marked'}/>
          </div>
          <section className="card an-card" aria-label="Score bands">
            <header className="an-card-head"><h2>Score bands</h2><p className="an-note">Click a band to pick its students.</p></header>
            <Donut bands={view.bands} picked={picks.filter((pick) => pick.kind === 'band').map((pick) => pick.id)} onPick={pickBand}/>
          </section>
          <Histogram histogram={view.histogram} stats={stats} bins={bins} setBins={setBins}
            onBars={onBars} setOnBars={setOnBars} lines={lines} setLines={setLines} picked={picks.filter((pick) => pick.kind === 'bar').map((pick) => pick.bin)}
            onPick={pickBar} onWidth={setPlotWidth}/>
        </div>
      </> : mode === 'questions' ? (
        <QuestionChart figures={orderQuestions(view.questions.filter((question) => questionMatches(question, questionSearch)), chartSort)} query={questionSearch}
          onPick={setQuestionColumn}/>
      ) : (
        <RankList view={view} questions={questions} sort={listSort} setSort={setListSort} onReview={onReview} onLog={onLog}
          summary={listSummary} total={matrix.students.length}/>
      )}
      {questionColumn !== null && questions[questionColumn] && createPortal(<QuestionStatisticsModal key={questions[questionColumn].id}
        code={test.code} question={questions[questionColumn]} revision={matrix.serverTime}
        studentIds={view.shown.map((row) => row.student.id)} onClose={() => setQuestionColumn(null)}
        onFilterOption={(index) => filterQuestion((existing) => ({ options: { ...existing.options, [index]: 'selected' } }))}
        onFilterOutcome={(state) => filterQuestion(() => ({ states: [state] }))}
        onRank={() => { setQuestionColumn(null); rankBy(questionColumn); }}/>, document.body)}
    </div>
  );
}

export function AnalysisSection({ test, counts, serverTime, refresh = 0, onReview, onLog, answerFilter = '', onAnswerFilterChange, onMatching, headerLine = null }) {
  const live = test.isStarted && !test.isClosed;
  const fitRef = useFitToScreen(true);
  const matrix = useOverview(test.code, {
    enabled: true, live, matrix: true,
    // `refresh`: marks given or changed in the review (DashboardScreen).
    signature: [counts.submitted, counts.awaitingMarking, test.isClosed, test.resultsFrozenAt, refresh, live ? serverTime : ''].join('|')
  });
  return (
    <div ref={fitRef} className="an">
      {!matrix ? <div className="card ov-panel ov-wait" aria-busy="true">Working out the analysis…</div>
        : !matrix.students.length ? <div className="card ov-panel"><p className="ov-empty">The analysis appears here once papers are handed in.</p></div>
          : <AnalysisView key={matrix.questions.map((question) => question.id).join(',')} test={{ ...test, ...matrix.test, code: test.code }} matrix={matrix} onReview={onReview} onLog={onLog}
            answerFilter={answerFilter} onAnswerFilterChange={onAnswerFilterChange} onMatching={onMatching} headerLine={headerLine}/>}
    </div>
  );
}
