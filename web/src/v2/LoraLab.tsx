import { BatchStudio } from './BatchStudio';
import { DeleteLoras } from './DeleteLoras';
import { CardEditor } from './PerformanceCard';
import { OutputQuality } from './OutputQuality';
import { outputSize } from '@shared/v2/quality';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { buildRef2vaManifest, expansionModel, roles, type Expansion, type Lora, type LoraRun,
  type ReferenceAsset, type Render } from '@shared/v2/lab';
import type { CreativeDefaults } from '@shared/v2/types';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { LabLibrary } from './LabLibrary';
import { LabHistory } from './LabHistory';
import { LabInstall, useTransfers } from './LabInstall';
import { QualityDetail } from './LoraQuality';
import { LabCard } from './LabCard';
import { ExpansionProgress, RenderProgress, type Wait } from './LabProgress';
import labCss from './lab.css?inline';

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
const sampleDraft = (item: Lora) => item.recommendedParams?.samplePrompt?.trim() || item.examples?.[0]?.prompt?.trim() || '';

export function LoraLab({ settings, openTrace, configure, reference }: {
  reference?: { assetId: string; lora?: Lora };
  settings: CreativeDefaults; openTrace: (id: string) => void; configure: () => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const sensitiveModel = expansionModel(settings.openrouter, 'sensitive').modelUsed;
  const [batch, setBatch] = useState(false);
  const [lora, setLora] = useState<Lora>();
  const [assets, setAssets] = useState<ReferenceAsset[]>([]);
  const [runs, setRuns] = useState<LoraRun[]>([]);
  const [result, setResult] = useState<Expansion>();
  const [wait, setWait] = useState<Wait>();
  const [submitting, setSubmitting] = useState<number>();
  const [includeTriggers, setIncludeTriggers] = useState(false);
  const [locked, setLocked] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const final = useRef<HTMLTextAreaElement>(null);
  const defaults = settings.localH3.defaults;
  const [shot, setShot] = useState<Render>(() => ({
    loraId: '', assetIds: [], jobType: 'standard', contentMode: 'normal', userDraft: '', finalPrompt: '',
    llmTraceId: null, reusedPromptFromRunId: null, ...outputSize(defaults.qualityPreset),
    steps: defaults.steps, durationSec: defaults.durationSec, seed: defaults.seed < 0 ? randomSeed() : defaults.seed, loraStrength: defaults.loraStrength,
  }));
  const fail = useCallback((err: Error) => setError(err.message), []);
  const { transfers, install, synced } = useTransfers(lora, fail, () => reload().catch(fail));
  function patch(values: Partial<Render>) {
    setShot(prev => ({ ...prev, ...values }));
  }
  const chooseReference = useEffectEvent((item: Lora) => choose(item));
  useEffect(() => {
    let active = true;
    if (reference) setBatch(false);
    if (reference?.lora) chooseReference(reference.lora);
    if (!reference) lab.runs('').then(async rows => {
      const pending = rows.find(row => ['running', 'queued'].includes(row.status));
      if (!pending) return;
      const item = (await lab.loras()).find(row => row.id === pending.loraId);
      if (item && active) {
        setLora(current => current ?? item);
        setShot(current => current.loraId ? current : {
          ...current, loraId: item.id, loraStrength: item.defaultStrength, userDraft: sampleDraft(item),
        });
      }
    }).catch(fail);
    lab.assets().then(items => {
      if (!active) return;
      setAssets(items);
      const defaults = items.filter(item => item.enabledByDefault && (!reference || item.slotRole !== 'other'));
      const assetIds = defaults.map(item => item.id);
      if (reference) assetIds.push(reference.assetId);
      patch({ assetIds });
    }).catch(fail);
    return () => { active = false; };
  }, [fail, reference]);
  useEffect(() => {
    if (!shot.loraId) return;
    let active = true;
    lab.runs(shot.loraId).then(items => { if (active) setRuns(items); }).catch(fail);
    return () => { active = false; };
  }, [shot.loraId, fail]);
  function update(run: LoraRun) {
    setRuns(items => items.map(item => item.runId === run.runId ? run : item));
  }
  useEffect(() => {
    const pending = runs.filter(run => run.status === 'running' || run.status === 'queued');
    if (!pending.length) return;
    const timer = setInterval(() => {
      for (const run of pending) lab.run(run.runId).then(update).catch(fail);
    }, 2000);
    return () => clearInterval(timer);
  }, [runs, fail]);
  async function perform(work: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  const [revision, setRevision] = useState(0);
  async function reload() {
    const current = (await lab.loras()).find(row => row.id === lora?.id);
    setLora(prev => prev?.id === lora?.id ? current : prev);
    setRevision(value => value + 1);
  }
  function choose(item: Lora) {
    if (lora?.id !== item.id) {
      setIncludeTriggers(false);
      setError('');
      setWait(undefined);
      setRuns([]);
      setResult(undefined);
      patch({ userDraft: sampleDraft(item), finalPrompt: '', llmTraceId: null, reusedPromptFromRunId: null });
    }
    setLora(item);
    patch({ loraId: item.id, loraStrength: item.defaultStrength });
  }
  function reuse(run: LoraRun, draftOnly: boolean) {
    if (draftOnly) return patch({ userDraft: run.userDraft });
    setResult(undefined);
    const ids = run.assetIds.filter(id => assets.some(asset => asset.id === id));
    setError(ids.length === run.assetIds.length ? '' : copy.missing);
    const { userDraft, finalPrompt, qualityPreset, durationSec, seed, loraStrength, contentMode, jobType, llmTraceId } = run;
    setShot({ steps: run.steps, cfg: run.cfg, userDraft, finalPrompt, ...outputSize(qualityPreset), durationSec, seed, loraStrength, contentMode, jobType, llmTraceId,
      assetIds: ids, loraId: run.loraId, reusedPromptFromRunId: run.runId });
    setLocked(true);
    final.current?.focus();
  }
  const manifest = buildRef2vaManifest(assets.filter(asset => shot.assetIds.includes(asset.id)));
  const model = expansionModel(settings.openrouter, shot.contentMode);
  const hasTriggers = !!lora?.triggerWords.trim();
  const includeTriggerWords = hasTriggers && includeTriggers;
  const currentRun = runs.find(run => run.status === 'running' || run.status === 'queued') ?? runs[0];
  const failed = result && result.status !== 'ok';
  return <>
    <style>{labCss}</style>
    <div className="v2-actions eval-studio">
      <Button variant={batch ? 'secondary' : 'primary'} onClick={() => { setBatch(false); void reload().catch(fail); }}>{t.batch.single}</Button>
      <Button data-eval-tab="" variant={batch ? 'primary' : 'secondary'} onClick={() => setBatch(true)}>{t.batch.title}</Button>
    </div>
    {batch ? <BatchStudio model={sensitiveModel} openTrace={openTrace} /> :
    <fieldset className="lab-layout" disabled={busy}>
    <LabLibrary cleanup={reload} model={sensitiveModel}
      revision={revision} update={setLora} selected={lora} choose={choose} fail={fail} transfers={transfers} synced={synced} />
    <div className="lab-main">
      {error && <p role="alert">{error}</p>}
      {busy && <span role="status">{t.loading}</span>}
      <section className="lab-panel">
        <h2>{copy.assets}</h2>
        <div className="lab-assets">
          {roles.map(role => <div key={role} data-role={role}>
            <strong>{copy[role]}</strong>
            <label>{copy.upload}<input type="file" accept=".png,.jpg,.jpeg,.webp,.mp4,.mov,.mkv,.webm"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void perform(async () => {
                  const asset = await lab.upload(role, file);
                  setAssets(items => [...items, asset]);
                  patch({ assetIds: [...shot.assetIds, asset.id] });
                });
              }} /></label>
            {assets.filter(asset => asset.slotRole === role).map(asset => {
              const entry = manifest.find(row => row.id === asset.id);
              const without = shot.assetIds.filter(id => id !== asset.id);
              return <div key={asset.id}>
                {asset.mediaKind === 'image' ? <img src={lab.file(asset.id)} alt={asset.label} />
                  : <video controls src={lab.file(asset.id)} />}
                <label><input type="checkbox" checked={!!entry} onChange={() =>
                  patch({ assetIds: entry ? without : [...shot.assetIds, asset.id] })} />{entry?.refTag} {asset.label}</label>
                <Button size="sm" variant="ghost" onClick={() => {
                  if (window.confirm(copy.confirm)) void perform(async () => {
                    await lab.remove(asset.id);
                    setAssets(items => items.filter(item => item.id !== asset.id));
                    patch({ assetIds: without });
                  });
                }}>{copy.remove}</Button>
              </div>;
            })}
          </div>)}
        </div>
      </section>
      {!lora ? <p>{copy.select}</p> : <>
        <section className="lab-panel">
          <DeleteLoras single items={[lora]} refresh={reload} />
          <LabInstall key={lora.id} item={lora} transfer={transfers[lora.id]} install={install} fail={fail} />
          {lora.quality && <QualityDetail id={lora.id} q={lora.quality} reload={reload} fail={fail} />}
          <CardEditor key={lora.id} item={lora} fail={fail} openTrace={openTrace} refresh={() => reload().catch(fail)} />
          <LabCard key={'card-' + lora.id} item={lora} shot={shot} patch={patch} update={setLora} fail={fail} openTrace={openTrace}
            saveTriggers={triggerWords => perform(async () => setLora(await lab.save({ id: lora.id, triggerWords })))} />
          <div className="v2-fields v2-numbers">
            <label>{copy.mode}<select name="contentMode" value={shot.contentMode} onChange={e =>
              patch({ contentMode: e.target.value === 'sensitive' ? 'sensitive' : 'normal' })}>
              <option value="normal">{copy.normal}</option><option value="sensitive">{copy.sensitive}</option>
            </select></label>
            <label>{copy.job}<select value={shot.jobType} onChange={e =>
              patch({ jobType: e.target.value === 'replacement' ? 'replacement' : 'standard' })}>
              <option value="standard">{copy.standard}</option><option value="replacement">{copy.replacement}</option>
            </select></label>
            <label className="lab-trigger-toggle">
              <input type="checkbox" name="includeTriggerWords" disabled={!hasTriggers} checked={includeTriggerWords}
                onChange={e => setIncludeTriggers(e.target.checked)} />{copy.includeTriggerWords}
            </label>
          </div>
          <span>{t.model} · {model.modelUsed}</span>
          {model.usedFallbackFromEmptySensitiveModel && <div role="status">{copy.fallback}
            <Button variant="ghost" onClick={configure}>{t.config}</Button></div>}
          <label>{copy.draft}<textarea name="draft" rows={3} value={shot.userDraft}
            onChange={e => patch({ userDraft: e.target.value })} /></label>
          <small>{copy.hint}</small>
          <div className="v2-actions">
            <Button data-lab="expand" disabled={!manifest.length || !shot.userDraft.trim()} onClick={() => perform(async () => {
              const { userDraft, loraId, assetIds, jobType, contentMode } = shot;
              const current = { id: crypto.randomUUID(), start: Date.now(), model: model.modelUsed };
              setWait(current);
              setResult(undefined);
              const response = await lab.expand({ userDraft, loraId, assetIds, jobType, contentMode, includeTriggerWords }, current.id)
                .catch(error => {
                  setWait({ ...current, end: Date.now(), failed: true });
                  throw error;
                });
              setWait({ ...current, end: Date.now(), failed: response.status !== 'ok' });
              setResult(response);
              if (response.status === 'ok') patch({ finalPrompt: response.expandedPrompt,
                llmTraceId: response.traceId, reusedPromptFromRunId: null });
            })}>{wait && !wait.end && <i className="lab-spinner" />}{failed ? copy.retry : copy.expand}</Button>
            <Button variant="secondary" data-lab="manual" onClick={() => {
              patch({ llmTraceId: null, reusedPromptFromRunId: null });
              final.current?.focus();
            }}>{copy.manual}</Button>
          </div>
          {wait && <ExpansionProgress key={wait.id} wait={wait} />}
          {failed && <p role="alert">{result.httpStatus} · {result.upstreamError?.message}
            <Button variant="ghost" onClick={configure}>{t.config}</Button></p>}
          {result && <Button data-lab="trace" variant="ghost" onClick={() => openTrace(result.traceId)}>{t.logs} · {result.traceId}</Button>}
        </section>
        <form className="lab-panel" onSubmit={e => {
          e.preventDefault();
          void perform(async () => {
            setSubmitting(Date.now());
            const run = await lab.render(shot).finally(() => setSubmitting(undefined));
            setRuns(items => [run, ...items.filter(item => item.runId !== run.runId)]);
            patch({ reusedPromptFromRunId: run.runId, seed: locked ? shot.seed : randomSeed() });
          });
        }}>
          <h2>{copy.final}</h2>
          <code>{manifest.map(row => row.refTag + ' ' + row.name).join(' · ')}</code>
          <textarea ref={final} aria-label={copy.final} name="finalPrompt" rows={10} value={shot.finalPrompt}
            onChange={e => patch({ finalPrompt: e.target.value, reusedPromptFromRunId: null })} />
          <div className="v2-fields v2-numbers">
            <OutputQuality value={shot} patch={patch} />
            {(['loraStrength', 'seed'] as const).map(key => {
              return <label key={key}>{t[key]}<input type="number" name={key} required
                min={key === 'loraStrength' ? -2 : 0}
                max={key === 'loraStrength' ? 2 : Number.MAX_SAFE_INTEGER}
                step={key === 'loraStrength' ? 'any' : 1} value={Number.isNaN(shot[key]) ? '' : shot[key]}
                onChange={e => patch({ [key]: e.target.valueAsNumber })} /></label>;
            })}
          </div>
          <div className="v2-fields v2-numbers">
            <label>{t.steps}<input type="number" min="1" value={shot.steps ?? ''} onChange={e => patch({ steps: Number(e.target.value) || undefined })} /></label>
            <label>CFG<input type="number" step="any" value={shot.cfg ?? ''} onChange={e => patch({ cfg: e.target.value ? Number(e.target.value) : undefined })} /></label>
          </div>
          <small>{copy.limits} {copy.fixed}</small>
          <div className="v2-actions">
            <label><input type="checkbox" checked={locked} onChange={e => setLocked(e.target.checked)} />{copy.lock}</label>
            <Button type="button" variant="secondary" onClick={() => patch({ seed: randomSeed() })}>{copy.random}</Button>
            <code>prompt_provider: none</code>
            <Button type="submit" data-lab="render" disabled={!manifest.length || !shot.finalPrompt.trim()}>{copy.submit}</Button>
          </div>
          {submitting ? <RenderProgress start={submitting} /> : currentRun && <RenderProgress run={currentRun} />}
        </form>
        <LabHistory runs={runs} reuse={reuse} openTrace={openTrace} update={update} fail={fail}
          deleteRun={id => perform(async () => {
            await lab.deleteRun(id);
            setRuns(items => items.filter(run => run.runId !== id));
            if (shot.reusedPromptFromRunId === id) patch({ reusedPromptFromRunId: null });
          })} />
      </>}
    </div>
    </fieldset>}
  </>;
}
