import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { registerWanchuangImages } from './wanchuang-images';
import { readToolSettings, writeToolSettings } from './tool-settings';

const admin = '/api/admin/tools/wanchuang/images';
const studio = '/api/tools/wanchuang/images';
const apiKey = 'test-image-secret';
const provider = {
  id: 'first', name: '示例服务', enabled: true, baseUrl: 'https://provider.example/v1', apiKey,
  models: [
    { id: 'gpt-image-2', name: '示例模型', enabled: true, edits: true },
    { id: 'disabled', name: '已停用', enabled: false, edits: false },
  ],
};
const job = { providerId: provider.id, modelId: provider.models[0].id, prompt: '一朵花', ratio: '3:2', count: 1 };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const dataURL = 'data:image/png;base64,' + png;
const json = (data: unknown) => Buffer.from(JSON.stringify(data));

async function fixture(t: TestContext, send?: Parameters<typeof registerWanchuangImages>[2]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wan-images-'));
  const file = path.join(directory, 'settings.enc');
  const prev = { TOOL_SETTINGS_FILE: process.env.TOOL_SETTINGS_FILE, TOOL_SETTINGS_SECRET: process.env.TOOL_SETTINGS_SECRET };
  process.env.TOOL_SETTINGS_FILE = file;
  process.env.TOOL_SETTINGS_SECRET = 'test-settings-key-with-more-than-32-characters';
  t.after(() => {
    for (const [key, value] of Object.entries(prev)) {
      if (value == null) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const settings = readToolSettings();
  settings.secrets.minimaxApiKey = 'unrelated';
  writeToolSettings(settings);
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(studio, (_req, res, next) => { res.locals.wanchuang = { id: 'session' }; next(); });
  registerWanchuangImages(app, (req, res, next) => {
    if (req.headers.authorization === 'admin') next(); else res.status(401).json({ error: 'not admin' });
  }, send);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  async function request(route: string, body?: unknown, auth = true) {
    const response = await fetch(`http://127.0.0.1:${(address as {port: number}).port}` + route, {
      method: body === undefined ? 'GET' : route === admin ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth ? 'admin' : '' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(!JSON.stringify(result).includes(apiKey), 'secrets must not appear in responses');
    return { status: response.status, result };
  }
  const save = (row = provider) => request(admin, { providers: [row] });
  return { request, save, file };
}

test('configuration requires admin, preserves unrelated settings and binds keys to their exact provider endpoint', async t => {
  let calls = 0;
  const { request, save, file } = await fixture(t, async (url, options) => {
    calls++;
    assert.equal(url.href, provider.baseUrl + '/models');
    assert.equal(options.key, apiKey);
    return json({ data: [{ id: 'gpt-image-2' }, { id: 'gpt-image-2' }, { id: 'org/image' }, { id: apiKey }] });
  });
  assert.equal((await request(admin, undefined, false)).status, 401);
  assert.equal((await request(admin, { providers: [] }, false)).status, 401);
  assert.equal((await request(admin + '/models', provider, false)).status, 401);
  assert.deepEqual((await request(studio)).result, { providers: [] });
  const saved = await save();
  assert.equal(saved.status, 200);
  assert.equal(saved.result.providers[0].hasKey, true);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(apiKey));
  assert.equal(readToolSettings().secrets.minimaxApiKey, 'unrelated');
  const updated = { ...provider, apiKey: '', name: '重命名', baseUrl: provider.baseUrl + '/' };
  assert.equal((await save(updated)).status, 200);
  const publicList = (await request(studio)).result;
  assert.deepEqual(publicList.providers, [{ id: 'first', name: '重命名', enabled: true, models: [provider.models[0]] }]);
  const changed = { ...updated, baseUrl: 'https://other.example/v1' };
  assert.equal((await save(changed)).status, 400);
  assert.equal((await request(admin + '/models', changed)).status, 400);
  assert.equal(calls, 0);
  assert.deepEqual((await request(admin + '/models', updated)).result, { models: ['gpt-image-2', 'org/image'] });
  assert.equal(calls, 1);
  assert.equal((await request(admin, { providers: [provider, provider] })).status, 400);
  assert.equal((await save({ ...updated, enabled: false })).status, 200);
  assert.deepEqual((await request(studio)).result, { providers: [] });
  assert.equal((await request(studio, job)).status, 400);
  assert.equal((await request(admin, { providers: [] })).status, 200);
  assert.deepEqual(readToolSettings().secrets, { minimaxApiKey: 'unrelated' });
});

test('public API builds JSON or multipart and returns validated images without forwarding credentials to the CDN', async t => {
  const { request, save } = await fixture(t, async (url, { key, body, type }) => {
    if (url.hostname === 'cdn.example') {
      assert.equal(key, undefined);
      assert.equal(url.search, '?sig=signed');
      return Buffer.from(png, 'base64');
    }
    assert.equal(key, apiKey);
    if (url.pathname === '/v1/images/generations') {
      assert.equal(type, 'application/json');
      assert.deepEqual(JSON.parse(body!.toString()), { model: job.modelId, prompt: job.prompt, n: 2, size: '1536x1024' });
      return json({ data: [{ b64_json: png }, { url: 'https://cdn.example/generated.png?sig=signed' }] });
    }
    assert.equal(url.pathname, '/v1/images/edits');
    const form = await new Response(body, { headers: { 'content-type': type! } }).formData();
    assert.equal(form.get('model'), job.modelId);
    assert.equal(form.get('prompt'), job.prompt);
    assert.equal(form.get('size'), '1536x1024');
    assert.equal(form.get('n'), '1');
    const files = form.getAll(form.has('image') ? 'image' : 'image[]');
    assert.equal(files.length, form.has('image') ? 1 : 2);
    assert.equal((files[0] as File).type, 'image/png');
    return json({ data: [{ b64_json: png }] });
  });
  await save();
  assert.deepEqual((await request(studio, { ...job, count: 2 })).result, { images: [dataURL, dataURL] });
  for (const references of [[dataURL], [dataURL, dataURL]]) {
    assert.deepEqual((await request(studio, { ...job, references })).result, { images: [dataURL] });
  }
});

test('rejects invalid requests before contacting upstream, masks failures and enforces hourly image quota', async t => {
  let calls = 0;
  const { request, save } = await fixture(t, async () => {
    calls++;
    if (calls === 1) throw new Error('secret: ' + apiKey);
    if (calls === 2) return json({ data: [{ b64_json: 'notanimage' }] });
    return json({ data: [{ b64_json: png }] });
  });
  await save({ ...provider, models: [{ ...provider.models[0], edits: false }] });
  assert.equal((await request(studio, { ...job, references: [dataURL] })).status, 400);
  await save();
  for (const invalid of [
    { providerId: 'fake' }, { modelId: 'disabled' }, { ratio: 'toString' }, { count: 5 }, { count: 0 },
    { prompt: ' ' }, { prompt: 'x'.repeat(4001) }, { references: [dataURL.replace('png', 'jpeg')] },
    { references: ['https://example.com/'] }, { references: Array(5).fill(dataURL) },
  ]) assert.equal((await request(studio, { ...job, ...invalid })).status, 400);
  assert.equal(calls, 0);
  const batch = () => request(studio, { ...job, count: 4 });
  assert.equal((await batch()).status, 502);
  assert.equal((await batch()).status, 502);
  for (let i = 0; i < 3; i++) assert.equal((await batch()).status, 200);
  assert.equal((await batch()).status, 429);
  assert.equal(calls, 5);
});

test('rejects private targets, including DNS resolved at socket creation', async t => {
  const { request } = await fixture(t);
  for (const baseUrl of ['https://127.0.0.1', 'https://[::1]', 'http://provider.example/v1', 'https://a:b@provider.example', 'https://provider.example/v1?key=secret']) {
    assert.equal((await request(admin + '/models', { ...provider, baseUrl })).status, 400);
  }
  const lookup = dns.lookup;
  t.mock.method(dns, 'lookup', (name: string, options: any, callback: any) => {
    if (name !== 'provider.example') return lookup(name, options, callback);
    process.nextTick(callback, null, [{ family: 4, address: '10.0.0.1' }]);
  });
  const blocked = await request(admin + '/models', provider);
  assert.equal(blocked.status, 502);
  assert.match(blocked.result.error, /公网/);
});
