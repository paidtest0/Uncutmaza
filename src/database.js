function buildQueryParams({ select = '*', filters = {}, or = '', order = '', limit = null, offset = null } = {}) {
  const qs = new URLSearchParams();
  qs.set('select', select);
  for (const [col, expr] of Object.entries(filters || {})) {
    if (expr !== undefined && expr !== null && expr !== '') {
      qs.set(col, expr);
    }
  }
  if (or) qs.set('or', or);
  if (order) qs.set('order', order);
  if (Number.isFinite(limit) && limit >= 0) qs.set('limit', String(limit));
  if (Number.isFinite(offset) && offset >= 0) qs.set('offset', String(offset));
  return qs.toString();
}

export function createDb(env) {
  const baseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = String(env.SUPABASE_ANON_KEY || serviceKey).trim();
  const isJwtServiceKey = serviceKey.split('.').length === 3;

  async function rest(path, options = {}) {
    const url = `${baseUrl}/rest/v1/${path}`;
    const headers = new Headers(options.headers || {});
    headers.set('apikey', serviceKey);
    if (isJwtServiceKey) {
      headers.set('Authorization', `Bearer ${serviceKey}`);
    }
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(url, { ...options, headers });
    let count = null;
    const rangeHeader = res.headers.get('content-range');
    if (rangeHeader && rangeHeader.includes('/')) {
      const totalPart = rangeHeader.split('/')[1];
      if (totalPart && totalPart !== '*') {
        count = Number.parseInt(totalPart, 10);
      }
    }

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!res.ok) {
      const msg = parsed?.message || parsed?.error || parsed?.hint || `Database error (${res.status})`;
      return { data: null, count: 0, error: { message: msg, status: res.status, raw: parsed } };
    }

    return { data: parsed, count: count ?? (Array.isArray(parsed) ? parsed.length : 0), error: null };
  }

  return {
    url: baseUrl,
    anonKey,
    serviceKey,

    async select(table, opts = {}) {
      const qs = buildQueryParams(opts);
      const headers = {};
      if (opts.countExact) headers.Prefer = 'count=exact';
      return rest(`${table}?${qs}`, { method: 'GET', headers });
    },

    async selectOne(table, opts = {}) {
      const res = await this.select(table, { ...opts, limit: 1 });
      if (res.error) return { data: null, error: res.error };
      return { data: Array.isArray(res.data) ? (res.data[0] || null) : res.data, error: null };
    },

    async insert(table, payload) {
      return rest(table, {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(payload),
      });
    },

    async update(table, filters, payload) {
      const qs = new URLSearchParams();
      for (const [col, expr] of Object.entries(filters || {})) {
        if (expr !== undefined && expr !== null && expr !== '') qs.set(col, expr);
      }
      return rest(`${table}?${qs.toString()}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(payload),
      });
    },

    async upsert(table, payload, onConflict = 'id') {
      const qs = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
      return rest(`${table}${qs}`, {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(payload),
      });
    },

    async remove(table, filters) {
      const qs = new URLSearchParams();
      for (const [col, expr] of Object.entries(filters || {})) {
        if (expr !== undefined && expr !== null && expr !== '') qs.set(col, expr);
      }
      return rest(`${table}?${qs.toString()}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=representation' },
      });
    },

    async rpc(fnName, args = {}) {
      return rest(`rpc/${fnName}`, {
        method: 'POST',
        body: JSON.stringify(args),
      });
    },
  };
}
