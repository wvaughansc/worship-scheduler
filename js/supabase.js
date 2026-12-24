// Small Supabase client for the static page: Google OAuth (implicit flow),
// session refresh, and PostgREST calls with the signed-in user's token.
// No external dependencies. Row level security does the real access checks.

const STORAGE_KEY = 'worship_scheduler_session_v1';

export class SupabaseClient {
  constructor(url, anonKey) {
    this.url = String(url || '').replace(/\/+$/, '');
    this.key = String(anonKey || '');
    this.session = null;
    this.refreshPromise = null;
  }

  // ----- Session -----

  loadSession() {
    try {
      this.session = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch (e) {
      this.session = null;
    }
    return this.session;
  }

  saveSession(session) {
    this.session = session || null;
    try {
      if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      else localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      // storage may be unavailable in private mode; keep session in memory
    }
  }

  // Read tokens returned in the URL hash after Google sign-in.
  captureRedirect() {
    const raw = String(location.hash || '').replace(/^#/, '');
    if (!raw) return false;
    const h = new URLSearchParams(raw);
    if (h.get('error') || h.get('error_description')) {
      try {
        sessionStorage.setItem('worship_scheduler_auth_error', h.get('error_description') || h.get('error'));
      } catch (e) {}
      history.replaceState(null, '', location.pathname + location.search);
      return false;
    }
    const accessToken = h.get('access_token');
    if (!accessToken) return false;
    this.saveSession({
      access_token: accessToken,
      refresh_token: h.get('refresh_token') || '',
      token_type: h.get('token_type') || 'bearer',
      expires_in: Number(h.get('expires_in') || 3600),
      expires_at: Date.now() + Number(h.get('expires_in') || 3600) * 1000,
    });
    history.replaceState(null, '', location.pathname + location.search);
    return true;
  }

  takeAuthError() {
    try {
      const msg = sessionStorage.getItem('worship_scheduler_auth_error') || '';
      sessionStorage.removeItem('worship_scheduler_auth_error');
      return msg;
    } catch (e) {
      return '';
    }
  }

  signInWithGoogle() {
    const redirect = location.origin + location.pathname;
    const url = `${this.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirect)}&scopes=email`;
    location.assign(url);
  }

  // One refresh at a time: the refresh token works once, so several calls
  // that need a new sign-in token share the same request instead of racing.
  refresh() {
    if (!this.session || !this.session.refresh_token) return Promise.resolve(null);
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.doRefresh().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  async doRefresh() {
    const refreshToken = this.session && this.session.refresh_token;
    if (!refreshToken) return null;
    let res;
    try {
      res = await fetch(`${this.url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: this.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    } catch (e) {
      return null;
    }
    if (!res.ok) {
      // Only clear the session if a newer sign-in has not replaced it.
      if (this.session && this.session.refresh_token === refreshToken) this.saveSession(null);
      return null;
    }
    const data = await res.json();
    this.saveSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token || refreshToken,
      token_type: data.token_type || 'bearer',
      expires_in: data.expires_in || 3600,
      expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    });
    return this.session;
  }

  async ensureSession() {
    if (!this.session || !this.session.access_token) return null;
    if (this.session.expires_at && Date.now() > this.session.expires_at - 60000) {
      this.session = this.session.refresh_token ? await this.refresh() : null;
    }
    return this.session;
  }

  async user() {
    const res = await fetch(`${this.url}/auth/v1/user`, {
      headers: { apikey: this.key, Authorization: `Bearer ${this.session.access_token}` },
    });
    if (!res.ok) return null;
    return res.json();
  }

  async signOut() {
    const token = this.session && this.session.access_token;
    this.saveSession(null);
    if (token) {
      try {
        await fetch(`${this.url}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: this.key, Authorization: `Bearer ${token}` },
        });
      } catch (e) {}
    }
  }

  // ----- PostgREST -----

  async request(method, pathAndQuery, body, prefer, retried = false) {
    await this.ensureSession();
    const token = (this.session && this.session.access_token) || this.key;
    const headers = {
      apikey: this.key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(`${this.url}/rest/v1/${pathAndQuery}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && !retried && this.session && this.session.refresh_token) {
      const refreshed = await this.refresh();
      if (refreshed) return this.request(method, pathAndQuery, body, prefer, true);
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch (e) {}
      const table = String(pathAndQuery || '').split('?')[0];
      const err = new Error(`Request failed (${res.status}) on ${table}: ${detail.slice(0, 300)}`);
      err.status = res.status;
      err.table = table;
      throw err;
    }
    if (res.status === 204) return null;
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (e) {
      return text;
    }
  }

  select(table, query = '') {
    return this.request('GET', `${table}${query ? `?${query}` : ''}`);
  }

  insert(table, rows) {
    return this.request('POST', table, rows, 'return=representation');
  }

  upsert(table, rows, onConflict, returning = true) {
    const q = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
    return this.request('POST', `${table}${q}`, rows, `resolution=merge-duplicates,return=${returning ? 'representation' : 'minimal'}`);
  }

  update(table, query, patch) {
    return this.request('PATCH', `${table}?${query}`, patch, 'return=representation');
  }

  delete(table, query) {
    return this.request('DELETE', `${table}?${query}`, undefined, 'return=minimal');
  }
}
