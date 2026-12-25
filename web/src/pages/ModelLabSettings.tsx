import { useState, type FormEvent } from 'react';
import { Button } from 'open-design-ui/button';
import { localPreferences } from '../store/preferences';
import { labEfforts, parameterLimits, type LabEffort, type LabParameter, type LabSettings } from '@shared/model-lab';
import { useI18n } from '../store/useI18n';

type Preset = { name: string; system: string };
export type Preferences = { settings: LabSettings; presets: Preset[]; modelId: string; efforts?: Record<string, LabEffort> };
export const storageKey = 'model-lab.v1';
const parameters = Object.keys(parameterLimits) as LabParameter[];

export function readPreferences(): Preferences {
  const empty = { settings: { system: '' }, presets: [], modelId: '' };
  try {
    const saved = JSON.parse(localPreferences().get(storageKey) ?? 'null');
    if (!saved || typeof saved.modelId !== 'string' || typeof saved.settings?.system !== 'string'
      || !Array.isArray(saved.presets) || !saved.presets.every((p: Preset) =>
        typeof p?.name === 'string' && typeof p.system === 'string')) return empty;
    const settings: LabSettings = { system: saved.settings.system };
    for (const key of parameters) {
      const value = saved.settings[key];
      const [min, max] = parameterLimits[key];
      if (Number.isFinite(value) && value >= min && value <= max &&
        (key !== 'max_tokens' || Number.isInteger(value))) settings[key] = value;
    }
    const efforts = Object.fromEntries(Object.entries(saved.efforts ?? {}).filter(([, v]) =>
      labEfforts.includes(v as LabEffort))) as Record<string, LabEffort>;
    return { settings, presets: saved.presets, modelId: saved.modelId, efforts };
  } catch {
    return empty;
  }
}

export function ModelLabSettings({ value, save, apply }: {
  value: Preferences;
  save: (presets: Preset[]) => void;
  apply: (settings: LabSettings) => void;
}) {
  const t = useI18n().modelLab;
  const builtins = [
    { name: t.general, system: t.generalPrompt },
    { name: t.writer, system: t.writerPrompt },
    { name: t.json, system: t.jsonPrompt },
  ];
  const all = [...builtins, ...value.presets];
  const [settings, setSettings] = useState(value.settings);
  const [selected, setSelected] = useState(() => all.findIndex(p => p.system === settings.system && !!p.system));
  const index = selected - builtins.length;
  const [name, setName] = useState(index >= 0 ? all[selected].name : '');
  const [duplicate, setDuplicate] = useState(false);

  function load(i: number) {
    setSelected(i);
    setDuplicate(false);
    setName(i >= builtins.length ? all[i].name : '');
    setSettings({ ...settings, system: all[i]?.system ?? '' });
  }

  function store(update: boolean) {
    const preset = { name: name.trim(), system: settings.system };
    if (all.some((p, i) => p.name === preset.name && (!update || i !== selected))) {
      setDuplicate(true);
      return;
    }
    setDuplicate(false);
    if (!update) setSelected(all.length);
    save(update ? value.presets.map((p, i) => i === index ? preset : p) : [...value.presets, preset]);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    apply(settings);
  }

  return <form className="lab-settings" onSubmit={submit}>
    <label>{t.preset}
      <select value={selected} onChange={e => load(Number(e.target.value))}>
        <option value={-1}>{t.custom}</option>
        {all.map((p, i) => <option key={i} value={i}>{p.name}</option>)}
      </select>
    </label>
    <label>{t.system}
      <textarea rows={5} maxLength={32768} value={settings.system} placeholder={t.blank}
        onChange={e => setSettings({ ...settings, system: e.target.value })} />
    </label>
    <div className="lab-row">
      <input aria-label={t.name} placeholder={t.name} maxLength={64} value={name}
        onChange={e => { setName(e.target.value); setDuplicate(false); }} />
      <Button variant="plain" type="button" disabled={!name.trim()} onClick={() => store(false)}>{t.save}</Button>
      {index >= 0 && <>
        <Button variant="plain" type="button" disabled={!name.trim()} onClick={() => store(true)}>{t.update}</Button>
        <Button variant="plain" type="button" onClick={() => {
          save(value.presets.filter((_, i) => i !== index));
          setSelected(-1);
          setName('');
          setDuplicate(false);
        }}>{t.remove}</Button>
      </>}
    </div>
    {duplicate && <span role="alert">{t.duplicate}</span>}
    <div className="lab-params">
      {parameters.map(key => {
        const [min, max] = parameterLimits[key];
        return <label key={key}>{t[key]}
          <input type="number" min={min} max={max} step={key === 'max_tokens' ? 1 : 'any'}
            name={key} placeholder={min + ' – ' + max} value={settings[key] ?? ''}
            onChange={e => setSettings({ ...settings, [key]: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
        </label>;
      })}
    </div>
    <small>{t.defaults}</small>
    <div className="lab-row">
      <Button variant="plain" type="button" onClick={() => { load(-1); setSettings({ system: '' }); }}>{t.reset}</Button>
      <Button variant="plain" type="submit" className="lab-primary">{t.apply}</Button>
    </div>
  </form>;
}
