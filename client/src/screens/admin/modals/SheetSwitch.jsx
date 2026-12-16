/**
 * The button between a student's answers (the review) and their window (its
 * activity log). It sits in the same place in both, beside the ×, and keeps
 * one size whichever it says, so going to one and back is the same press. One
 * word - Log or Answers - at every width; `tip` says it in full on hover. Its
 * spoken name starts with the word on it, then whose it is (`who`), so a
 * voice command can use it.
 */
export function SheetSwitch({ icon: Icon, label, tip, who, onClick }) {
  return (
    <button type="button" className="button button-secondary sheet-switch" onClick={onClick} aria-label={who ? `${label}, ${who}` : label} data-tip={tip}>
      <Icon size={16} aria-hidden="true"/>
      <span>{label}</span>
    </button>
  );
}
