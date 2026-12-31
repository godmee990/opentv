import { createContext, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { StudioRole } from '../api/studio-auth';
import { useI18n } from '../store/useI18n';

export const StudioRoleContext = createContext<StudioRole | null>(null);

export function AccessBadge({ role }: { role: StudioRole }) {
  const { access } = useI18n();
  const [failed, setFailed] = useState(false);
  return <div className="studio-access-badge">
    <span>{access[role]}</span>
    <Button variant="plain" size="sm" onClick={() => {
      void import('../api/studio-auth').then(({ studioAuth }) => studioAuth.logout()).then(() => window.location.reload()).catch(() => setFailed(true));
    }}>{access.logout}</Button>
    {failed && <small role="alert">{access.unavailable}</small>}
  </div>;
}
