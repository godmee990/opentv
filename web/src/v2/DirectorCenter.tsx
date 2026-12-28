import { directorSlot } from '@shared/v2/director-studio';
import { RatedStudio } from './RatedStudio';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { PromptInventory, PromptSlot, StageId, WorkflowStageNode } from '@shared/v2/prompts';
import { v2 } from '../api/v2';
import { useI18n } from '../store/useI18n';
import { PromptEditor } from './PromptEditor';
import directorStyles from './director.css?inline';

function connected(stages: WorkflowStageNode[], start: StageId | undefined,
  field: 'upstreamStageIds' | 'downstreamStageIds') {
  const result = new Set<StageId>();
  if (!start) return result;
  result.add(start);
  for (const id of result) {
    const node = stages.find(stage => stage.id === id);
    node?.[field].forEach(next => result.add(next));
  }
  result.delete(start);
  return result;
}

export function DirectorCenter({ openLogs, openTrace }: {
  openLogs: (id: string) => void; openTrace: (trace: string) => void;
}) {
  const t = useI18n().v2;
  const d = t.rated;
  const [rated, setRated] = useState(true);
  const [editing, setEditing] = useState(false);
  const fields = t.promptFields;
  const [inventory, setInventory] = useState<PromptInventory>();
  const [filter, setFilter] = useState<StageId>();
  const [selected, setSelected] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    v2.prompts().then(setInventory).catch(err => setError(err.message));
  }, []);
  if (!inventory) return <p role="status">{error || t.loading}</p>;
  const { stages, slots } = inventory;
  const list = slots.filter(slot => (!filter || slot.stageId === filter) &&
    [slot.slotId, slot.titleEn, slot.titleZh].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const current = list.find(slot => slot.slotId === selected) ?? list[0];
  const active = current?.stageId ?? filter;
  const upstream = connected(stages, active, 'upstreamStageIds');
  const downstream = connected(stages, active, 'downstreamStageIds');
  function selectStage(id?: StageId) {
    setFilter(id);
    setQuery('');
    setSelected('');
  }
  function update(next: PromptSlot) {
    setInventory(data => data && { ...data, slots: data.slots.map(slot => slot.slotId === next.slotId ? next : slot) });
  }
  return <section className="v2-director">
    <style>{directorStyles}</style>
    <div className="v2-actions">
      <Button disabled={dirty} aria-pressed={rated} variant={rated ? 'primary' : 'secondary'} onClick={() => setRated(true)}>{d.studio}</Button>
      <Button data-director="flow" disabled={dirty} aria-pressed={!rated} variant={rated ? 'secondary' : 'primary'} onClick={() => setRated(false)}>{d.flow}</Button>
      {rated && <Button disabled={dirty} variant="ghost" onClick={() => setEditing(!editing)}>{editing ? d.close : d.prompt}</Button>}
    </div>
    {rated ? <>
      {editing && <PromptEditor slot={slots.find(s => s.slotId === directorSlot)!} update={update} setDirty={setDirty} openLogs={openLogs} openTrace={openTrace} />}
      <RatedStudio openTrace={openTrace} />
    </> : <>
    <div className="v2-actions">
      <h2 className="otv-sc-page-title">{t.flow}</h2>
      <span className="v2-up">{t.upstream}</span>
      <span className="v2-down">{t.downstream}</span>
    </div>
    <div className="v2-graph">
      {stages.map(stage => {
        const stageSlots = slots.filter(slot => slot.stageId === stage.id);
        const relation = upstream.has(stage.id) ? 'v2-up' : downstream.has(stage.id) ? 'v2-down' : '';
        return <Button variant="secondary" key={stage.id} type="button" data-stage={stage.id} className={relation}
          aria-pressed={active === stage.id} disabled={dirty} title={stage[fields.summary]}
          onClick={() => selectStage(stage.id)}>
          <strong>{stage[fields.title]}</strong>
          <span>{stageSlots.length} · {t.modified} {stageSlots.filter(slot => slot.isModified).length}</span>
          <small>{stage.downstreamStageIds.map(id =>
            <span key={id}>→ {stages.find(node => node.id === id)?.[fields.title]}</span>)}</small>
        </Button>;
      })}
    </div>
    <div className="v2-actions">
      <Button variant={filter ? 'secondary' : 'primary'} disabled={dirty} onClick={() => selectStage()}>
        {t.allSlots} · {slots.length}
      </Button>
      <span>{stages.find(stage => stage.id === active)?.[fields.summary]}</span>
    </div>
    <div className="v2-workspace">
      <aside>
        <input type="search" value={query} disabled={dirty} placeholder={t.searchSlots} aria-label={t.searchSlots}
          onChange={event => setQuery(event.target.value)} />
        <div className="v2-slots">
          {list.map(slot => <Button variant="secondary" type="button" key={slot.slotId} data-slot={slot.slotId} disabled={dirty}
            aria-pressed={slot === current} onClick={() => setSelected(slot.slotId)}>
            <strong>{slot[fields.title]}</strong>
            <small>{slot.isModified && t.modified + ' · '}{slot.slotId}</small>
          </Button>)}
        </div>
      </aside>
      {current ? <PromptEditor key={current.slotId} slot={current} update={update} setDirty={setDirty}
        openLogs={openLogs} openTrace={openTrace} /> : <p>{query ? t.searchSlots : t.noSlots}</p>}
    </div>
    </>}
  </section>;
}
