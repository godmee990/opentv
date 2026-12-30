import { visualStyles, type VisualStyle } from '@shared/v2/visual-style';
import { useI18n } from '@/store/useI18n';
import { canvasButton } from './CanvasField';

export function VisualStyleSelect({ value, resolved, change }: {
  value?: VisualStyle; resolved: VisualStyle; change: (style: VisualStyle) => void;
}) {
  const t = useI18n().canvasAdult;
  return <label>{t.style}<select {...canvasButton} aria-label={t.style} value={value ?? 'auto'}
    onChange={event => change(event.target.value as VisualStyle)}>
    {visualStyles.map(style => <option key={style} value={style}>
      {style === 'auto' && resolved !== 'auto' && (!value || value === 'auto') && t.styles[resolved] + ' · '}{t.styles[style]}
    </option>)}
  </select></label>;
}
