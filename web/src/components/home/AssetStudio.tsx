import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { CreativeDefaults } from '@shared/v2/types';
import type { Lora } from '@shared/v2/lab';
import { v2 } from '../../api/v2';
import { buildSettingsPath } from '../../router/paths';
import { useI18n } from '../../store/useI18n';
import { ActionKB } from '../../v2/ActionKB';
import { AuditDrawer } from '../../v2/AuditLog';
import { LoraLab } from '../../v2/LoraLab';

export default function AssetStudio({ tab, openLab }: { tab: 'loras' | 'actions'; openLab: () => void }) {
  const t = useI18n().v2;
  const navigate = useNavigate();
  const [settings, setSettings] = useState<CreativeDefaults>();
  const [error, setError] = useState('');
  const [trace, setTrace] = useState('');
  const [reference, setReference] = useState<{ assetId: string; lora?: Lora }>();
  useEffect(() => {
    v2.creativeDefaults().then(setSettings).catch(err => setError(err.message));
  }, []);
  useEffect(() => {
    if (tab === 'actions') setReference(undefined);
  }, [tab]);
  if (!settings) return <p role="status">{error || t.loading}</p>;
  return <div className="v2-studio">
    {tab === 'actions' ? <ActionKB model={settings.openrouter.sensitiveModel || settings.openrouter.defaultModel}
      openTrace={setTrace} openLab={(assetId, lora) => {
        setReference({ assetId, lora });
        openLab();
      }} /> : <LoraLab settings={settings} reference={reference} openTrace={setTrace}
        configure={() => void navigate(buildSettingsPath('v2'))} />}
    {trace && <AuditDrawer trace={trace} onClose={() => setTrace('')} />}
  </div>;
}
