import { DirectorCenter } from './DirectorCenter';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { H3Health, PublicSettings } from '@shared/v2/types';
import { v2 } from '../api/v2';
import { useI18n } from '../store/useI18n';
import { AuditLog } from './AuditLog';
import './studio.css';

export function StudioSettings() {
  const t = useI18n().v2;
  const [settings, setSettings] = useState<PublicSettings>();
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [health, setHealth] = useState<H3Health>();
  const [director, setDirector] = useState(false);
  const [slot, setSlot] = useState('');
  function openLogs(id: string, traceId: string) {
    setDirector(false);
    setSlot(id);
    setTrace(traceId);
  }
  const [trace, setTrace] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    v2.settings().then(setSettings).catch(error => setMessage(error.message));
  }, []);
  async function run(action: 'save' | 'test' | 'health' | 'models') {
    if (!settings) return;
    setBusy(true);
    setMessage('');
    try {
      const saved = await v2.save(settings, key);
      setSettings(saved);
      setKey('');
      if (action === 'save') setMessage(t.saved);
      if (action === 'test') openLogs('', (await v2.test()).traceId);
      if (action === 'health') setHealth(await v2.health());
      if (action === 'models') setModels((await v2.models()).models);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  const router = settings?.openrouter;
  const h3 = settings?.localH3;
  return <div className="otv-sc-page">
    <div className="otv-sc-page-inner otv-sc-page-inner--wide v2-studio">
      <div className="v2-actions">
        <Button variant={!director && trace === null ? 'primary' : 'secondary'} onClick={() => { setDirector(false); setTrace(null); }}>{t.config}</Button>
        <Button variant={trace !== null ? 'primary' : 'secondary'} onClick={() => openLogs('', '')}>{t.logs}</Button>
        <Button variant={director ? 'primary' : 'secondary'} onClick={() => {
          setTrace(null);
          setDirector(true);
        }}>{t.director}</Button>
      </div>
      {director ? <DirectorCenter openLogs={openLogs} /> :
        trace !== null ? <AuditLog key={slot} initialTrace={trace} slot={slot} /> : <>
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
            <datalist id="v2-models">{models.map(id => <option key={id} value={id} />)}</datalist>
          </div>
          <div className="v2-actions">
            <Button onClick={() => run('save')}>{t.save}</Button>
            <Button variant="secondary" onClick={() => run('models')}>{t.models}</Button>
            <Button variant="secondary" onClick={() => run('test')}>{t.test}</Button>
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
            {(['width', 'height', 'durationSec', 'steps', 'seed', 'loraStrength'] as const).map(name =>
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
