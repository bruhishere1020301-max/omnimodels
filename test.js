const assert = require('assert');
const http = require('http');

const mock = http.createServer((req, res) => {
  let buf = '';
  req.on('data', (c) => (buf += c));
  req.on('end', () => {
    const body = buf ? JSON.parse(buf) : {};
    if (req.url === '/api/health') { res.writeHead(200); return res.end('{"ok":true}'); }
    if (req.url === '/api/auth/login') {
      if (body.password !== 'secret-pw') { res.writeHead(401); return res.end('{"error":"bad pw"}'); }
      res.writeHead(200, { 'Set-Cookie': 'auth_token=tok123; Path=/; HttpOnly', 'Content-Type': 'application/json' });
      return res.end('{"success":true}');
    }
    if (req.url === '/api/keys') {
      if (req.headers.cookie !== 'auth_token=tok123') { res.writeHead(401); return res.end('{}'); }
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: '1', name: body.name, key: 'sk-test-minted-key' }));
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'openrouter/claude-sonnet-5-5:free' }, { id: 'atlas_cloud/gemini-nano-banana-3' }] }));
    }
    if (req.url === '/v1/chat/completions') {
      if (body.model === 'no-credits') { res.writeHead(402); return res.end('{"error":{"code":"insufficient_credits","message":"Your account doesn\'t have enough credits"}}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"choices":[{"message":{"content":"hello back"}}]}');
    }
    if (req.url === '/v1/images/generations') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"data":[{"url":"https://example.com/cat.png"}]}');
    }
    res.writeHead(404); res.end('{}');
  });
});

(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.NINE_ROUTER_URL = `http://127.0.0.1:${mock.address().port}`;
  process.env.NINE_ROUTER_PASSWORD = 'secret-pw';
  process.env.KEY_COOLDOWN_SEC = '60';
  const { server } = require('./server');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const info = await (await fetch(`${base}/api/info`)).json();
  assert.strictEqual(info.gatewayOnline, true);
  assert.strictEqual(info.configured, true);

  const mint = await fetch(`${base}/api/get-key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'alice' }) });
  assert.strictEqual(mint.status, 201);
  const mintJ = await mint.json();
  assert.strictEqual(mintJ.key, 'sk-test-minted-key');

  const rl = await fetch(`${base}/api/get-key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'spam' }) });
  assert.strictEqual(rl.status, 429);

  const mods = await (await fetch(`${base}/api/models`)).json();
  assert.strictEqual(mods.models[0].name, 'Claude Sonnet 5.5');
  assert.strictEqual(mods.models[1].kind, 'image');

  const badCredit = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: mintJ.key, model: 'no-credits', prompt: 'hi' }) });
  const badJ = await badCredit.json();
  assert.strictEqual(badJ.creditBanner.state, 'CREDITS_OUT');

  const img = await (await fetch(`${base}/api/image`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: mintJ.key, prompt: 'cat' }) })).json();
  assert.strictEqual(img.data[0].url, 'https://example.com/cat.png');

  console.log('ALL OMNIMODELS TESTS PASSED ✔');
  server.close(); mock.close();
})();
