import { outputSize, qualityKeys, qualityPresets, type QualityPreset } from '@shared/v2/quality';
import { useI18n } from '../store/useI18n';

type Output = { qualityPreset: QualityPreset; durationSec: number };

export function OutputQuality({ value, patch, hideDuration }: {
  hideDuration?: boolean; value: Output; patch: (data: Partial<Output>) => void;
}) {
  const t = useI18n().v2;
  return <>
    <label className="v2-quality">{t.qualityPreset}
      <select name="qualityPreset" value={value.qualityPreset ?? 'fast'}
        onChange={event => patch(outputSize(qualityKeys[event.target.selectedIndex]))}>
        {qualityKeys.map(key => <option key={key} value={key}>
          {t.qualities[key]} · {qualityPresets[key].width}×{qualityPresets[key].height}
        </option>)}
      </select>
    </label>
    {!hideDuration && <label>{t.durationSec}<input type="number" name="durationSec" required min="1" max="15" step="1"
      value={value.durationSec} onChange={event => {
        if (event.target.validity.valid) patch({ durationSec: event.target.valueAsNumber });
      }} /></label>}
  </>;
}
