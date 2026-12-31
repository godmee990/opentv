import { apiRequest as request } from './client';
import { apiFetch } from './transport';

export type StudioRole = 'member' | 'admin';
export interface StudioSession { enabled: boolean; authenticated: boolean; role: StudioRole | null }

export const studioAuth = {
  status: () => request<StudioSession>('/v2/auth/status', { credentials: 'include', cache: 'no-store' }),
  logout: () => request('/v2/auth/logout', { method: 'POST', credentials: 'include', body: '{}' }),
  async login(password: string): Promise<{ role?: StudioRole; remainingAttempts?: number; retryAfterSec?: number }> {
    const response = await apiFetch('/v2/auth/login', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!response.ok && ![401, 429].includes(response.status)) throw new Error('Sign in unavailable');
    return response.json();
  },
};
