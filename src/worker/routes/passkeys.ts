import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { PasskeyInfo } from '../../shared/types';
import { audit, writeAudit } from '../audit';
import { issueCookie, readToken, requireAuth, requireUser, signToken, USER_SESSION_MS } from '../auth';
import { b64urlDecode, b64urlEncode } from '../crypto';
import { apiError, type AppEnv } from '../env';

const RP_NAME = '活動報到系統';
const CHALLENGE_COOKIE = 'ck_pk';
const CHALLENGE_PATH = '/api/auth/passkey';
const CHALLENGE_MS = 5 * 60_000;

type Purpose = 'register' | 'login';

interface PasskeyRow {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

const toInfo = (r: PasskeyRow): PasskeyInfo => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at });

const DEVICES: Array<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android 裝置'],
  [/Windows/, 'Windows 電腦'],
  [/Macintosh/, 'Mac'],
  [/CrOS/, 'Chromebook'],
  [/Linux/, 'Linux 電腦'],
];

const deviceName = (ua = '') => DEVICES.find(([re]) => re.test(ua))?.[1] ?? '其他裝置';

const userHandle = (userId: string) => Uint8Array.from(new TextEncoder().encode(userId));

function relyingParty(c: Context<AppEnv>) {
  const url = new URL(c.req.url);
  return { rpID: url.hostname, origin: url.origin };
}

async function issueChallenge(c: Context<AppEnv>, purpose: Purpose, challenge: string, userId?: string) {
  const exp = Date.now() + CHALLENGE_MS;
  setCookie(c, CHALLENGE_COOKIE, await signToken(c.env.SESSION_SECRET, { purpose, challenge, userId, exp }), {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: CHALLENGE_PATH,
    expires: new Date(exp),
  });
}

async function takeChallenge(c: Context<AppEnv>, purpose: Purpose, userId?: string): Promise<string | null> {
  const token = getCookie(c, CHALLENGE_COOKIE);
  deleteCookie(c, CHALLENGE_COOKIE, { path: CHALLENGE_PATH, secure: true, httpOnly: true, sameSite: 'Strict' });
  const p = await readToken(c.env.SESSION_SECRET, token, Date.now());
  return p && p.purpose === purpose && p.userId === userId && typeof p.challenge === 'string' ? p.challenge : null;
}

const challengeExpired = (c: Context<AppEnv>) => apiError(c, 400, 'challenge_expired', '驗證逾時，請再試一次');

export const passkeyRoutes = new Hono<AppEnv>()
  .post('/auth/passkey/register-options', requireAuth, requireUser(), async c => {
    const id = c.get('auth').id;
    const [u, existing] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT username, name FROM users WHERE id = ?').bind(id),
      c.env.DB.prepare('SELECT id, transports FROM user_passkeys WHERE user_id = ?').bind(id),
    ]);
    const user = u.results[0] as { username: string; name: string };
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: relyingParty(c).rpID,
      userID: userHandle(id),
      userName: user.username,
      userDisplayName: user.name,
      attestationType: 'none',
      excludeCredentials: (existing.results as Array<{ id: string; transports: string | null }>).map(r => ({
        id: r.id,
        transports: r.transports?.split(','),
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    await issueChallenge(c, 'register', options.challenge, id);
    return c.json(options);
  })
  .post('/auth/passkey/register', requireAuth, requireUser(), async c => {
    const id = c.get('auth').id;
    const challenge = await takeChallenge(c, 'register', id);
    if (!challenge) return challengeExpired(c);
    const response = await c.req.json<RegistrationResponseJSON>().catch(() => null);
    const { rpID, origin } = relyingParty(c);
    const v = response && await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    }).catch(() => null);
    if (!v?.verified) return apiError(c, 400, 'passkey_invalid', '無法驗證這個通行金鑰，請再試一次');
    const { credential } = v.registrationInfo;
    const row = await c.env.DB.prepare(
      `INSERT INTO user_passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING RETURNING id, name, created_at, last_used_at`,
    ).bind(
      credential.id,
      id,
      b64urlEncode(credential.publicKey),
      credential.counter,
      credential.transports?.join(',') || null,
      deviceName(c.req.header('user-agent')),
      Date.now(),
    ).first<PasskeyRow>();
    if (!row) return apiError(c, 409, 'passkey_exists', '這個通行金鑰已經新增過了');
    await audit(c, 'passkey_register', row.name);
    return c.json(toInfo(row), 201);
  })
  .post('/auth/passkey/login-options', async c => {
    const options = await generateAuthenticationOptions({ rpID: relyingParty(c).rpID, userVerification: 'required' });
    await issueChallenge(c, 'login', options.challenge);
    return c.json(options);
  })
  .post('/auth/passkey/login', async c => {
    const challenge = await takeChallenge(c, 'login');
    if (!challenge) return challengeExpired(c);
    const response = await c.req.json<AuthenticationResponseJSON>().catch(() => null);
    const pk = await c.env.DB.prepare(
      `SELECT p.id, p.user_id, p.public_key, p.counter, p.transports, p.name, u.disabled, u.session_ver
         FROM user_passkeys p JOIN users u ON u.id = p.user_id WHERE p.id = ?`,
    ).bind(typeof response?.id === 'string' ? response.id : '').first<{
      id: string; user_id: string; public_key: string; counter: number; transports: string | null; name: string; disabled: number; session_ver: number;
    }>();
    if (!response || !pk) return apiError(c, 401, 'passkey_not_found', '找不到這個通行金鑰，可能已被刪除，請改用密碼登入');
    const { rpID, origin } = relyingParty(c);
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: { id: pk.id, publicKey: b64urlDecode(pk.public_key)!, counter: pk.counter, transports: pk.transports?.split(',') },
    }).catch(() => null);
    if (!v?.verified || response.response.userHandle !== b64urlEncode(userHandle(pk.user_id))) {
      return apiError(c, 401, 'invalid', '通行金鑰驗證失敗，請再試一次');
    }
    if (pk.disabled) return apiError(c, 401, 'disabled', '此帳號已停用');
    const now = Date.now();
    await c.env.DB.prepare('UPDATE user_passkeys SET counter = ?, last_used_at = ? WHERE id = ?').bind(v.authenticationInfo.newCounter, now, pk.id).run();
    await writeAudit(c.env.DB, pk.user_id, 'passkey_login', pk.name);
    await issueCookie(c, { t: 'u', id: pk.user_id, ver: pk.session_ver, exp: now + USER_SESSION_MS });
    return c.json({ ok: true });
  })
  .get('/passkeys', requireAuth, requireUser(), async c => {
    const { results } = await c.env.DB.prepare(
      'SELECT id, name, created_at, last_used_at FROM user_passkeys WHERE user_id = ? ORDER BY created_at, rowid',
    ).bind(c.get('auth').id).all<PasskeyRow>();
    return c.json(results.map(toInfo));
  })
  .delete('/passkeys/:id', requireAuth, requireUser(), async c => {
    const row = await c.env.DB.prepare('DELETE FROM user_passkeys WHERE id = ? AND user_id = ? RETURNING name')
      .bind(c.req.param('id'), c.get('auth').id).first<{ name: string }>();
    if (!row) return apiError(c, 404, 'not_found', '找不到這個通行金鑰');
    await audit(c, 'passkey_delete', row.name);
    return c.json({ ok: true });
  });
