import { RunPodCompute } from './RunPodCompute';
import { OutputQuality } from './OutputQuality';
import { ActionKB } from './ActionKB';
import type { Lora } from '@shared/v2/lab';
import { DirectorCenter } from './DirectorCenter';
import { LoraLab } from './LoraLab';
import { use, useEffect, useState } from 'react';
import { StudioRoleContext } from './StudioRole';
import { Button } from 'open-design-ui/button';
import type { CreativeDefaults, H3Health, PublicSettings } from '@shared/v2/types';
import { v2 } from '../api/v2';
import { useI18n } from '../store/useI18n';
import { AuditDrawer, AuditLog } from './AuditLog';
import './studio.css';

export function StudioSettings() {
  const { v2: t, access } = useI18n();
  const role = use(StudioRoleContext);
  const [settings, setSettings] = useState<PublicSettings>();
  const [creative, setCreative] = useState<CreativeDefaults>();
  const [savedSettings, setSavedSettings] = useState<PublicSettings>();
  const [civitaiKey, setCivitaiKey] = useState('');
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [editingCustom, setEditingCustom] = useState(false);
  const [health, setHealth] = useState<H3Health>();
  const [tab, setTab] = useState<'settings' | 'director' | 'logs' | 'lab' | 'actions' | 'runpod'>('settings');
  const [reference, setReference] = useState<{ assetId: string; lora?: Lora }>();
  const [visitedLab, setVisitedLab] = useState(false);
  const [slot, setSlot] = useState('');
  const [testResult, setTestResult] = useState<Awaited<ReturnType<typeof v2.test>>>();
  function openLogs(id: string) {
    setTab('logs');
    setSlot(id);
  }
  const [trace, setTrace] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (role === 'member') {
      void v2.creativeDefaults().then(setCreative).catch(error => setMessage(error.message));
      return;
    }
    v2.settings().then(value => {
      setSettings(value);
      setSavedSettings(value);
    }).catch(error => setMessage(error.message));
  }, [role]);
  const defaults = role === 'member' ? creative : savedSettings;
  async function run(action: 'save' | 'test' | 'health' | 'models') {
    if (!settings) return;
    setBusy(true);
    if (action === 'test') setTestResult(undefined);
    setMessage('');
    try {
      const saved = await v2.save(settings, key, savedSettings);
      setEditingCustom(false);
      setSettings(saved);
      setSavedSettings(saved);
      setKey('');
      if (action === 'save') setMessage(t.saved);
      if (action === 'test') setTestResult(await v2.test());
      if (action === 'health') setHealth(await v2.health());
      if (action === 'models') setModels((await v2.models()).models);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  async function saveCivitai(clear: boolean) {
    if (!settings) return;
    setBusy(true);
    try {
      const saved = await v2.saveCivitai(clear ? '' : civitaiKey, clear);
      setSettings({ ...settings, civitai: saved.civitai, localH3: settings.localH3 === savedSettings?.localH3
        ? saved.localH3 : settings.localH3 });
      setSavedSettings(saved);
      setCivitaiKey('');
      setMessage(t.saved);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  const router = settings?.openrouter;
  const model = router?.adultAgentModel ?? '';
  const custom = editingCustom || (model !== '' && !t.adultAgentOptions.some(option => option.id === model));
  const h3 = settings?.localH3;
  return <div className="otv-sc-page">
    <div className="otv-sc-page-inner otv-sc-page-inner--wide v2-studio">
      {role === 'member' && tab !== 'logs' && <small>{access.restricted}</small>}
      <div className="v2-actions">
        <Button variant={tab === 'settings' ? 'primary' : 'secondary'} onClick={() => setTab('settings')}>{t.config}</Button>
        <Button variant={tab === 'logs' ? 'primary' : 'secondary'} onClick={() => openLogs('')}>{t.logs}</Button>
        <Button variant={tab === 'director' ? 'primary' : 'secondary'} onClick={() => setTab('director')}>{t.director}</Button>
        <Button variant={tab === 'lab' ? 'primary' : 'secondary'} onClick={() => {
          setVisitedLab(true);
          setTab('lab');
        }}>{t.lab.title}</Button>
        <Button data-rp="tab" variant={tab === 'runpod' ? 'primary' : 'secondary'}
          onClick={() => setTab('runpod')}>{t.runpod.title}</Button>
        <Button data-kb="" variant={tab === 'actions' ? 'primary' : 'secondary'}
          onClick={() => setTab('actions')}>{t.actions.title}</Button>
      </div>
      {tab === 'runpod' && (role === 'member' ? <p data-rp="restricted">{t.runpod.restricted}</p> : <RunPodCompute />)}
      {tab === 'actions' && defaults && <ActionKB
        model={defaults.openrouter.sensitiveModel || defaults.openrouter.defaultModel} openTrace={setTrace} openLab={(assetId, lora) => {
        setReference({ assetId, lora });
        setVisitedLab(true);
        setTab('lab');
      }} />}
      {visitedLab && defaults && <div hidden={tab !== 'lab'}>
        <LoraLab reference={reference} settings={defaults} openTrace={setTrace} configure={() => setTab('settings')} />
      </div>}
      {tab === 'director' && <DirectorCenter openLogs={openLogs} openTrace={setTrace} />}
      {tab === 'logs' && <AuditLog key={slot} openTrace={setTrace} slot={slot} />}
      {trace && <AuditDrawer trace={trace} onClose={() => setTrace('')} />}
      {tab === 'settings' && role !== 'member' && <>
        <p className="otv-sc-page-desc">{t.note}</p>
        {settings && router && h3 && <fieldset disabled={busy}>
          <h1 className="otv-sc-page-title">OpenRouter</h1>
          <div className="v2-fields">
            <label>{t.key}<input type="password" autoComplete="new-password" value={key}
              placeholder={router.hasApiKey ? '••••' + router.last4 : ''} onChange={e => setKey(e.target.value)} /></label>
            {(['baseUrl', 'defaultModel', 'sensitiveModel', 'timeoutMs', 'maxRetries'] as const).map(name => {
              const numeric = typeof router[name] === 'number';
              return <label key={name}>{t[name]}<input type={numeric ? 'number' : 'text'} value={router[name]}
                list={name.endsWith('Model') ? 'v2-models' : undefined}
                onChange={e => setSettings({ ...settings, openrouter: { ...router,
                  [name]: numeric ? e.target.valueAsNumber : e.target.value } })} /></label>;
            })}
            <div className="v2-agent-model">
              <label>{t.adultAgentModel}
                <select name="adultAgentModel" value={custom ? '__custom__' : model} aria-describedby="v2-agent-hint"
                  onChange={e => {
                    const value = e.target.value;
                    setEditingCustom(value === '__custom__');
                    setSettings({ ...settings, openrouter: { ...router, adultAgentModel: value === '__custom__' ? '' : value } });
                  }}>
                  <option value="">{t.adultAgentFallback}</option>
                  <optgroup label={t.adultAgentGroup}>
                    {t.adultAgentOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </optgroup>
                  <option value="__custom__">{t.adultAgentCustom}</option>
                </select>
              </label>
              {custom && <input list="v2-models" name="customAdultAgentModel" aria-label={t.adultAgentCustom}
                placeholder={t.adultAgentCustom} value={model} onChange={e => {
                  setEditingCustom(true);
                  setSettings({ ...settings, openrouter: { ...router, adultAgentModel: e.target.value } });
                }} />}
              <small id="v2-agent-hint">{t.adultAgentHint}</small>
            </div>
            <datalist id="v2-models">{Array.from(new Set([...t.adultAgentOptions.map(option => option.id), ...models]))
              .map(id => <option key={id} value={id} />)}</datalist>
          </div>
          <div className="v2-actions">
            <Button onClick={() => run('save')}>{t.save}</Button>
            <Button variant="secondary" onClick={() => run('models')}>{t.models}</Button>
            <Button variant="secondary" onClick={() => run('test')}>{t.test}</Button>
          </div>
          {testResult && <div className="v2-actions">
            <span role="status">{testResult.status} {testResult.httpStatus}</span>
            <Button variant="ghost" data-action="trace" onClick={() => setTrace(testResult.traceId)}>
              {t.logs} · {testResult.traceId}
            </Button>
          </div>}
          <h2 className="otv-sc-page-title">Civitai API Key</h2>
          <div className="v2-actions">
            <div className="v2-fields"><label>{settings.civitai?.hasApiKey ? t.configured + ' · ****' + settings.civitai.last4 : t.missingKey}
              <input type="password" autoComplete="new-password" aria-label="Civitai API Key"
                value={civitaiKey} onChange={e => setCivitaiKey(e.target.value)} /></label></div>
            <Button disabled={!civitaiKey.trim()} onClick={() => saveCivitai(false)}>{t.saveKey}</Button>
            <Button variant="secondary" disabled={!settings.civitai?.hasApiKey} onClick={() => saveCivitai(true)}>{t.clearKey}</Button>
          </div>
          {(busy || message) && <div role="status">{busy ? t.loading : message}</div>}
          <div className="v2-actions">
            <h2 className="otv-sc-page-title">MiniMax H3</h2>
            <code>{t.locked} · prompt_provider: none</code>
          </div>
          <div className="v2-fields">
            {(['bridgeUrl', 'comfyUrl', 'podId', 'networkVolumeId'] as const).map(name =>
              <label key={name}>{t[name]}<input value={h3[name]} onChange={e => {
                setHealth(undefined);
                setSettings({ ...settings, localH3: { ...h3, [name]: e.target.value } });
              }} /></label>)}
          </div>
          <div className="v2-fields v2-numbers">
            <OutputQuality value={h3.defaults} patch={data => setSettings({ ...settings,
              localH3: { ...h3, defaults: { ...h3.defaults, ...data } } })} />
            {(['steps', 'seed', 'loraStrength'] as const).map(name =>
              <label key={name}>{t[name]}<input type="number" step="any" value={h3.defaults[name]}
                onChange={e => setSettings({ ...settings, localH3: { ...h3,
                  defaults: { ...h3.defaults, [name]: e.target.valueAsNumber } } })} /></label>)}
          </div>
          <div className="v2-actions"><Button onClick={() => run('health')}>{t.health}</Button></div>
          {health && <section>
            {health.checks.map(check => <p key={check.name}>
              <strong className={check.ok ? 'v2-pass' : 'v2-fail'}>{check.ok ? t.pass : t.fail}</strong>
              {' · '}{check.name} · {check.detail}</p>)}
            <details><summary>LoRA ({health.loras.length})</summary>{health.loras.map(name => <p key={name}>{name}</p>)}</details>
          </section>}
        </fieldset>}
        {!settings && <p role="status">{message || t.loading}</p>}
      </>}
    </div>
  </div>;
}
