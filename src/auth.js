import { errorResponse, jsonResponse, readJson, sanitizeText } from './utils.js';
import { requireAuth } from './security.js';

async function syncOwnerRoleIfMatched(db, env, user, profile) {
  const ownerEmail = String(env.OWNER_EMAIL || '').trim().toLowerCase();
  const userEmail = String(user?.email || '').trim().toLowerCase();
  if (!ownerEmail || !userEmail || userEmail !== ownerEmail) return profile;

  if (!profile) {
    const uname = `owner_${String(user.id || '').replace(/-/g, '').slice(0, 8)}`;
    const { data } = await db.upsert(
      'profiles',
      {
        id: user.id,
        username: uname,
        display_name: 'Owner',
        email: userEmail,
        role: 'owner',
      },
      'id'
    );
    return data?.[0] || profile;
  }

  if (profile.role !== 'owner') {
    const { data } = await db.update('profiles', { id: `eq.${user.id}` }, { role: 'owner' });
    if (data?.[0]) return data[0];
  }
  return profile;
}

async function fetchProfileWithUserJwt(db, userId, accessToken) {
  try {
    const res = await fetch(`${db.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`, {
      headers: {
        apikey: db.anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!res.ok) return null;
    const rows = await res.json().catch(() => []);
    return Array.isArray(rows) ? (rows[0] || null) : null;
  } catch {
    return null;
  }
}

function buildPermissions(profile) {
  const role = profile?.role || 'user';
  return {
    role,
    is_staff: ['moderator', 'admin', 'owner'].includes(role),
    is_admin: ['admin', 'owner'].includes(role),
    is_owner: role === 'owner',
  };
}

export function registerAuthRoutes(router) {
  router.post('/api/auth/login', async (request, ctx) => {
    if (!ctx.db.url || !ctx.db.anonKey) {
      return errorResponse('Missing SUPABASE_URL or SUPABASE_ANON_KEY in Cloudflare.', 500, 'CONFIG_ERROR');
    }

    const body = await readJson(request);
    if (!body) return errorResponse('Invalid JSON payload.');

    const email = sanitizeText(body.email, 150).toLowerCase();
    const password = String(body.password || '');
    if (!email || !password) return errorResponse('Email and password are required.');

    const res = await fetch(`${ctx.db.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: ctx.db.anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      const exactErr = data.error_description || data.msg || data.message || data.error || 'Invalid email or password.';
      return errorResponse(exactErr, 401, 'AUTH_FAILED');
    }

    let { data: profile, error: profErr } = await ctx.db.selectOne('profiles', {
      filters: { id: `eq.${data.user.id}` },
    });

    if (!profile) {
      profile = await fetchProfileWithUserJwt(ctx.db, data.user.id, data.access_token);
    }

    if (profErr && !profile) {
      return errorResponse(`SUPABASE_SERVICE_ROLE_KEY error: ${profErr.message}`, 500, 'DB_KEY_ERROR');
    }

    profile = await syncOwnerRoleIfMatched(ctx.db, ctx.env, data.user, profile);

    if (profile?.is_banned) {
      return errorResponse('Your account is suspended.', 403, 'ACCOUNT_BANNED');
    }

    return jsonResponse({
      ok: true,
      session: {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_in: data.expires_in,
      },
      user: data.user,
      profile,
      permissions: buildPermissions(profile),
    });
  });

  router.post('/api/auth/refresh', async (request, ctx) => {
    const body = await readJson(request);
    const refreshToken = String(body?.refresh_token || '');
    if (!refreshToken) return errorResponse('Refresh token required.', 400);

    const res = await fetch(`${ctx.db.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: {
        apikey: ctx.db.anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      return errorResponse('Session expired. Please login again.', 401);
    }

    return jsonResponse({
      ok: true,
      session: {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_in: data.expires_in,
      },
    });
  });

  router.get('/api/auth/me', async (_request, ctx) => {
    const err = requireAuth(ctx);
    if (err) return err;

    const profile = await syncOwnerRoleIfMatched(ctx.db, ctx.env, ctx.auth.user, ctx.auth.profile);
    return jsonResponse({
      ok: true,
      user: ctx.auth.user,
      profile,
      permissions: buildPermissions(profile),
    });
  });
}
