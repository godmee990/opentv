import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { AgentSession } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';

type Rating = NonNullable<AgentSession['contentRating']>;

export function ContentMode({ rating, onChange, disabled }: {
  rating: Rating; onChange: (rating: Rating) => void; disabled?: boolean;
}) {
  const t = useI18n();
  const adult = rating === 'adult';
  const next = { auto: 'normal', normal: 'adult', adult: 'auto' } as const;
  return (
    <Button variant="plain" type="button" data-content-rating={rating} disabled={disabled}
      className={adult ? 'otv-mode-status-chip is-confirm' : 'otv-mode-status-chip'}
      title={rating === 'auto' ? t.agentStatus.autoTitle : t.agentStatus[next[rating]]}
      onClick={() => onChange(next[rating])}>
      {t.agentStatus[rating]}
    </Button>
  );
}

export function SessionContentMode({ session, projectId, canvasId, agentId, modelId }: {
  session?: AgentSession | null; projectId?: string | null; canvasId?: string | null; agentId: string; modelId?: string;
}) {
  const [saving, setSaving] = useState(false);
  const change = async (contentRating: Rating) => {
    if (!projectId || saving) return;
    const store = useAppStore.getState();
    setSaving(true);
    try {
      if (session) await store.updateAgentSession(projectId, session.id, { contentRating });
      else await store.createSession(projectId, { agentId, modelId, canvasId: canvasId ?? undefined, contentRating });
    } catch (error) {
      store.pushToast(String(error), 'error');
    } finally {
      setSaving(false);
    }
  };
  return <ContentMode rating={session?.contentRating ?? 'auto'} onChange={change} disabled={saving || !projectId} />;
}
