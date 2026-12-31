import { useEffect, useState, type ReactNode } from 'react';
import Eye from 'open-design-ui/icons/eye-line';
import EyeOff from 'open-design-ui/icons/eye-off-line';
import { Button } from 'open-design-ui/button';
import { studioAuth, type StudioRole, type StudioSession } from '../api/studio-auth';
import { useAppStore } from '../store/useAppStore';
import { useI18n } from '../store/useI18n';
import { StudioRoleContext } from './StudioRole';

export function AuthGate({ children }: { children: ReactNode }) {
  const { access } = useI18n();
  const [session, update] = useState<StudioSession>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void studioAuth.status().then(value => {
      if (active) update(value);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  if (session?.authenticated) return <StudioRoleContext value={session.enabled ? session.role : null}>
    {children}
  </StudioRoleContext>;
  return <main className="studio-access" data-od-ui="" data-theme="dark" aria-busy={!session && !failed}>
    {failed && <div role="alert">{access.unavailable} <Button onClick={() => window.location.reload()}>{access.retry}</Button></div>}
    {session && <Login enter={role => update({ enabled: true, authenticated: true, role })} />}
  </main>;
}

function Login({ enter }: { enter: (role: StudioRole) => void }) {
  const { access } = useI18n();
  const setLocale = useAppStore(s => s.setLocale);
  const [visible, show] = useState(false);
  const [busy, pending] = useState(false);
  const [remaining, attempts] = useState<number>();
  const [wait, countdown] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wait) return;
    const timer = setTimeout(() => countdown(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  const Icon = visible ? EyeOff : Eye;
  return <form className="studio-access-panel" onSubmit={async e => {
    e.preventDefault();
    if (busy || wait) return;
    pending(true);
    setFailed(false);
    const input = e.currentTarget.elements.namedItem('password') as HTMLInputElement;
    try {
      const result = await studioAuth.login(input.value);
      if (result.role) return enter(result.role);
      attempts(result.remainingAttempts);
      countdown(result.retryAfterSec ?? 0);
      input.select();
    } catch {
      setFailed(true);
    } finally {
      pending(false);
    }
  }}>
    <div className="studio-access-language">
      <Button type="button" variant="plain" size="sm" onClick={() => setLocale('zh-CN', { persist: false })}>{access.chinese}</Button>
      <Button type="button" variant="plain" size="sm" onClick={() => setLocale('en-US', { persist: false })}>{access.english}</Button>
    </div>
    <h1>{access.title}</h1>
    <p>{access.subtitle}</p>
    <div className="studio-access-input">
      <input name="password" required type={visible ? 'text' : 'password'} autoComplete="current-password"
        aria-label={access.password} placeholder={access.password} />
      <Button type="button" variant="plain" aria-label={visible ? access.hide : access.show}
        onClick={() => show(!visible)}><Icon size={18} /></Button>
    </div>
    <div role="alert">{failed ? access.unavailable : wait ? access.wait.replace('{n}', String(wait))
      : remaining !== undefined && access.wrong.replace('{n}', String(remaining))}</div>
    <Button type="submit" variant="primary" disabled={busy || !!wait}>{access.login}</Button>
  </form>;
}
