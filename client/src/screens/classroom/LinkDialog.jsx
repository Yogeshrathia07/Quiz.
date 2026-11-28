import { useState } from 'react';
import { Search } from 'lucide-react';
import { applyFilters } from '../../lib/filters.js';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Modal } from '../../components/Modal.jsx';

/**
 * Picking earlier quizzes or attendance sessions to give to the class: a
 * search, a tick box for each, and - given them - `views` (one set at a time,
 * as Current and Archived) and Filter `groups`. What is ticked stays ticked
 * across views and filters. `items`: [{ id, title, detail, ...what the views
 * and groups test }]; `note(view)` says anything a view needs said.
 */
export function LinkDialog({ title, items, views = null, groups = [], filterIcons = {}, note = null, emptyText, confirmLabel, onConfirm, onClose, showToast }) {
  const [picked, setPicked] = useState([]);
  const [search, setSearch] = useState('');
  const [view, setView] = useState(views?.[0]?.id || null);
  const [filters, setFilters] = useState([]);
  const [busy, setBusy] = useState(false);
  const inView = views ? items.filter(views.find((entry) => entry.id === view).test) : items;
  const text = search.trim().toLowerCase();
  const searched = text ? inView.filter((item) => `${item.title} ${item.detail} ${item.id}`.toLowerCase().includes(text)) : inView;
  const shown = groups.length ? applyFilters(searched, groups, filters) : searched;
  const toggle = (id) => setPicked((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm(picked, items.filter((item) => picked.includes(item.id)));
    } catch (error) {
      showToast(error.message);
      setBusy(false);
    }
  };
  const said = note?.(view);
  return (
    <Modal onClose={onClose} label={title} className="cls-dialog cls-link-dialog">
      <h2>{title}</h2>
      {items.length === 0 ? <p className="help">{emptyText}</p> : (
        <>
          {views && (
            <div className="segmented cls-link-views" role="group" aria-label="Which to show">
              {views.map((entry) => {
                const count = items.filter(entry.test).length;
                return (
                  <button key={entry.id} type="button" className={view === entry.id ? 'is-on' : ''} aria-pressed={view === entry.id} onClick={() => setView(entry.id)}>
                    {entry.label}<span className="segmented-count">{count}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="cls-link-tools">
            <label className="search-field">
              <Search size={16} aria-hidden="true"/>
              <input className="text-input" type="search" name="link-search" aria-label="Search" placeholder="Search…" value={search} onChange={(event) => setSearch(event.target.value)}/>
            </label>
            {groups.length > 0 && (
              <FilterMenu groups={groups} rows={searched} selected={filters} onChange={setFilters} icons={filterIcons} title="Filter" allLabel="All"
                total={searched.length} shown={shown.length}/>
            )}
          </div>
          {said && <p className="cls-link-note">{said}</p>}
          <ul className="cls-link-list">
            {shown.map((item) => (
              <li key={item.id}>
                <label className={`cls-link-row${picked.includes(item.id) ? ' is-on' : ''}`}>
                  <input type="checkbox" name="pick" value={item.id} checked={picked.includes(item.id)} onChange={() => toggle(item.id)}/>
                  <span className="cls-person-main">
                    <strong>{item.title}</strong>
                    <small>{item.detail}</small>
                  </span>
                </label>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="help cls-link-none">
                {inView.length === 0 ? 'None here.' : 'Nothing matches.'}
                {(text || filters.length > 0) && <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Clear search and filters</button>}
              </li>
            )}
          </ul>
        </>
      )}
      <div className="min-actions cls-link-actions">
        {picked.length > 0 && <span className="cls-link-count">{picked.length} chosen</span>}
        <button className="button button-quiet" type="button" onClick={onClose}>Cancel</button>
        {items.length > 0 && (
          <button className="button button-primary" type="button" disabled={busy || !picked.length} onClick={confirm}>
            {busy ? 'Adding…' : picked.length ? `${confirmLabel} (${picked.length})` : confirmLabel}
          </button>
        )}
      </div>
    </Modal>
  );
}
