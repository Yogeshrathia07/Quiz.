import { useMemo, useState } from 'react';
import { Download, ExternalLink, EyeOff, File, FileImage, FileSpreadsheet, FileText, FolderArchive, Link2, MoreVertical, Pencil, Pin, PinOff, Plus, Presentation, Search, StickyNote, Trash2 } from 'lucide-react';
import { api } from '../../lib/api.js';
import { dropCached, loadCached, useCached } from '../../lib/cache.js';
import { shortDateTime } from '../../lib/format.js';
import { applyFilters } from '../../lib/filters.js';
import { ActionMenu } from '../../components/ActionMenu.jsx';
import { SwitchRow } from '../../components/FormControls.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { FilterMenu } from '../../components/FilterMenu.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Skeleton } from '../../components/Skeleton.jsx';
import { fileSize, materialFileUrl, materialsPath, TEACHER_CLASSES } from '../../lib/classroom-paths.js';
import { MaterialDialog } from './MaterialDialog.jsx';
import { MaterialText } from './MaterialText.jsx';
import { SettingsGear } from './SettingsGear.jsx';

const KIND_WORDS = { note: 'Note', file: 'File', link: 'Link' };
const FILE_ICONS = { PDF: FileText, Picture: FileImage, Excel: FileSpreadsheet, PowerPoint: Presentation, ZIP: FolderArchive, Word: FileText, Text: FileText };
const iconOf = (material) => (material.kind === 'note' ? StickyNote : material.kind === 'link' ? Link2 : FILE_ICONS[material.file?.label] || File);
const NO_TOPIC = 'Other';

/** The kinds, and the topics the teacher used - each a tick box in Filter. */
function filterGroups(materials) {
  const topics = [...new Set(materials.map((material) => material.topic).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return [
    { id: 'kind', title: 'Show', options: [
      { id: 'note', label: 'Notes', test: (material) => material.kind === 'note' },
      { id: 'file', label: 'Files', test: (material) => material.kind === 'file' },
      { id: 'link', label: 'Links', test: (material) => material.kind === 'link' }
    ] },
    ...(topics.length ? [{ id: 'topic', title: 'Topic', options: [
      ...topics.map((topic) => ({ id: `topic:${topic}`, label: topic, test: (material) => material.topic === topic })),
      { id: 'topic:', label: 'No topic', test: (material) => !material.topic }
    ] }] : [])
  ];
}
const FILTER_ICONS = { note: { icon: StickyNote, tone: 'info' }, file: { icon: File, tone: 'info' }, link: { icon: Link2, tone: 'info' } };

/**
 * Pinned first, then a group for each topic (the one with the newest item
 * first), then anything without a topic - each newest first, as the server
 * sends them.
 */
function sections(materials) {
  const pinned = materials.filter((material) => material.pinned);
  const rest = materials.filter((material) => !material.pinned);
  const byTopic = new Map();
  for (const material of rest) {
    const topic = material.topic || NO_TOPIC;
    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic).push(material);
  }
  const topics = [...byTopic.keys()].sort((a, b) => (a === NO_TOPIC) - (b === NO_TOPIC));
  const groups = [
    pinned.length && { id: 'pinned', title: 'Pinned', items: pinned },
    ...topics.map((topic) => ({ id: `topic-${topic}`, title: topic, items: byTopic.get(topic) }))
  ].filter(Boolean);
  // One group with no topic at all needs no heading.
  return groups.length === 1 && groups[0].title === NO_TOPIC ? [{ ...groups[0], title: '' }] : groups;
}

function meta(material) {
  const parts = [material.kind === 'file' ? `${material.file.label} · ${fileSize(material.file.bytes)}` : KIND_WORDS[material.kind]];
  if (material.kind === 'link') {
    try { parts.push(new URL(material.url).hostname.replace(/^www\./, '')); } catch { /* shown as it is */ }
  }
  parts.push(shortDateTime(material.createdAt));
  return parts.join(' · ');
}

/** The one way to open an item: read a note here, open or save a file, follow a link. */
function OpenAction({ code, material, onRead }) {
  if (material.kind === 'note') {
    return <button className="button button-secondary button-small" type="button" onClick={() => onRead(material)}>Read<span className="sr-only"> {material.title}</span></button>;
  }
  if (material.kind === 'link') {
    return (
      <a className="button button-secondary button-small" href={material.url} target="_blank" rel="noopener noreferrer">
        Open<ExternalLink size={14} aria-hidden="true"/><span className="sr-only"> {material.title} (new tab)</span>
      </a>
    );
  }
  return material.file.inline ? (
    <a className="button button-secondary button-small" href={materialFileUrl(code, material.id)} target="_blank" rel="noopener">
      Open<ExternalLink size={14} aria-hidden="true"/><span className="sr-only"> {material.title} (new tab)</span>
    </a>
  ) : (
    <a className="button button-secondary button-small" href={materialFileUrl(code, material.id, { download: true })} download={material.file.name}>
      <Download size={14} aria-hidden="true"/>Download<span className="sr-only"> {material.title}</span>
    </a>
  );
}

/**
 * Everything shared with the class. Its teacher adds notes, files and links
 * (Add), pins what matters most and groups items by topic; a student reads
 * notes here and opens or saves files and links. Search and Filter narrow it.
 */
export function MaterialsPanel({ code, teacher, classroom = null, onSettings = null, showToast }) {
  const path = materialsPath(code);
  const reply = useCached(path);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState([]);
  const [editing, setEditing] = useState(null);
  const [reading, setReading] = useState(null);
  const [removing, setRemoving] = useState(null);
  const materials = reply.data?.materials;
  const groups = useMemo(() => filterGroups(materials || []), [materials]);
  if (!materials) {
    if (reply.error) return <div className="card cls-empty is-small"><p>{reply.error.message}</p></div>;
    return <Skeleton rows={3} label="Loading materials"/>;
  }
  // Hidden by the teacher (Materials ⚙): a student sees only that.
  if (!teacher && reply.data.hidden) {
    return (
      <div className="card cls-panel">
        <div className="cls-panel-empty">
          <EyeOff size={22} aria-hidden="true"/>
          <p>Your teacher has hidden the materials for now. They will be back here when your teacher shows them again.</p>
        </div>
      </div>
    );
  }

  const refresh = () => {
    dropCached(TEACHER_CLASSES);
    return loadCached(path, { force: true }).catch(() => {});
  };
  const itemPath = (material) => `/api/admin/classrooms/${encodeURIComponent(code)}/materials/${encodeURIComponent(material.id)}`;
  const togglePin = async (material) => {
    try {
      await api(itemPath(material), { method: 'PATCH', body: JSON.stringify({ pinned: !material.pinned }) });
      await refresh();
    } catch (error) { showToast(error.message); }
  };
  const text = search.trim().toLowerCase();
  const searched = text
    ? materials.filter((material) => `${material.title} ${material.topic} ${material.body} ${material.file?.name || ''} ${material.url || ''}`.toLowerCase().includes(text))
    : materials;
  const shown = applyFilters(searched, groups, filters);
  const topics = [...new Set(materials.map((material) => material.topic).filter(Boolean))];

  return (
    <div className="card cls-panel">
      <div className="cls-panel-bar">
        <label className="search-field">
          <Search size={16} aria-hidden="true"/>
          <input className="text-input" type="search" name="material-search" aria-label="Search materials" placeholder="Search materials…"
            value={search} onChange={(event) => setSearch(event.target.value)}/>
        </label>
        {materials.length > 0 && (
          <FilterMenu groups={groups} rows={searched} selected={filters} onChange={setFilters} icons={FILTER_ICONS} title="Filter materials" allLabel="Everything"
            total={searched.length} shown={shown.length}/>
        )}
        {teacher && classroom && !classroom.materialsOpen && <span className="cls-hidden-pill"><EyeOff size={14} aria-hidden="true"/>Hidden from students</span>}
        {teacher && (
          <button className="button button-primary cls-add" type="button" onClick={() => setEditing({ kind: 'note' })}>
            <Plus size={16} aria-hidden="true"/>Add material
          </button>
        )}
        {teacher && classroom && onSettings && (
          <SettingsGear label="Material settings" title="This classroom's materials">
            <SwitchRow checked={classroom.materialsOpen}
              onChange={(value) => onSettings({ materialsOpen: value }, value ? 'Students can see the materials again.' : 'Materials hidden from students.')}
              title="Students can see the materials" description={classroom.materialsOpen ? 'Notes, files and links are open to everyone in the class.' : 'Hidden from students - during a closed-book quiz, say. You still see them.'}/>
          </SettingsGear>
        )}
      </div>

      {materials.length === 0 ? (
        <div className="cls-panel-empty">
          <StickyNote size={22} aria-hidden="true"/>
          <p>{teacher ? 'Nothing shared yet. Add a note, a file (PDF, slides, a document) or a link for the class.' : 'Your teacher has not shared anything yet.'}</p>
          {teacher && <button className="button button-secondary" type="button" onClick={() => setEditing({ kind: 'file' })}>Upload a file</button>}
        </div>
      ) : shown.length === 0 ? (
        <div className="cls-panel-empty">
          <p>Nothing matches this search or filter.</p>
          <button className="link-button" type="button" onClick={() => { setSearch(''); setFilters([]); }}>Show everything</button>
        </div>
      ) : sections(shown).map((group) => (
        <section key={group.id} className="cls-section" aria-label={group.title || 'Materials'}>
          {group.title && <h2 className="cls-section-title">{group.id === 'pinned' && <Pin size={14} aria-hidden="true"/>}{group.title}<span className="cls-section-count">{group.items.length}</span></h2>}
          <ul className="cls-items">
            {group.items.map((material) => {
              const Icon = iconOf(material);
              return (
                <li key={material.id} className="cls-item">
                  <span className={`cls-item-icon is-${material.kind}`} aria-hidden="true"><Icon size={18}/></span>
                  <span className="cls-item-main">
                    <strong>{material.title}</strong>
                    <small>{meta(material)}{material.topic && group.id === 'pinned' ? ` · ${material.topic}` : ''}</small>
                    {material.kind !== 'note' && material.body && <MaterialText className="cls-item-text" text={material.body}/>}
                  </span>
                  <span className="cls-item-actions">
                    <OpenAction code={code} material={material} onRead={setReading}/>
                    {teacher && (
                      <ActionMenu label={<MoreVertical size={18} aria-label={`More for ${material.title}`}/>} trigger="icon" items={[
                        { label: 'Edit', icon: Pencil, onSelect: () => setEditing(material) },
                        { label: material.pinned ? 'Unpin' : 'Pin to the top', icon: material.pinned ? PinOff : Pin, onSelect: () => togglePin(material) },
                        material.kind === 'file' && material.file.inline && { label: 'Download', icon: Download, onSelect: () => { window.location.href = materialFileUrl(code, material.id, { download: true }); } },
                        { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setRemoving(material) }
                      ]}/>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {editing && (
        <MaterialDialog code={code} material={editing.id ? editing : null} startKind={editing.kind} topics={topics} showToast={showToast}
          onClose={() => setEditing(null)} onSaved={async (message) => { setEditing(null); await refresh(); showToast(message, 'success'); }}/>
      )}
      {reading && (
        <Modal onClose={() => setReading(null)} label={reading.title} className="cls-dialog cls-note-dialog">
          <p className="cls-note-meta">{[reading.topic, `Shared ${shortDateTime(reading.createdAt)}`].filter(Boolean).join(' · ')}</p>
          <h2>{reading.title}</h2>
          <MaterialText className="cls-note-body" text={reading.body}/>
        </Modal>
      )}
      {removing && (
        <ConfirmDialog title={`Delete "${removing.title}"?`} confirmLabel="Delete" icon={Trash2} tone="danger" onCancel={() => setRemoving(null)} onConfirm={async () => {
          const target = removing;
          setRemoving(null);
          try {
            await api(itemPath(target), { method: 'DELETE' });
            await refresh();
            showToast('Deleted.', 'success');
          } catch (error) { showToast(error.message); }
        }}>
          Students can no longer open it.{removing.kind === 'file' ? ' The file is deleted for good.' : ''}
        </ConfirmDialog>
      )}
    </div>
  );
}

