// ==UserScript==
// @name         Epic Games Playtime
// @namespace    local.epic-playtime
// @version      1.0.3
// @description  View Epic-reported PC game playtime directly on your Epic account page.
// @match        https://www.epicgames.com/account/*
// @match        https://www.epicgames.com/account
// @match        https://accounts.epicgames.com/account/*
// @match        https://accounts.epicgames.com/account
// @grant        GM_xmlhttpRequest
// @connect      www.epicgames.com
// @connect      account-public-service-prod03.ol.epicgames.com
// @connect      library-service.live.use1a.on.epicgames.com
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  // Public Epic Games Launcher OAuth client; not a personal account secret.
  // References: https://github.com/AchetaGames/egs-api-rs
  // https://github.com/Adam-Dickinson/Trophy-Locker/blob/main/docs/PROVIDERS.md
  const CLIENT = '34a02cf8f4414e29b15921876da36f9a';
  const SECRET = 'daafbccc737745039dffe53d94fc76cf';
  const AUTH = new URL('/id/api/redirect', 'https://www.epicgames.com');
  AUTH.search = new URLSearchParams({clientId: CLIENT, responseType: 'code'});
  const LOGIN = new URL('/id/login', AUTH.origin);
  LOGIN.searchParams.set('redirectUrl', AUTH.href);
  const TOKEN = 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token';
  const LIBRARY = 'https://library-service.live.use1a.on.epicgames.com/library/api/public';
  const timeout = 20000;
  const validCode = value => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
  const number = new Intl.NumberFormat(undefined, {maximumFractionDigits: 2});
  const hours = seconds => `${number.format(seconds / 3600)} h`;
  const duration = seconds => `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;

  // Only call fixed Epic endpoints. No storage, telemetry, external libraries,
  // raw response logging, account passwords, or background refreshes.
  function describeApiError(stage, status, body) {
    let code = '';
    try {
      const parsed = JSON.parse(body);
      const candidate = parsed.errorCode || parsed.error;
      if (typeof candidate === 'string' && (/^errors\.com\.epicgames\.[a-z_.]{1,120}$/.test(candidate) || /^(invalid_grant|invalid_client|invalid_request|unauthorized_client|access_denied|unsupported_grant_type|invalid_scope)$/.test(candidate))) code = candidate;
    } catch {}
    return `${stage}: HTTP ${status}${code ? ` (${code})` : ''}.`;
  }

  let apiAnonymous = true;
  function clientProbeResult(message) {
    if (/\b(?:errors\.com\.epicgames\.account\.oauth\.(?:authorization_code_not_found|single_use_code_not_found)|invalid_grant)\b/.test(message)) return 'Client accepted; dummy code rejected as expected';
    if (/\b(?:errors\.com\.epicgames\.common\.oauth\.invalid_client|errors\.com\.epicgames\.account\.invalid_client_credentials|invalid_client)\b/.test(message)) return 'Client rejected';
    return message;
  }
  function selectProbeTransport(normal, alternate) {
    const accepted = 'Client accepted; dummy code rejected as expected';
    if (normal === accepted) return true;
    if (alternate === accepted) return false;
    return null;
  }

  function request(url, {method = 'GET', headers = {}, data, anonymous = apiAnonymous} = {}) {
    if (url !== TOKEN && !url.startsWith(`${LIBRARY}/`)) {
      return Promise.reject(new Error('Unexpected request destination.'));
    }
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method, url, headers: {Accept: 'application/json', ...headers}, data,
        anonymous, redirect: 'error', timeout,
        onload(response) {
          if (response.finalUrl && response.finalUrl !== url) {
            reject(new Error('Unexpected API redirect.')); return;
          }
          if (response.status < 200 || response.status >= 300) {
            const stage = url === TOKEN ? 'Token exchange' : url.startsWith(`${LIBRARY}/playtime/`) ? 'Playtime request' : 'Library metadata';
            reject(new Error(describeApiError(stage, response.status, response.responseText))); return;
          }
          try { resolve(JSON.parse(response.responseText)); }
          catch { reject(new Error('Epic returned a non-JSON response.')); }
        },
        onerror: () => reject(new Error('Epic API request failed. Check Tampermonkey permissions and your connection.')),
        ontimeout: () => reject(new Error('Epic API request timed out.')),
        onabort: () => reject(new Error('Epic API request was cancelled.')),
      });
    });
  }

  async function getCode() {
    // Account settings may live on a different Epic origin from the OAuth page.
    if (location.origin !== AUTH.origin) {
      return new Promise((resolve, reject) => {
        const fail = () => reject(new Error('Authorization unavailable.'));
        GM_xmlhttpRequest({
          method: 'GET', url: AUTH.href, headers: {Accept: 'application/json'},
          anonymous: false, redirect: 'error', timeout,
          onload(response) {
            if (response.status !== 200 || (response.finalUrl && response.finalUrl !== AUTH.href)) return fail();
            try {
              const {authorizationCode} = JSON.parse(response.responseText);
              if (!validCode(authorizationCode)) return fail();
              resolve(authorizationCode);
            } catch { fail(); }
          },
          onerror: fail, ontimeout: fail, onabort: fail,
        });
      });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(AUTH.href, {
        credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: {Accept: 'application/json'}, signal: controller.signal,
      });
      if (!response.ok) throw new Error('Authorization unavailable.');
      const {authorizationCode} = await response.json();
      if (!validCode(authorizationCode)) throw new Error('Authorization unavailable.');
      return authorizationCode;
    } finally { clearTimeout(timer); }
  }

  async function exchange(code) {
    if (!validCode(code)) throw new Error('Invalid authorization code.');
    const auth = await request(TOKEN, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${CLIENT}:${SECRET}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      data: new URLSearchParams({grant_type: 'authorization_code', code, token_type: 'eg1'}).toString(),
    });
    if (!validCode(auth.account_id) || typeof auth.access_token !== 'string' || !auth.access_token) {
      throw new Error('Epic returned an incomplete account session.');
    }
    // Discard the refresh token rather than storing or renewing the session.
    return {accountId: auth.account_id, token: auth.access_token,
      displayName: typeof auth.displayName === 'string' ? auth.displayName : ''};
  }

  async function getTitles(headers) {
    const titles = new Map([['fortnite', 'Fortnite']]);
    const seen = new Set();
    let cursor = null;
    let complete = true;
    for (let page = 0; page < 30; page++) {
      const query = new URLSearchParams({includeMetadata: 'true', platform: 'Windows'});
      if (cursor) query.set('cursor', cursor);
      try {
        const result = await request(`${LIBRARY}/items?${query}`, {headers});
        if (!Array.isArray(result.records)) throw new Error('Unexpected library response.');
        for (const record of result.records) {
          if (typeof record?.appName === 'string' && typeof record.sandboxName === 'string' && record.sandboxName.trim()) {
            const id = record.appName.toLowerCase();
            if (!titles.has(id)) titles.set(id, record.sandboxName);
          }
        }
        cursor = result.responseMetadata?.nextCursor;
        if (!cursor) return {titles, complete};
        if (typeof cursor !== 'string' || seen.has(cursor)) break;
        seen.add(cursor);
      } catch { complete = false; return {titles, complete}; }
    }
    return {titles, complete: false};
  }

  function normalize(records, titles = new Map()) {
    if (!Array.isArray(records)) throw new Error('Unexpected playtime response.');
    const unique = new Map();
    for (const item of records) {
      if (typeof item?.artifactId !== 'string' || !item.artifactId ||
          typeof item.totalTime !== 'number' || !Number.isFinite(item.totalTime) || item.totalTime < 0) {
        throw new Error('Epic returned an invalid playtime record.');
      }
      const id = item.artifactId.toLowerCase();
      const row = {id: item.artifactId, title: id === 'fortnite' ? 'Fortnite' : titles.get(id) || item.artifactId, seconds: item.totalTime};
      // The endpoint reports cumulative totals per artifact; never sum duplicates.
      if (!unique.has(id) || unique.get(id).seconds < row.seconds) unique.set(id, row);
    }
    return [...unique.values()].sort((a, b) => b.seconds - a.seconds || a.title.localeCompare(b.title));
  }

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
  const root = host.attachShadow({mode: 'closed'});
  const style = document.createElement('style');
  style.textContent = `
    :host{color-scheme:dark;font:14px/1.5 system-ui,sans-serif;color:#eee}
    *{box-sizing:border-box} button,a{font:inherit} button{cursor:pointer;color:#fff;background:#292b30;border:1px solid #484a50;border-radius:8px;padding:9px 13px} button:hover{background:#393c43} button:disabled{opacity:.5;cursor:wait} button:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid #80b7ff;outline-offset:2px}
    .primary{background:#1769df;border-color:#1769df;font-weight:600}.primary:hover{background:#2779f0} a{color:#8fbdff} .panel{width:min(560px,calc(100vw - 40px));max-height:80vh;overflow:auto;background:#18191c;border:1px solid #3a3b41;border-radius:14px;padding:20px;margin-bottom:10px;box-shadow:0 10px 40px #0008}
    .head,.actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.head{justify-content:space-between} h2,p{margin:0} h2{font-size:19px}.muted{color:#b5b7c0;font-size:12px}.status{margin:12px 0;overflow-wrap:anywhere}.error{color:#ffb0b0}.hero{border:1px solid #3c414a;background:#22252a;padding:15px;border-radius:10px;margin:14px 0}.big{font-size:32px;font-weight:650;letter-spacing:-1px;font-variant-numeric:tabular-nums}.scroll{max-height:35vh;overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px 6px;border-bottom:1px solid #35373c;overflow-wrap:anywhere}th button{border:0;background:transparent;padding:0;text-align:left;font-weight:650}th:last-child,td:last-child{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}th{position:sticky;top:0;background:#18191c} .foot{margin-top:12px} [hidden]{display:none!important}
  `;
  const make = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const panel = make('section', null, 'panel'); panel.hidden = true;
  panel.setAttribute('aria-label', 'Epic Games playtime');
  const open = make('button', 'Epic playtime', 'primary');
  open.setAttribute('aria-expanded', 'false');
  const head = make('div', null, 'head');
  const close = make('button', 'Close');
  head.append(make('h2', 'Epic Games playtime'), close);
  const intro = make('p', 'Launcher-reported time, not in-match time. Uses an unofficial Epic API.', 'muted');
  const actions = make('div', null, 'actions');
  const load = make('button', 'Show playtime', 'primary');
  const fallbackLink = make('a', 'Open Epic authorization page');
  fallbackLink.href = LOGIN.href; fallbackLink.target = '_blank'; fallbackLink.rel = 'noopener noreferrer';
  const fallback = make('button', 'Enter code manually');
  const testClient = make('button', 'Test API client');
  testClient.title = 'Tests Epic client authentication with a dummy code, once without cookies and once allowing Epic cookies. No personal authorization code is used.';
  const manual = make('div'); manual.hidden = true;
  manual.append(make('p', 'If automatic login fails, open Epic’s authorization page and obtain a fresh authorizationCode. Codes are single-use. Enter only the code here; never share it with anyone.', 'muted'), fallbackLink, document.createTextNode(' '), fallback);
  actions.append(load, testClient);
  const status = make('p', '', 'status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const content = make('div');
  const footer = make('p', 'Requests go only to Epic. No tokens are stored by this script.', 'muted foot');
  panel.append(head, intro, actions, status, manual, content, footer);
  root.append(style, panel, open); document.body.append(host);
  let busy = false;
  let sortBy = 'seconds'; let descending = true;
  let rows = [];
  const setOpen = visible => { panel.hidden = !visible; open.setAttribute('aria-expanded', String(visible)); };
  open.addEventListener('click', () => setOpen(panel.hidden));
  close.addEventListener('click', () => setOpen(false));
  const setStatus = (message, error = false) => { status.textContent = message; status.className = error ? 'status error' : 'status'; };

  function render() {
    content.replaceChildren();
    const fortnite = rows.find(row => row.id.toLowerCase() === 'fortnite');
    const hero = make('div', null, 'hero');
    hero.append(make('p', 'Fortnite', 'muted'), make('p', fortnite ? hours(fortnite.seconds) : 'No record', 'big'));
    if (fortnite) hero.append(make('p', duration(fortnite.seconds), 'muted'));
    else hero.append(make('p', 'Epic did not return a Fortnite playtime entry.', 'muted'));
    content.append(hero, make('p', `${rows.length} reported game / app records · ${hours(rows.reduce((n, row) => n + row.seconds, 0))} total`, 'muted'));
    if (!rows.length) return;
    const scroll = make('div', null, 'scroll');
    const table = make('table'); const thead = make('thead'); const tr = make('tr');
    for (const [key, title] of [['title', 'Game'], ['seconds', 'Playtime']]) {
      const th = make('th'); th.scope = 'col';
      th.setAttribute('aria-sort', sortBy === key ? (descending ? 'descending' : 'ascending') : 'none');
      const button = make('button', title + (sortBy === key ? (descending ? ' ↓' : ' ↑') : ''));
      button.addEventListener('click', () => { descending = sortBy === key ? !descending : key === 'seconds'; sortBy = key; render(); });
      th.append(button); tr.append(th);
    }
    thead.append(tr); table.append(thead);
    const tbody = make('tbody');
    const ordered = [...rows].sort((a, b) => (sortBy === 'title' ? a.title.localeCompare(b.title) : a.seconds - b.seconds) * (descending ? -1 : 1));
    for (const row of ordered) {
      const tr = make('tr'); const name = make('td', row.title); name.title = row.id;
      const time = make('td', hours(row.seconds)); time.title = `${row.seconds} seconds`;
      tr.append(name, time); tbody.append(tr);
    }
    table.append(tbody); scroll.append(table); content.append(scroll);
  }

  async function run(manualCode) {
    if (busy) return;
    busy = true; load.disabled = fallback.disabled = testClient.disabled = true; manual.hidden = true;
    rows = []; content.replaceChildren();
    let code = manualCode;
    let session;
    try {
      setStatus('Authorizing with Epic…');
      if (!code) {
        try { code = await getCode(); }
        catch { throw new Error('Automatic authorization failed. Sign in with Epic or use the manual option below.'); }
      }
      session = await exchange(code); code = undefined;
      const headers = {Authorization: `Bearer ${session.token}`};
      setStatus('Fetching playtime…');
      const records = await request(`${LIBRARY}/playtime/account/${session.accountId}/all`, {headers});
      rows = normalize(records); render();
      setStatus('Resolving game names…');
      const {titles, complete} = await getTitles(headers);
      rows = normalize(records, titles); render();
      setStatus(`${session.displayName ? `Account: ${session.displayName}. ` : ''}${complete ? 'Loaded from Epic.' : 'Playtime loaded; some game names could not be resolved.'}`);
    } catch (error) {
      // Never print an exception object, authorization code, token, or raw body.
      setStatus(error instanceof Error ? error.message : 'Unexpected error.', true);
      manual.hidden = false;
    } finally {
      code = undefined; manualCode = undefined; session = undefined;
      busy = false; load.disabled = fallback.disabled = testClient.disabled = false; load.textContent = 'Refresh playtime';
    }
  }
  // Use an intentionally invalid code to isolate client authentication without
  // consuming a real authorization code. No account token or response body is logged.
  async function probeClient(anonymous) {
    try {
      await request(TOKEN, {
        method: 'POST', anonymous,
        headers: {
          Authorization: `Basic ${btoa(`${CLIENT}:${SECRET}`)}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        data: new URLSearchParams({
          grant_type: 'authorization_code', code: '00000000000000000000000000000000', token_type: 'eg1',
        }).toString(),
      });
      return 'Unexpected success with dummy code';
    } catch (error) {
      return clientProbeResult(error instanceof Error ? error.message : 'Unknown error');
    }
  }
  testClient.addEventListener('click', async () => {
    if (busy) return;
    busy = true; load.disabled = fallback.disabled = testClient.disabled = true;
    try {
      setStatus('Testing client authentication without a real authorization code…');
      const normal = await probeClient(true);
      setStatus('Testing alternate request mode…');
      const alternate = await probeClient(false);
      const selected = selectProbeTransport(normal, alternate);
      if (selected !== null) apiAnonymous = selected;
      setStatus(`Anonymous: ${normal}. Standard: ${alternate}. ${selected === null ? 'No working mode confirmed.' : 'Selected ' + (selected ? 'anonymous' : 'standard') + ' mode for this page. Click Refresh playtime to retry with a fresh authorization code.'}`, selected === null);
      manual.hidden = false;
    } finally {
      busy = false; load.disabled = fallback.disabled = testClient.disabled = false;
    }
  });
  load.addEventListener('click', () => void run());
  fallback.addEventListener('click', () => {
    if (busy) return;
    const entered = window.prompt('Paste the authorizationCode from the official Epic page. It will be sent only to Epic.');
    if (entered === null) return;
    const code = entered.trim();
    if (!validCode(code)) { setStatus('Expected a 32-character authorization code, not the entire JSON response.', true); return; }
    void run(code);
  });
})();
