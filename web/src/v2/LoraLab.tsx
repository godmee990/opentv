import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { buildRef2vaManifest, expansionModel, roles, type Expansion, type Lora, type LoraRun,
  type ReferenceAsset, type Render } from '@shared/v2/lab';
import type { PublicSettings } from '@shared/v2/types';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { LabLibrary } from './LabLibrary';
import { LabHistory } from './LabHistory';
import labCss from './lab.css?inline';

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
const dimension = (value: number) => Math.max(256, Math.min(2048, Math.round(value / 32) * 32));

export function LoraLab({ settings, openTrace, configure }: {
  settings: PublicSettings; openTrace: (id: string) => void; configure: () => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const [lora, setLora] = useState<Lora>();
  const [assets, setAssets] = useState<ReferenceAsset[]>([]);
  const [runs, setRuns] = useState<LoraRun[]>([]);
  const [result, setResult] = useState<Expansion>();
  const [override, setOverride] = useState('');
  const [locked, setLocked] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const final = useRef<HTMLTextAreaElement>(null);
  const defaults = settings.localH3.defaults;
  const [shot, setShot] = useState<Render>(() => ({
    loraId: '', assetIds: [], jobType: 'standard', contentMode: 'normal', userDraft: '', finalPrompt: '',
    llmTraceId: null, reusedPromptFromRunId: null, width: dimension(defaults.width), height: dimension(defaults.height),
    durationSec: defaults.durationSec, seed: defaults.seed < 0 ? randomSeed() : defaults.seed, loraStrength: defaults.loraStrength,
  }));
  const fail = useCallback((err: Error) => setError(err.message), []);
  function patch(values: Partial<Render>) {
    setShot(prev => ({ ...prev, ...values }));
  }
  useEffect(() => {
    lab.assets().then(items => {
      setAssets(items);
      patch({ assetIds: items.filter(item => item.enabledByDefault).map(item => item.id) });
    }).catch(fail);
  }, [fail]);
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
    const timer = setTimeout(() => {
      for (const run of pending) lab.run(run.runId).then(update).catch(fail);
    }, 2000);
    return () => clearTimeout(timer);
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
  function choose(item: Lora) {
    if (lora?.id !== item.id) {
      setRuns([]);
      setResult(undefined);
      patch({ finalPrompt: '', llmTraceId: null, reusedPromptFromRunId: null });
    }
    setLora(item);
    patch({ loraId: item.id, loraStrength: item.defaultStrength });
  }
  function reuse(run: LoraRun, draftOnly: boolean) {
    if (draftOnly) return patch({ userDraft: run.userDraft });
    setResult(undefined);
    const ids = run.assetIds.filter(id => assets.some(asset => asset.id === id));
    setError(ids.length === run.assetIds.length ? '' : copy.missing);
    const { userDraft, finalPrompt, width, height, durationSec, seed, loraStrength, contentMode, jobType, llmTraceId } = run;
    setShot({ userDraft, finalPrompt, width, height, durationSec, seed, loraStrength, contentMode, jobType, llmTraceId,
      assetIds: ids, loraId: run.loraId, reusedPromptFromRunId: run.runId });
    setLocked(true);
    final.current?.focus();
  }
  const manifest = buildRef2vaManifest(assets.filter(asset => shot.assetIds.includes(asset.id)));
  const model = expansionModel(settings.openrouter, shot.contentMode, override);
  const failed = result && result.status !== 'ok';
  return <fieldset className="lab-layout" disabled={busy}>
    <style>{labCss}</style>
    <LabLibrary selected={lora} choose={choose} fail={fail} />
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
          <h2>{lora.displayName}</h2>
          <span>{copy.triggerWords} · {lora.triggerWords || '—'}</span>
          <div className="v2-fields v2-numbers">
            <label>{copy.mode}<select name="contentMode" value={shot.contentMode} onChange={e =>
              patch({ contentMode: e.target.value === 'sensitive' ? 'sensitive' : 'normal' })}>
              <option value="normal">{copy.normal}</option><option value="sensitive">{copy.sensitive}</option>
            </select></label>
            <label>{copy.job}<select value={shot.jobType} onChange={e =>
              patch({ jobType: e.target.value === 'replacement' ? 'replacement' : 'standard' })}>
              <option value="standard">{copy.standard}</option><option value="replacement">{copy.replacement}</option>
            </select></label>
            <label>{copy.override}<input value={override} onChange={e => setOverride(e.target.value)} /></label>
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
              const response = await lab.expand({ userDraft, loraId, assetIds, jobType, contentMode, modelOverride: override });
              setResult(response);
              if (response.status === 'ok') patch({ finalPrompt: response.expandedPrompt,
                llmTraceId: response.traceId, reusedPromptFromRunId: null });
            })}>{failed ? copy.retry : copy.expand}</Button>
            <Button variant="secondary" data-lab="manual" onClick={() => {
              patch({ llmTraceId: null, reusedPromptFromRunId: null });
              final.current?.focus();
            }}>{copy.manual}</Button>
          </div>
          {failed && <p role="alert">{result.httpStatus} · {result.upstreamError?.message}</p>}
          {result && <Button data-lab="trace" variant="ghost" onClick={() => openTrace(result.traceId)}>{result.traceId}</Button>}
        </section>
        <form className="lab-panel" onSubmit={e => {
          e.preventDefault();
          void perform(async () => {
            const run = await lab.render(shot);
            setRuns(items => [run, ...items.filter(item => item.runId !== run.runId)]);
            patch({ reusedPromptFromRunId: run.runId, seed: locked ? shot.seed : randomSeed() });
          });
        }}>
          <h2>{copy.final}</h2>
          <code>{manifest.map(row => row.refTag + ' ' + row.name).join(' · ')}</code>
          <textarea ref={final} aria-label={copy.final} name="finalPrompt" rows={10} value={shot.finalPrompt}
            onChange={e => patch({ finalPrompt: e.target.value, reusedPromptFromRunId: null })} />
          <div className="v2-fields v2-numbers">
            {(['loraStrength', 'seed', 'width', 'height', 'durationSec'] as const).map(key => {
              const size = key === 'width' || key === 'height';
              return <label key={key}>{t[key]}<input type="number" name={key} required
                min={size ? 256 : key === 'loraStrength' ? -2 : key === 'seed' ? 0 : 1}
                max={size ? 2048 : key === 'loraStrength' ? 2 : key === 'seed' ? Number.MAX_SAFE_INTEGER : 15}
                step={size ? 32 : key === 'loraStrength' ? 'any' : 1} value={Number.isNaN(shot[key]) ? '' : shot[key]}
                onChange={e => patch({ [key]: e.target.valueAsNumber })} /></label>;
            })}
          </div>
          <small>{copy.limits}</small>
          <div className="v2-actions">
            <label><input type="checkbox" checked={locked} onChange={e => setLocked(e.target.checked)} />{copy.lock}</label>
            <Button type="button" variant="secondary" onClick={() => patch({ seed: randomSeed() })}>{copy.random}</Button>
            <code>prompt_provider: none</code>
            <Button type="submit" data-lab="render" disabled={!manifest.length || !shot.finalPrompt.trim()}>{copy.submit}</Button>
          </div>
        </form>
        <LabHistory runs={runs} reuse={reuse} openTrace={openTrace} update={update} fail={fail} />
      </>}
    </div>
  </fieldset>;
}
