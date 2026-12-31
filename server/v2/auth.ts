import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface AuthConfig {
  enabled: boolean;
  sessionSecret: string;
  sessionTtlDays?: number;
  tokenVersion?: number;
  memberPasswordHash?: string;
  adminPasswordHash?: string;
  localOpsToken?: string;
}

export type Role = 'member' | 'admin';
interface Session { role: Role; exp: number; ver: number }

export function hashPassword(plain: string): string {
  const salt = randomBytes(16);
  return ['scrypt', salt.toString('hex'), scryptSync(plain, salt, 64).toString('hex')].join('$');
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  const match = /^scrypt\$([\da-f]{32})\$([\da-f]{128})$/i.exec(storedHash);
  return !!match && timingSafeEqual(scryptSync(plain, Buffer.from(match[1], 'hex'), 64), Buffer.from(match[2], 'hex'));
}

function signature(payload: string, secret: string) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function equalSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// exp is Unix time in seconds.
export function signSessionToken(session: Session, secret: string) {
  const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
  return payload + '.' + signature(payload, secret);
}

export function verifySessionToken(token: string, secret: string, currentVer: number): Session | null {
  const parts = token.split('.');
  if (parts.length !== 2 || !equalSecret(signature(parts[0], secret), parts[1])) return null;
  try {
    const session = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    return (session?.role === 'admin' || session?.role === 'member') && session.ver === currentVer &&
      Number.isSafeInteger(session.exp) && session.exp > Date.now() / 1000 ? session : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function authStore(dir: string) {
  const file = join(dir, 'auth.json');
  let revision = '';
  let saved: AuthConfig | undefined;
  return () => {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) {
      revision = '';
      return undefined;
    }
    const next = [stat.mtimeMs, stat.ctimeMs, stat.size, stat.ino].join('/');
    if (next !== revision) {
      const value: AuthConfig = JSON.parse(readFileSync(file, 'utf8'));
      if (value.enabled === true && (typeof value.sessionSecret !== 'string' ||
          !/^[a-f\d]{32,}$/i.test(value.sessionSecret) ||
          !Number.isSafeInteger(value.tokenVersion ?? 0) ||
          !Number.isSafeInteger(Math.floor((value.sessionTtlDays ?? 7) * 86400)) ||
          (value.sessionTtlDays ?? 7) * 86400 < 1)) throw new Error('Invalid session configuration');
      saved = value.enabled === true ? value : undefined;
      revision = next;
    }
    return saved;
  };
}
