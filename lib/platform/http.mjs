// HTTP handling for /api/platform/*. Closed unless LD_PLATFORM_ENABLED=true and the dedicated
// database role, data key and Neon host are configured. No setup or probe routes.
import { BodyTooLarge, readBody } from '../bounded-body.ts';
import { dataKey, hashPassword, newTotpSecret, open, otpauthUri, seal, token, tokenHash, validPassword, validToken, verifyPassword, verifyTotp } from './auth.mjs';
import { createEngine } from './engine.mjs';
import { loadState, PLATFORM_ORIGIN, refreshTexas, runAction, transaction } from './store.mjs';
import { texasLookup } from './texas.mjs';

const SESSION = '__Host-ld-platform';
const PENDING = '__Host-ld-platform-mfa';

export function platformConfig(env = process.env) {
  const key = dataKey(env);
  if (env.LD_PLATFORM_ENABLED !== 'true' || !key || !/^[a-z0-9.-]+\.neon\.tech$/i.test(env.LD_PROD_DB_HOST ?? '') ||
      (env.LD_PROD_DB_HOST ?? '').includes('-pooler.') || (env.LD_PLATFORM_DB_PASSWORD?.length ?? 0) < 24) return null;
  return { key };
}

const reply = (data, status = 200, cookies = []) => {
  const headers = new Headers({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return Response.json(data, { status, headers });
};
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
function readCookie(request, name) {
  const v = (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(name + '='))?.slice(name.length + 1);
  return validToken(v) ? v : null;
}

const pgStatus = { '42501': 403, '28000': 428, '23505': 409, '22023': 400, '23514': 400, 'P0002': 404, '54000': 429 };
function failure(error) {
  if (error?.status) return reply({ error: error.message, reverify: error.status === 428 }, error.status);
  const status = pgStatus[error?.code];
  if (status === 428) return reply({ error: 'Verify your authenticator code again to continue.', reverify: true }, 428);
  if (status === 409) return reply({ error: 'That record already exists or changed. Reload and try again.' }, 409);
  if (status) return reply({ error: status === 403 ? 'Not authorized for this operation.' : 'Request could not be completed.' }, status);
  return reply({ error: 'Operation failed. Try again later.' }, 500);
}

async function json(request) {
  if (request.headers.get('origin') !== PLATFORM_ORIGIN) throw Object.assign(new Error('Use the Ledger District website.'), { status: 403 });
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw Object.assign(new Error('JSON required.'), { status: 415 });
  try { return JSON.parse((await readBody(request, 32768)).toString('utf8')); }
  catch (error) { throw Object.assign(new Error(error instanceof BodyTooLarge ? 'Request too large.' : 'Invalid request.'), { status: error instanceof BodyTooLarge ? 413 : 400 }); }
}

const first = async (c, sql, args) => (await c.query(sql, args)).rows[0] ?? null;

export async function handlePlatform(request, action, env, deps) {
  const config = platformConfig(env);
  if (!config) return reply({ error: 'The client workspace is not open yet.' }, 503);
  const { connect } = deps;
  const engine = deps.engine ?? createEngine();
  const session = readCookie(request, SESSION);
  const sessionHash = session ? tokenHash(session) : '';
  try {
    if (request.method === 'GET' && action === 'state') {
      if (!session) return reply({ error: 'Sign in to continue.' }, 401);
      return reply(await loadState(connect, sessionHash, engine, env));
    }
    if (request.method !== 'POST') return reply({ error: 'Not found.' }, 404);
    const p = await json(request);

    if (action === 'login') {
      const email = typeof p.email === 'string' ? p.email.trim().toLowerCase().slice(0, 254) : '';
      const pending = token();
      const ok = await transaction(connect, '', async (c) => {
        const m = await first(c, 'SELECT member_id, password_hash, locked FROM ledger_district.platform_login_lookup($1)', [email]);
        const valid = await verifyPassword(p.password, m?.password_hash);
        if (!m || m.locked) return false;
        return (await first(c, 'SELECT ledger_district.platform_login_result($1, $2, $3) AS ok', [m.member_id, valid, tokenHash(pending)])).ok && valid;
      });
      if (!ok) return reply({ error: 'Email, password or account status not accepted.' }, 401);
      return reply({ mfa: true }, 200, [cookie(PENDING, pending, 300)]);
    }

    if (action === 'mfa') {
      const pending = readCookie(request, PENDING);
      if (!pending) return reply({ error: 'Sign in again.' }, 401);
      const fresh = token();
      const ok = await transaction(connect, '', async (c) => {
        const m = await first(c, 'SELECT member_id, email, mfa_secret FROM ledger_district.platform_mfa_material($1)', [tokenHash(pending)]);
        if (!m) return false;
        const step = verifyTotp(open(config.key, m.mfa_secret, 'mfa:' + m.member_id), p.code);
        if (step === null) return false;
        return (await first(c, 'SELECT ledger_district.platform_mfa_complete($1, $2, $3) AS ok', [tokenHash(pending), tokenHash(fresh), step])).ok;
      });
      if (!ok) return reply({ error: 'Authenticator code not accepted.' }, 401);
      return reply({ ok: true }, 200, [cookie(SESSION, fresh, 28800), cookie(PENDING, '', 0)]);
    }

    if (action === 'invite') {
      if (!validToken(p.invite)) return reply({ error: 'Invitation invalid or expired.' }, 400);
      const inviteHash = tokenHash(p.invite);
      if (p.step === 'accept') {
        if (!validPassword(p.password)) return reply({ error: 'Use a password of at least 12 characters.' }, 400);
        const result = await transaction(connect, '', async (c) => {
          const m = await first(c, 'SELECT member_id, email FROM ledger_district.platform_invite_material($1)', [inviteHash]);
          if (!m) return null;
          const secret = newTotpSecret();
          const stored = await first(c, 'SELECT ledger_district.platform_invite_accept($1, $2, $3) AS ok',
            [inviteHash, await hashPassword(p.password), seal(config.key, secret, 'mfa:' + m.member_id)]);
          return stored.ok ? { secret, otpauth: otpauthUri(secret, m.email) } : null;
        });
        return result ? reply(result) : reply({ error: 'Invitation invalid or expired.' }, 400);
      }
      if (p.step === 'complete') {
        const fresh = token();
        const ok = await transaction(connect, '', async (c) => {
          const m = await first(c, 'SELECT member_id, mfa_secret FROM ledger_district.platform_invite_material($1)', [inviteHash]);
          if (!m?.mfa_secret) return false;
          const step = verifyTotp(open(config.key, m.mfa_secret, 'mfa:' + m.member_id), p.code);
          if (step === null) return false;
          return (await first(c, 'SELECT ledger_district.platform_invite_complete($1, $2, $3) AS ok', [inviteHash, step, tokenHash(fresh)])).ok;
        });
        if (!ok) return reply({ error: 'Authenticator code not accepted.' }, 401);
        return reply({ ok: true }, 200, [cookie(SESSION, fresh, 28800)]);
      }
      return reply({ error: 'Invalid request.' }, 400);
    }

    if (!session) return reply({ error: 'Sign in to continue.' }, 401);

    if (action === 'reverify') {
      const ok = await transaction(connect, sessionHash, async (c) => {
        const actor = await first(c, 'SELECT ledger_district.platform_actor() AS id, ledger_district.platform_reverify_material() AS secret', []);
        if (!actor?.id || !actor.secret) return false;
        const step = verifyTotp(open(config.key, actor.secret, 'mfa:' + actor.id), p.code);
        return step !== null && (await first(c, 'SELECT ledger_district.platform_reverify($1) AS ok', [step])).ok;
      });
      return ok ? reply({ ok: true }) : reply({ error: 'Authenticator code not accepted.' }, 401);
    }
    if (action === 'logout') {
      await transaction(connect, sessionHash, (c) => c.query('SELECT ledger_district.platform_logout()'));
      return reply({ ok: true }, 200, [cookie(SESSION, '', 0)]);
    }
    if (action === 'action') {
      if (p.op === 'texas.refresh') {
        const key = env.TEXAS_COMPTROLLER_API_KEY;
        const lookup = deps.texasLookup ?? ((taxpayer) => texasLookup(taxpayer, { key }));
        if (!key && !deps.texasLookup) return reply({ error: 'Texas Comptroller API credential is not configured.' }, 503);
        return reply(await refreshTexas(connect, sessionHash, engine, p, lookup));
      }
      return reply(await runAction(connect, sessionHash, engine, p));
    }
    return reply({ error: 'Not found.' }, 404);
  } catch (error) {
    if (!error?.status && !error?.code) console.error(JSON.stringify({ event: 'platform_error', action, message: String(error?.message).slice(0, 160) }));
    return failure(error);
  }
}
