import { AsyncLocalStorage } from 'node:async_hooks';
import { isIP } from 'node:net';
import type { Context, Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { routePath } from 'hono/route';
import { hostedApiPrefix, standaloneApiPrefix } from '../../shared/api-prefix.ts';
import { checkStudioSource, isLoopback, peerSocket, rejectSource, studioOrigin } from '../request-guard.ts';
import { authStore, equalSecret, signSessionToken, verifyPassword, verifySessionToken, type AuthConfig, type Role } from './auth.ts';

const cookie = 'opentv_session';
const scope = new AsyncLocalStorage<Role>();
export function memberRequest() {
  return scope.getStore() === 'member';
}

function clientIp(c: Context) {
  const address = peerSocket(c)?.remoteAddress;
  if (isLoopback(address)) {
    const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0].trim();
    if (ip && isIP(ip)) return ip;
  }
  return address || 'unknown';
}

function roleOf(c: Context, config: AuthConfig): Role | null {
  const token = c.req.header('x-opentv-local-token');
  if (token && config.localOpsToken && equalSecret(token, config.localOpsToken)) return 'admin';
  return verifySessionToken(getCookie(c, cookie) ?? '', config.sessionSecret, config.tokenVersion ?? 0)?.role ?? null;
}

function sessionCookie(c: Context, value: string, maxAge: number) {
  const secure = studioOrigin(c.req.raw)?.startsWith('https://');
  setCookie(c, cookie, value, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge, secure });
}

async function adminOnly(c: Context, path: string) {
  if (c.req.method === 'GET' && /^\/v2\/runpod\/(status|offers)$/.test(path)) return false;
  if (c.req.method === 'POST' && /^\/v2\/runpod\/(provision|reconnect|touch|terminate)$/.test(path)) return false;
  if (path === '/v2/settings') return true;
  if (/^\/(mcp|diagnostics|v2\/runpod|v2\/h3\/ssh)(\/|$)/.test(path)) return true;
  if (['GET', 'HEAD'].includes(c.req.method)) return false;
  if (/^\/(settings|providers|skills|agents\/custom|agent-models|account|billing)(\/|$)/.test(path)) return true;
  if (/^\/v2\/(settings|prompts|civitai|loras|openrouter|llm-logs)(\/|$)/.test(path)) return true;
  if (/^\/(projects\/link|local-h3\/(connect|start|stop)|voice-companion\/(local-models|legacy-services))/.test(path)) return true;
  if ((path === '/projects' && c.req.method === 'POST') ||
      (/^\/projects\/[^/]+$/.test(path) && ['PATCH', 'PUT'].includes(c.req.method))) {
    const body = await c.req.json<Record<string, unknown>>().catch((error): Record<string, unknown> => ({ invalidJson: String(error) }));
    return !!body && ('rootDir' in Object(body) || 'linkedExternal' in Object(body));
  }
  return false;
}

export function studioAccess(app: Hono, dir: string) {
  const read = authStore(dir);
  const failures = new Map<string, number[]>();
  const windowMs = 300_000;
  const base = standaloneApiPrefix + '/v2/auth';
  const authRoutes = new Set(['GET ' + base + '/status', 'POST ' + base + '/login', 'POST ' + base + '/logout']);
  const requests = new WeakMap<Request, AuthConfig>();
  app.use('*', async (c, next) => {
    let config;
    try {
      config = read();
    } catch {
      return c.json({ error: 'Access configuration unavailable' }, 503);
    }
    if (!config) return next();
    const { method, path } = c.req;
    const upgrade = !!c.req.header('upgrade');
    const api = /^\/(api|projects|mcp|covers|stills|media|files)(\/|$)/.test(path);
    if (!upgrade && !api && ['GET', 'HEAD'].includes(method) && routePath(c, -1) === '/*') return next();
    c.header('Cache-Control', 'private, no-store');
    if (!checkStudioSource(c)) return rejectSource(c);
    if (!upgrade && authRoutes.has(method + ' ' + path)) {
      requests.set(c.req.raw, config);
      return next();
    }
    const role = roleOf(c, config);
    const route = path.startsWith(hostedApiPrefix + '/') ? path.slice(hostedApiPrefix.length) : path.replace(/^\/api\//, '/');
    if (!role) {
      if (!upgrade && method === 'GET' && route === '/health') return c.json({ ok: true });
      return c.json({ error: 'Authentication required', code: 'auth_required' }, 401);
    }
    if (role === 'member' && await adminOnly(c, route)) {
      return c.json({ error: 'Admin permission required', code: 'admin_required' }, 403);
    }
    await scope.run(role, next);
    if (method !== 'GET' || route !== '/v2/canvas-adult/last-frame' || c.res.status !== 200) {
      c.header('Cache-Control', 'private, no-store');
    }
  });

  return () => {
    app.get(base + '/status', c => {
      const config = requests.get(c.req.raw);
      const role = config ? roleOf(c, config) : 'admin';
      return c.json({ enabled: !!config, authenticated: !!role, role }, 200, { 'Cache-Control': 'no-store' });
    });
    app.post(base + '/logout', c => {
      sessionCookie(c, '', 0);
      return c.json({ ok: true });
    });
    app.post(base + '/login', async c => {
      const config = requests.get(c.req.raw);
      if (!config) return c.json({ ok: true, role: 'admin' });
      const body = await c.req.json<Record<string, unknown>>().catch((error): Record<string, unknown> => ({ invalidJson: String(error) }));
      const password = typeof body?.password === 'string' ? body.password : '';
      const ip = clientIp(c);
      const now = Date.now();
      for (const [key, times] of failures) {
        if (times[times.length - 1] <= now - windowMs) failures.delete(key);
      }
      const recent = (failures.get(ip) ?? []).filter(time => time > now - windowMs);
      if (recent.length >= 5) {
        const retryAfterSec = Math.ceil((recent[0] + windowMs - now) / 1000);
        c.header('Retry-After', String(retryAfterSec));
        return c.json({ error: 'Too many attempts', retryAfterSec }, 429);
      }
      let role: Role | undefined;
      if (password && config.adminPasswordHash && verifyPassword(password, config.adminPasswordHash)) role = 'admin';
      else if (password && config.memberPasswordHash && verifyPassword(password, config.memberPasswordHash)) {
        role = config.adminPasswordHash ? 'member' : 'admin';
      }
      if (!role) {
        failures.set(ip, [...recent, now]);
        return c.json({ error: 'Invalid password', remainingAttempts: 4 - recent.length }, 401);
      }
      failures.delete(ip);
      const ttl = Math.floor((config.sessionTtlDays ?? 7) * 86400);
      const token = signSessionToken({ role, exp: Math.floor(now / 1000) + ttl, ver: config.tokenVersion ?? 0 }, config.sessionSecret);
      sessionCookie(c, token, ttl);
      return c.json({ ok: true, role });
    });
  };
}
