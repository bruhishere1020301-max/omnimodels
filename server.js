#!/usr/bin/env node
/**
 * OmniModels — Self-service API key portal, AI image studio, chat tester,
 * clean model directory & Gemini-style credits status board for 9router.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOSTNAME || '0.0.0.0';
const ROUTER_URL = (process.env.NINE_ROUTER_URL || 'http://127.0.0.1:20128').replace(/\/+$/, '');
const PUBLIC_ROUTER_URL = (process.env.NINE_ROUTER_PUBLIC_URL || ROUTER_URL).replace(/\/+$/, '');
const ROUTER_PASSWORD = process.env.NINE_ROUTER_PASSWORD || process.env.INITIAL_PASSWORD || '';
const CATALOG_KEY = process.env.NINE_ROUTER_API_KEY || process.env.ROUTER_API_KEY || '';
const INVITE_CODE = (process.env.PORTAL_INVITE_CODE || '').trim();
const KEY_COOLDOWN_MS = Number(process.env.KEY_COOLDOWN_SEC || 60) * 1000;
const KEY_MAX_PER_HOUR = Number(process.env.KEY_MAX_PER_HOUR || 3);

const INDEX_HTML = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');

const BRAND = {
  claude: 'Claude', gpt: 'GPT', glm: 'GLM', gemini: 'Gemini', qwen: 'Qwen', kimi: 'Kimi',
  deepseek: 'DeepSeek', minimax: 'MiniMax', mimo: 'MiMo', grok: 'Grok', llama: 'Llama',
  mistral: 'Mistral', nemotron: 'Nemotron', sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku',
  fable: 'Fable', luna: 'Luna', astra: 'Astra', sol: 'Sol', terra: 'Terra', hydrogen: 'Hydrogen',
  nano: 'Nano', banana: 'Banana', flash: 'Flash', lite: 'Lite', pro: 'Pro', ultra: 'Ultra',
  max: 'Max', mini: 'Mini', auto: 'Auto', coder: 'Coder', flux: 'Flux', imagen: 'Imagen',
};

function prettyName(id) {
  let s = String(id).split('/').pop();
  s = s.replace(/\[[^\]]*\]/g, '').replace(/\((free|preview|beta|batch)\)/gi, '');
  s = s.replace(/:[a-zA-Z0-9_.-]+$/g, '').replace(/-free$/i, '').replace(/-latest$/i, '');
  s = s.replace(/[_-]+/g, ' ').trim();
  let toks = s.split(' ').flatMap((t) => { const m = t.match(/^([A-Za-z]{2,})(\d.*)$/); return m ? [m[1], m[2]] : [t]; }).filter(Boolean);
  if (toks.length >= 2 && /^\d+$/.test(toks[toks.length - 1]) && /^\d+$/.test(toks[toks.length - 2])) {
    const b = toks.pop(), a = toks.pop(); toks.push(a + '.' + b);
  }
  toks = toks.map((t) => {
    const low = t.toLowerCase();
    if (low in BRAND) return BRAND[low];
    if (/^v\d/.test(low)) return 'v' + t.slice(1);
    if (/^\d+[a-z]{1,3}$/.test(low)) return t.toUpperCase();
    return t.charAt(0).toUpperCase() + t.slice(1);
  });
  return toks.join(' ').replace(/\b(GPT) (?=\d)/g, '$1-').trim() || String(id);
}

const CREDIT_RE = /insufficient (credits|funds|balance|quota)|insufficient_credits|insufficient_funds|insufficient_quota|out of funds|upgrade (your )?plan|payment_required|payment required|wallet|balance does not cover|no active credentials|insufficient balance/i;
const RATE_RE = /rate ?limit|too many requests|at capacity|capacity|concurrency|busy right now|exceeded|throttl|unavailable.*reset after/i;
const KEY_RE = /invalid api key|invalid_api_key|unauthorized|authentication_error|invalid token|INVALID_TOKEN|permission_error|forbidden|token (has )?expired/i;
const MODEL_RE = /model_not_found|not advertised|retired|not supported|invalid model|does not exist|unknown model|no such model/i;

function classifyError(status, txt) {
  if (status === 200 && !/"error"|err_code|"message":"\[/i.test(txt)) return null;
  const reset = (/reset (?:after|in) ([0-9hdms ]+)/i.exec(txt) || /try again in ([0-9hdms ]+)/i.exec(txt) || [])[1] || '';
  if (CREDIT_RE.test(txt)) return { state: 'CREDITS_OUT', banner: 'Credits over — top up or switch model to continue', reset };
  if (KEY_RE.test(txt)) return { state: 'KEY_INVALID', banner: 'API key rejected or expired', reset };
  if (MODEL_RE.test(txt)) return { state: 'MODEL_GONE', banner: 'Model is no longer offered upstream', reset };
  if (RATE_RE.test(txt) || status === 429) return { state: 'RATE_LIMITED', banner: reset ? `Quota/rate limit hit — resets in ${reset.trim()}` : 'Temporarily rate-limited — try another model', reset };
  return { state: 'ERROR', banner: 'Upstream provider returned an error', reset };
}

let cachedCookie = '';
const ipHits = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const list = (ipHits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (list.length && now - list[list.length - 1] < KEY_COOLDOWN_MS) {
    return `Wait ${Math.ceil((KEY_COOLDOWN_MS - (now - list[list.length - 1])) / 1000)}s before generating another key.`;
  }
  if (list.length >= KEY_MAX_PER_HOUR) return `Limit reached (${KEY_MAX_PER_HOUR} keys/hour). Reuse your existing key.`;
  list.push(now);
  ipHits.set(ip, list);
  return null;
}

function extractCookie(headers) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  for (const c of list) { const m = /(?:^|,\s*)auth_token=([^;]+)/.exec(c); if (m) return `auth_token=${m[1]}`; }
  return '';
}

async function routerLogin(force = false) {
  if (cachedCookie && !force) return cachedCookie;
  if (!ROUTER_PASSWORD) throw new Error('Server misconfigured: NINE_ROUTER_PASSWORD is not set.');
  const r = await fetch(`${ROUTER_URL}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ROUTER_PASSWORD }), redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status !== 200 || !j.success) throw new Error(j.error || `9router login failed (${r.status})`);
  const cookie = extractCookie(r.headers);
  if (!cookie) throw new Error('9router login returned no session cookie');
  cachedCookie = cookie;
  return cookie;
}

async function mintKey(label) {
  const clean = String(label || 'guest').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'guest';
  const name = `omni-${clean}-${crypto.randomBytes(2).toString('hex')}`;
  let cookie = await routerLogin(false);
  let r = await fetch(`${ROUTER_URL}/api/keys`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ name }), signal: AbortSignal.timeout(15000),
  });
  if (r.status === 401) {
    cookie = await routerLogin(true);
    r = await fetch(`${ROUTER_URL}/api/keys`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name }), signal: AbortSignal.timeout(15000),
    });
  }
  const j = await r.json().catch(() => ({}));
  if (r.status !== 201 || !j.key) throw new Error(j.error || `Key creation failed (${r.status})`);
  return { key: j.key, name: j.name, id: j.id };
}

let modelCache = { at: 0, models: [] };
const WORKING_FILE = process.env.OMNIMODELS_WORKING_FILE || path.join(__dirname, 'working-models.json');
let workingSet = null;
if (fs.existsSync(WORKING_FILE)) {
  try { workingSet = new Set((JSON.parse(fs.readFileSync(WORKING_FILE, 'utf8')).liveModels || [])); } catch { workingSet = null; }
}
if (workingSet && workingSet.size) console.log('verified-working filter:', workingSet.size, 'models from', WORKING_FILE);
else { workingSet = null; console.log('no working-models.json — showing the full 9router catalog'); }

async function getModels(apiKey) {
  if (Date.now() - modelCache.at < 120_000 && modelCache.models.length) return modelCache.models;
  const headers = {};
  if (apiKey || CATALOG_KEY) headers.Authorization = `Bearer ${apiKey || CATALOG_KEY}`;
  const r = await fetch(`${ROUTER_URL}/v1/models`, { headers, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`9router /v1/models returned ${r.status}`);
  const j = await r.json();
  const all = (j.data || []).map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
  const ids = workingSet ? all.filter((id) => workingSet.has(id)) : all;
  // if the filter matched nothing (catalog changed), fall back to the full list so the picker isn't empty
  const use = ids.length ? ids : all;
  const seen = new Set();
  const models = [];
  for (const id of use) {
    const isImage = /image|flux|banana|imagen|sdxl|dall-e|midjourney/i.test(id);
    const isMedia = /video|tts|whisper|audio|music|embed|rerank|judge/i.test(id);
    const name = prettyName(id);
    const dedup = `${isImage ? 'img' : isMedia ? 'media' : 'chat'}:${name}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    models.push({ id, name, kind: isImage ? 'image' : isMedia ? 'media' : 'chat' });
  }
  modelCache = { at: Date.now(), models };
  return models;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (c) => { buf += c; if (buf.length > 2_000_000) reject(new Error('Body too large')); });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

const sendJson = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};

const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'anon').split(',')[0].trim();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/api/health')) {
      return sendJson(res, 200, { ok: true, service: 'omnimodels' });
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(INDEX_HTML);
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      let gwOk = false;
      try { const h = await fetch(`${ROUTER_URL}/api/health`, { signal: AbortSignal.timeout(4000) }); gwOk = h.ok; } catch { }
      return sendJson(res, 200, {
        gatewayOnline: gwOk,
        baseUrl: `${PUBLIC_ROUTER_URL}/v1`,
        inviteRequired: !!INVITE_CODE,
        configured: !!ROUTER_PASSWORD,
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/get-key') {
      const body = await readBody(req);
      if (INVITE_CODE && String(body.invite || '').trim() !== INVITE_CODE) {
        return sendJson(res, 403, { error: 'Invalid invite code.' });
      }
      const blocked = checkRateLimit(clientIp(req));
      if (blocked) return sendJson(res, 429, { error: blocked });
      const minted = await mintKey(body.label);
      return sendJson(res, 201, { ...minted, baseUrl: `${PUBLIC_ROUTER_URL}/v1` });
    }
    if (req.method === 'GET' && url.pathname === '/api/models') {
      const key = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const models = await getModels(key);
      return sendJson(res, 200, { models });
    }
    if (req.method === 'POST' && (url.pathname === '/api/chat' || url.pathname === '/api/image')) {
      const body = await readBody(req);
      const key = String(body.apiKey || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      if (!key) return sendJson(res, 401, { error: 'Get or paste an API key first.', creditBanner: { state: 'KEY_INVALID', banner: 'API key required' } });
      const isImg = url.pathname === '/api/image';
      const upstream = isImg ? `${ROUTER_URL}/v1/images/generations` : `${ROUTER_URL}/v1/chat/completions`;
      const payload = isImg
        ? { model: body.model || 'gemini-nano-banana-3', prompt: body.prompt || '', size: body.size || '1024x1024', n: 1 }
        : { model: body.model, messages: [{ role: 'user', content: body.prompt || 'Hi' }], max_tokens: 512 };
      const r = await fetch(upstream, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(90000),
      });
      const txt = await r.text();
      const banner = classifyError(r.status, txt);
      let parsed = {};
      try { parsed = JSON.parse(txt); } catch { parsed = { raw: txt.slice(0, 500) }; }
      if (banner) return sendJson(res, r.status >= 400 ? r.status : 502, { ...parsed, creditBanner: banner });
      return sendJson(res, 200, parsed);
    }
    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`OmniModels listening on http://${HOST}:${PORT} -> ${ROUTER_URL}`));
}
module.exports = { server, prettyName, classifyError };


