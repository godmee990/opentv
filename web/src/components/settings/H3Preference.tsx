import { Button } from 'open-design-ui/button';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';

export function H3Preference() {
  const userSettings = useAppStore(s => s.userSettings);
  const updateUserSettings = useAppStore(s => s.updateUserSettings);
  const t = useI18n();
  return (
    <div className="otv-sc-row">
      <div className="otv-sc-row-info">
        <div className="otv-sc-row-label">{t.settings.preferRunPodH3}</div>
        <div className="otv-sc-row-desc">{t.settings.h3RoutingHint}</div>
      </div>
      <Button type="button" variant="plain" role="switch" className="otv-sc-switch"
        aria-checked={!!userSettings.preferRunPodH3} aria-label={t.settings.preferRunPodH3}
        onClick={() => void updateUserSettings({ preferRunPodH3: !userSettings.preferRunPodH3 })}>
        <span className="otv-sc-switch-thumb" />
      </Button>
    </div>
  );
}
