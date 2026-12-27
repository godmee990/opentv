import { useEffect, useState } from 'react';
import { storyboardTreatment } from '@shared/independent-storyboard';
import { storyboardPreview, type storyboardPlan } from '@shared/storyboard-plan';
import type { H3Profiles } from '@shared/h3-sections';
import type { CanvasNode } from '@shared/types';
import { isApiMounted } from '../../api/transport';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';

export function useStoryboardPreview(node: CanvasNode, plan: ReturnType<typeof storyboardPlan>, open: boolean) {
  const canvas = useAppStore(s => s.getActiveCanvas());
  const copy = useI18n();
  const [profiles, setProfiles] = useState<H3Profiles | null>();
  const local = open && plan?.local && !isApiMounted();
  useEffect(() => {
    if (!local) return;
    const controller = new AbortController();
    setProfiles(undefined);
    import('../../api/director-center').then(api => api.directorH3(undefined, controller.signal)).then(result => {
      if (!controller.signal.aborted) setProfiles(result.profiles);
    }, () => { if (!controller.signal.aborted) setProfiles(null); });
    return () => controller.abort();
  }, [local, node.id]);
  if (!canvas || !plan || !open) return '';
  if (local && !profiles) return profiles === null ? copy.lora.error : copy.lora.h3.pending;
  const treatment = storyboardTreatment(canvas, node, plan);
  const render = (choice: 'normal' | 'sensitive') =>
    storyboardPreview(plan, choice === 'sensitive', profiles?.[choice], node.data.loras);
  if (treatment !== 'auto') return render(treatment);
  return [copy.videoTreatment.auto + ' · ' + copy.lora.h3.pending,
    copy.videoTreatment.normal, render('normal'), copy.videoTreatment.sensitive, render('sensitive')].join('\n\n');
}
