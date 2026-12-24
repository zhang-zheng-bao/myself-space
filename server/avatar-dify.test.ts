import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { registerAvatarDify } from './avatar-dify';

test('管理员试答按保存的 Agent 调用 Dify，密钥不会回显', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'avatar-dify-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  async function listen(app: express.Express) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  }
  const upstream = express();
  upstream.use(express.json());
  const keys: string[] = [];
  upstream.post('/chat-messages', (req, res) => {
    keys.push(req.get('authorization') || '');
    res.type('text/event-stream').end('data: {"event":"agent_message","answer":"你好"}\n\ndata: {"event":"message_end"}\n\n');
  });
  const settingsFile = join(directory, 'settings.enc');
  const env = { DIFY_API_BASE: await listen(upstream), DIFY_API_KEY: 'shiba-test', TOOL_SETTINGS_FILE: settingsFile, TOOL_SETTINGS_SECRET: 'x'.repeat(32) };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const app = express();
  app.use(express.json());
  registerAvatarDify(app, (_req, _res, next) => next(), (_req, _res, next) => next());
  const route = await listen(app) + '/api/admin/assistant/call/dify';
  const save = (agent: string, apiKey = '') => fetch(route, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent, apiKey }) });
  const ask = async () => {
    const res = await fetch(route + '/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '你好' }) });
    assert.deepEqual(await res.json(), { answer: '你好' });
  };
  assert.equal((await (await fetch(route)).json()).agent, 'shiba');
  await ask();
  assert.equal((await save('custom')).status, 400);
  const custom = { agent: 'custom', customConfigured: true, shibaConfigured: true };
  assert.deepEqual(await (await save('custom', 'custom-test')).json(), custom);
  assert.deepEqual(await (await fetch(route)).json(), custom);
  assert.equal(readFileSync(settingsFile, 'utf8').includes('custom-test'), false);
  await ask();
  assert.equal((await save('shiba')).status, 200);
  await ask();
  assert.deepEqual(keys, ['Bearer shiba-test', 'Bearer custom-test', 'Bearer shiba-test']);
});
