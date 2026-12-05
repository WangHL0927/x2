import { productName } from '../shared/index.ts';
import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { credentialHash } from './auth.ts';
import type { Actor } from './auth.ts';
import type { Database } from '../shared/index.ts';
import { ApiError } from '../shared/index.ts';
import { nameInput, parse } from '../shared/index.ts';
import { dummyPasswordHash, hashPassword, newPasswordInput, passwordInput, usernameInput, verifyPassword } from './passwords.ts';

const sessionMaxAge = 30 * 24 * 60 * 60;
const cookieName = productName + '_session';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const loginInput = z.object({ username: usernameInput, password: passwordInput, tenant: nameInput.default('default') });
const changePasswordInput = z.object({ current_password: z.string(), new_password: newPasswordInput });

const invalidCredentials = () => new ApiError('invalid_credentials', '用户名或密码不正确');
const invalidSession = () => new ApiError('invalid_session', '登录已失效，请重新登录');

export function sessionCookie(token: string, secure: boolean) {
  const age = token ? sessionMaxAge : 0;
  return `${cookieName}=${token}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function readSessionToken(cookies: string | undefined) {
  const prefix = cookieName + '=';
  const token = cookies?.split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
  return token && tokenPattern.test(token) ? token : null;
}

export function assertSameOrigin(request: FastifyRequest, secure: boolean) {
  const { origin, host } = request.headers;
  const protocol = secure ? 'https' : request.protocol;
  if (origin && host && URL.canParse(`${protocol}://${host}`) &&
      origin === new URL(`${protocol}://${host}`).origin) return;
  throw new ApiError('invalid_origin', '请求来源与服务不同源');
}

export async function authenticateSession(db: Database, token: string): Promise<Actor> {
  const user = await db.one<{ id: string; name: string; tenant_id: string }>(`
    select u.id, u.username as name, u.tenant_id
    from session s join app_user u on u.id = s.user_id
    where s.token_hash = $1 and s.expires_at > now()`, [credentialHash(token)]);
  if (!user) throw invalidSession();
  return { ...user, principal_type: 'user' };
}

export function requireSessionUser(actor: Actor) {
  if (actor.principal_type !== 'user' || actor.key_id) throw new ApiError('session_required', '请先登录');
  return { username: actor.name };
}

export async function deleteSession(db: Database, token: string) {
  await db.query('delete from session where token_hash = $1', [credentialHash(token)]);
}

export function createSessionActions(db: Database) {
  const windowMs = 15 * 60 * 1000;
  const maxFailures = 5;
  type Attempts = { failedAt: number[]; lockedUntil: number };
  // ponytail: counters live in one process's memory and reset when the service restarts.
  const attempts = new Map<string, Attempts>();
  let nextSweep = 0;

  function rejectIfLocked(keys: string[], now: number) {
    const until = Math.max(...keys.map(key => attempts.get(key)?.lockedUntil ?? 0));
    if (until <= now) return;
    const error = new ApiError('login_rate_limit', '登录尝试过多，请稍后重试');
    error.body.details.retry_after_seconds = Math.ceil((until - now) / 1000);
    throw error;
  }

  function failed(keys: string[], now: number, error = invalidCredentials()): never {
    rejectIfLocked(keys, now);
    for (const key of keys) {
      const previous = attempts.get(key);
      const current = previous?.lockedUntil ? [] : previous?.failedAt ?? [];
      const failedAt = [...current.filter(time => time > now - windowMs), now];
      attempts.set(key, { failedAt, lockedUntil: failedAt.length >= maxFailures ? now + windowMs : 0 });
    }
    rejectIfLocked(keys, now);
    throw error;
  }

  function attemptKeys(ip: string, now: number, tenant?: string, username?: string) {
    if (now >= nextSweep) {
      for (const [key, entry] of attempts) {
        if (entry.lockedUntil <= now && (entry.failedAt.at(-1) ?? 0) <= now - windowMs) attempts.delete(key);
      }
      nextSweep = now + windowMs;
    }
    return [`ip:${ip}`, ...(username && tenant ? [`username:${tenant}:${username}`] : [])];
  }

  async function login(ip: string, raw: unknown, previousToken: string | null) {
    const now = Date.now();
    const data = raw as { username?: unknown; tenant?: unknown } | null;
    const username = usernameInput.safeParse(data?.username);
    const tenant = nameInput.safeParse(data?.tenant ?? 'default');
    const keys = attemptKeys(ip, now, tenant.data, username.data);
    rejectIfLocked(keys, now);

    const input = loginInput.safeParse(raw);
    if (!input.success) failed(keys, now);
    const user = await db.one<{ id: string; password_hash: string }>(`
      select u.id, u.password_hash from app_user u join tenant t on t.id = u.tenant_id
      where u.username = $1 and t.name = $2 and u.password_hash is not null`,
    [input.data.username, input.data.tenant]);
    const valid = await verifyPassword(input.data.password, user?.password_hash ?? dummyPasswordHash);
    if (!user || !valid) failed(keys, Date.now());
    rejectIfLocked(keys, Date.now());

    const token = randomBytes(32).toString('base64url');
    const issued = await db.tx(async client => {
      // Serialize issuance with a password reset and recheck the credential that was verified.
      const { rows: [active] } = await client.query<{ username: string }>(`
        select username from app_user
        where id = $1 and password_hash = $2 for update`, [user.id, user.password_hash]);
      if (!active) return null;
      await client.query(`
        insert into session (token_hash, user_id, expires_at)
        values ($1, $2, now() + $3::int * interval '1 second')`, [credentialHash(token), user.id, sessionMaxAge]);
      if (previousToken) await client.query('delete from session where token_hash = $1', [credentialHash(previousToken)]);
      return active;
    });
    if (!issued) failed(keys, Date.now());
    return { token, user: issued };
  }

  async function changePassword(ip: string, actor: Actor, token: string, raw: unknown) {
    const { current_password, new_password } = parse(changePasswordInput, raw);
    const tokenHash = credentialHash(token);
    await db.tx(async client => {
      // Share the user lock with login and password reset, then recheck the session under that lock.
      const { rows: [user] } = await client.query<{ username: string; tenant: string; password_hash: string | null }>(`
        select u.username, t.name as tenant, u.password_hash from app_user u join tenant t on t.id = u.tenant_id
        where u.id = $1 for update of u`, [actor.id]);
      if (!user) throw invalidSession();
      const session = await client.query(`
        select 1 from session where token_hash = $1 and user_id = $2 and expires_at > now()`, [tokenHash, actor.id]);
      if (!session.rowCount) throw invalidSession();

      const now = Date.now();
      const keys = attemptKeys(ip, now, user.tenant, user.username);
      rejectIfLocked(keys, now);
      const current = passwordInput.safeParse(current_password);
      const valid = current.success && user.password_hash && await verifyPassword(current.data, user.password_hash);
      if (!valid) failed(keys, Date.now(), new ApiError('wrong_password', '当前密码不正确'));
      rejectIfLocked(keys, Date.now());

      await client.query('update app_user set password_hash = $1 where id = $2', [await hashPassword(new_password), actor.id]);
      await client.query('delete from session where user_id = $1 and token_hash <> $2', [actor.id, tokenHash]);
    });
  }

  return { login, changePassword };
}
