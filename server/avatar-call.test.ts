import { VOICE_CAPTURE_VERSION } from '../src/voice/protocol';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { avatarCreateBody, avatarHangupError, parseAvatarSettings, registerAvatarCall, type AvatarCallSettings } from './avatar-call';
import { readToolSettings, writeToolSettings } from './tool-settings';

test('recognition acknowledgements remain enabled when captions are hidden', () => {
  const validSettings: AvatarCallSettings = {
    enabled: false, model: 'vidu-s2', persona: 'test', greeting: '', avatarId: 'avatar', imageUrl: '',
    voice: '', voiceProvider: 'qwen_omni', idleSeconds: 60, maxSeconds: 300, interruption: 'semantic',
    silenceMs: 400, temperature: 0.7, idleAction: false, personaEnhance: false, captions: true,
  };
  assert.equal(avatarCreateBody({ ...validSettings, captions: false }).audio.enable_transcription, true);
  assert.equal(avatarCreateBody({ ...validSettings, captions: true }).audio?.enable_transcription, true);
  assert.ok(avatarCreateBody(validSettings).idle_timeout_seconds > validSettings.maxSeconds);
  assert.equal(parseAvatarSettings(validSettings)?.captions, true);
  const { captions: _captions, ...withoutCaptions } = validSettings;
  assert.equal(parseAvatarSettings(withoutCaptions), null);
  assert.equal(parseAvatarSettings({ ...validSettings, captions: 'yes' }), null);
});

test('cloud hangup failures are actionable without exposing arbitrary provider content', () => {
  assert.equal(avatarHangupError('user_end'), undefined);
  assert.match(avatarHangupError('credit_insufficient')!, /积分不足/);
  assert.match(avatarHangupError('provider_closed')!, /语音服务已断开/);
  assert.match(avatarHangupError('timeout')!, /等待语音超时/);
  assert.doesNotMatch(avatarHangupError('secret-provider-payload')!, /secret-provider-payload/);
  assert.equal(typeof avatarHangupError('__proto__'), 'string');
});

const mockAsr = { ready: async () => {}, transcribe: async () => '测试语音' };

for (const [showCaptions, realtime] of [[true, false], [false, false], [true, true]]) {
test(`video session acknowledges speech, realtime=${realtime}, captions=${showCaptions}, and hangs up on disconnect`, { timeout: 8000 }, async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'myspace-avatar-'));
  process.env.TOOL_SETTINGS_FILE = path.join(folder, 'test-settings.enc');
  process.env.TOOL_SETTINGS_SECRET = 'test-only-encryption-secret-32-characters';
  const rtc = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(rtc, 'listening');
  const address = rtc.address() as { port: number };
  const hangup = Promise.withResolvers<any>();
  rtc.on('connection', socket => socket.on('message', raw => {
    const signal = JSON.parse(raw.toString());
    if (signal.type === 1) {
      socket.send(JSON.stringify({ type: 2, payload: { conn_init_ack: { success: true } } }));
      socket.send(JSON.stringify({ type: 10, payload: { text_msg: { content: '你好呀' } } }));
      socket.send(JSON.stringify({ type: 9, payload: { text_msg: { content: '介绍一下你自己' } } }));
    }
    if (signal.type === 99) {
      texts.push(signal);
      socket.send(JSON.stringify({ type: 9, payload: signal.payload }));
      if (texts.length === 5) socket.send(JSON.stringify({ type: 10, payload: { text_msg: { content: '全部收到' } } }));
    }
    if (signal.type === 5) hangup.resolve(signal);
  }));
  const texts: any[] = [];
  const utterances = ['嗯，嗯。', '嗯，我听到了。', '好', '对', '继续', '继续'];
  let localIndex = 0;
  const calls: { url: string; body: any }[] = [];
  const app = express();
  app.use(express.json());
  registerAvatarCall(app, (req, res, next) => {
    if (req.headers['x-test-admin'] === '1') next();
    else res.sendStatus(401);
  }, null, {
    request: async (_key, url, body) => {
      calls.push({ url, body });
      if (url === '/live/v1/voices') return {
        voices: [{ voice: 'original_voice', provider: 'qwen_omni' }],
        public_voices: [{ voice: 'vidu-xiaoya', provider: 'qwen_omni', language: 'zh' }],
      };
      if (url.startsWith('/live/v1/avatars?pager.page=')) {
        const page = Number(new URL('https://api.vidu.cn' + url).searchParams.get('pager.page'));
        if (page === 0) return { items: Array.from({ length: 100 }, (_, index) => ({
          id: `a${index}`, name: `Avatar ${index}`, image_uri: index === 1 ? 'http://insecure' : 'https://example.com/avatar.png',
          status: 'success', created_at: '2026-10-16T15:45:15Z',
        })) };
        if (page === 1) return { items: Array.from({ length: 3 }, (_, index) => ({ id: `b${index}`, status: 'success' })) };
        return { items: [] };
      }
      if (url === '/live/v1/voices/clone') return { voice: 'new_voice' };
      return { live: { id: '900719925474099312' }, rtc: { token: 'short-lived-rtc', user_id: 'visitor' } };
    },
    dial: (url, key) => {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.has('authorization'), false);
      assert.equal(parsed.searchParams.get('live_id'), '900719925474099312');
      assert.equal(key, 'vda_test_only');
      return new WebSocket(`ws://127.0.0.1:${address.port}`);
    },
  }, undefined, { ...mockAsr, transcribe: async () => utterances[localIndex++] }, async (input, _credentials, options) => {
    let segId = 0;
    for await (const _chunk of input) {
      const segment = { segId, text: utterances[segId++] };
      options.onResult([segment, segment]);
    }
    return [];
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const admin = { 'X-Voice-Capture': VOICE_CAPTURE_VERSION, 'X-Call-Visitor': 'visitor-a', 'X-Call-Mime': 'video/webm', 'x-test-admin': '1', 'Content-Type': 'application/json' };
  const settings = '/api/admin/assistant/call/settings';
  const controller = new AbortController();
  try {
    assert.equal((await fetch(url + '/api/assistant/call', { method: 'POST' })).status, 401);
    const initial = await (await fetch(url + settings, { headers: admin })).json();
    assert.equal(initial.captions, true);
    const update = await fetch(url + settings, { method: 'PUT', headers: admin, body: JSON.stringify({
      ...initial, captions: true, apiKey: 'vda_test_only', enabled: true, persona: '测试角色提示词', avatarId: 'existing-avatar', voice: 'original_voice',
      }) });
    assert.equal(update.status, 200);
    const saved = await update.json();
    assert.equal(saved.persona, '测试角色提示词');
    assert.equal(saved.configured, true);
    assert.doesNotMatch(JSON.stringify(saved), /vda_test_only/);
    const legacy = readToolSettings();
    delete legacy.avatarCall!.captions;
    writeToolSettings(legacy);
    assert.equal((await (await fetch(url + settings, { headers: admin })).json()).captions, true);
    assert.deepEqual(await (await fetch(url + '/api/assistant/call/status', { headers: admin })).json(), { enabled: true, captions: true });
    assert.deepEqual(await (await fetch(url + '/api/admin/assistant/call/voices', { headers: admin })).json(), { voices: [
      { voice: 'original_voice', provider: 'qwen_omni', shared: false },
      { voice: 'vidu-xiaoya', provider: 'qwen_omni', shared: true },
    ] });
    assert.equal((await fetch(url + '/api/admin/assistant/call/avatars')).status, 401);
    const avatarResponse = await fetch(url + '/api/admin/assistant/call/avatars', { headers: admin });
    const avatarData = await avatarResponse.json();
    assert.equal(avatarData.avatars.length, 103);
    assert.equal(avatarData.avatars[1].imageUrl, '');
    assert.deepEqual(avatarData.avatars[0], {
      id: 'a0', name: 'Avatar 0', imageUrl: 'https://example.com/avatar.png',
      status: 'success', createdAt: '2026-10-16T15:45:15Z',
    });
    assert.deepEqual(calls.filter(call => call.url.startsWith('/live/v1/avatars?')).map(call => call.url), [
      '/live/v1/avatars?pager.page=0&pager.pagesz=100',
      '/live/v1/avatars?pager.page=1&pager.pagesz=100',
    ]);
    const clone = await fetch(url + '/api/admin/assistant/call/voices', { method: 'POST', headers: admin, body: JSON.stringify({
      audioUrl: 'https://example.com/voice.wav', name: 'new_voice', transcript: '', voiceProvider: 'qwen_omni',
    }) });
    assert.deepEqual(await clone.json(), { voice: 'new_voice' });
    const currentSettings = readToolSettings();
    currentSettings.avatarCall!.captions = showCaptions;
    if (realtime) {
      currentSettings.iflytekAppId = 'test';
      currentSettings.secrets.iflytekApiKey = 'test';
      currentSettings.secrets.iflytekApiSecret = 'test';
    }
    writeToolSettings(currentSettings);
    const beforeOldClient = calls.length;
    const stale = await fetch(url + '/api/assistant/call', { method: 'POST', headers: { 'x-test-admin': '1' } });
    assert.equal(stale.status, 409);
    assert.match((await stale.json()).error, /刷新页面/);
    assert.equal(calls.length, beforeOldClient);
    const response = await fetch(url + '/api/assistant/call', { method: 'POST', headers: admin, signal: controller.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let events = '';
    while (!events.includes('"type":"reply"')) {
      const next = await reader.read();
      assert.equal(next.done, false);
      events += next.value;
    }
    assert.match(events, /"type":"ready"/);
    assert.doesNotMatch(events, /"type":"speech"/);
    if (showCaptions) {
      assert.ok(events.includes('"type":"caption","data":{"role":"assistant","text":"你好呀"}'));
      assert.doesNotMatch(events, /介绍一下你自己/);
    } else {
      assert.doesNotMatch(events, /"type":"caption"|你好呀|介绍一下你自己/);
    }
    assert.doesNotMatch(events, /vda_test_only|测试角色提示词/);
    assert.equal(calls.at(-1)?.body.avatar.persona, '测试角色提示词');
    assert.equal(calls.at(-1)?.body.avatar.voice, 'original_voice');
    assert.equal(calls.at(-1)?.body.avatar.id, 'existing-avatar');
    assert.equal(calls.at(-1)?.body.audio.enable_transcription, true);
    assert.equal((await fetch(url + '/api/assistant/call', { method: 'POST', headers: admin })).status, 429);
    const ready = events.split('\n\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6))).find(s => s.type === 'ready');
    assert.equal(ready.data.realtime, realtime);
    const audioUrl = url + '/api/assistant/call/' + ready.data.sessionId + (realtime ? '/stream' : '/audio');
    const audioHeaders = { 'x-test-admin': '1', 'Content-Type': 'application/octet-stream' };
    assert.equal((await fetch(audioUrl, {method:'POST'})).status, 401);
    assert.equal((await fetch(audioUrl, {method:'POST', headers:audioHeaders, body:Buffer.alloc(1)})).status, 400);
    for(let i=0;i<utterances.length;i++) {
      const result = await fetch(audioUrl, {method:'POST', headers:audioHeaders, body:Buffer.alloc(6400)});
      assert.equal(result.status, realtime || i === 0 ? 204 : 200);
      if (!realtime && i > 0) assert.equal((await result.json()).text, utterances[i]);
    }
    await new Promise(r => setTimeout(r, 20));
    assert.equal(texts.length,5);
    assert.deepEqual(texts.map(message => message.payload.text_msg.content), utterances.slice(1));
    let replies = 0;
    while (replies < 2) {
      const next = await reader.read();
      assert.equal(next.done, false);
      events += next.value;
      replies = (events.match(/"type":"reply"/g) || []).length;
    }
    const parsedEvents = events.split('\n\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
    assert.equal(parsedEvents.filter(e => e.type === 'speech').length, 5);
    assert.equal(parsedEvents.filter(e => e.type === 'caption' && e.data.role === 'user').length, showCaptions ? 5 : 0,
      'Each actual utterance appears once, including repeated identical speech and provider echoes');
    await reader.cancel();
    const message = await Promise.race([hangup.promise, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('missing upstream hangup')), 2000).unref();
    })]);
    assert.equal(message.live_id, '900719925474099312');
    assert.equal(message.payload.hangup.hangup_reason, 'user_end');
    const history = url + '/api/admin/analytics/visitors/visitor-a/calls';
    const video = history + '/' + ready.data.sessionId + '/video';
    assert.equal((await fetch(history)).status, 401);
    assert.equal((await fetch(video)).status, 401);
    assert.equal((await fetch(video.replace('visitor-a', 'visitor-b'), {headers: admin})).status, 404);
    const write = { ...audioHeaders, 'X-Video-Offset': '0' };
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await fetch(video, { method: 'PUT', headers: write, body: Buffer.from('abcdef') })).status, 204);
    }
    assert.equal((await fetch(video, {method: 'PUT', headers: {...write, 'X-Video-Offset': '6', 'X-Video-End': 'complete'}})).status, 204);
    const range = await fetch(video, {headers: {...admin, Range: 'bytes=2-4'}});
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-type'), 'video/webm');
    assert.equal(await range.text(), 'cde');
    const [record] = await (await fetch(history, {headers: admin})).json();
    assert.equal(record.complete, true);
    assert.ok(record.ended >= record.started);
    assert.deepEqual(record.lines.filter((line: any) => line.role === 'user').map((line: any) => line.text), utterances.slice(1));
    assert.ok(record.lines.some((line: any) => line.role === 'assistant' && line.text === '你好呀'));
    assert.equal((await fetch(audioUrl, { method: 'POST', headers: audioHeaders, body: Buffer.alloc(6400) })).status, 410);
  } finally {
    controller.abort();
    server.closeAllConnections();
    server.close();
    for (const socket of rtc.clients) socket.terminate();
    rtc.close();
    rmSync(folder, { recursive: true, force: true });
    delete process.env.TOOL_SETTINGS_FILE;
    delete process.env.TOOL_SETTINGS_SECRET;
  }
});
}

for (const ownCos of [true, false]) {
  test(`media URLs: ${ownCos ? 'own COS signatures are refreshed' : 'third-party query strings are preserved'}`, async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'myspace-avatar-media-'));
    const previousFile = process.env.TOOL_SETTINGS_FILE;
    const previousSecret = process.env.TOOL_SETTINGS_SECRET;
    process.env.TOOL_SETTINGS_FILE = path.join(folder, 'test-settings.enc');
    process.env.TOOL_SETTINGS_SECRET = 'test-only-encryption-secret-32-characters';
    const ownOrigin = 'https://test-bucket.cos.example.com';
    const origin = ownCos ? ownOrigin : 'https://third-party.example.com';
    const imageUrl = `${origin}/avatar.png?q-signature=expired&custom=keep%2Bme`;
    const audioUrl = `${origin}/reference.wav?q-signature=expired&custom=keep%2Bme`;
    const stripSignature = (url: string) => url.startsWith(ownOrigin + '/') ? url.split('?')[0] : url;
    const sign = (url: string) => url.startsWith(ownOrigin + '/') ? `${stripSignature(url)}?q-signature=fresh` : url;
    const signedInputs: string[] = [];
    const calls: { url: string; body: any }[] = [];
    const app = express();
    app.use(express.json());
    registerAvatarCall(app, (_req, _res, next) => next(), null, {
      request: async (_key, url, body) => {
        calls.push({ url, body });
        if (url === '/live/v1/voices/clone') return { voice: 'test_voice' };
        // Stop before WebSocket setup; this test checks the outbound payload only.
        return {};
      },
      dial: () => { throw new Error('Unexpected WebSocket connection'); },
    }, { stripSignature, sign: url => { signedInputs.push(url); return sign(url); } }, mockAsr);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { 'Content-Type': 'application/json' };
    try {
      const settings = '/api/admin/assistant/call/settings';
      const initial = await (await fetch(base + settings)).json();
      const response = await fetch(base + settings, { method: 'PUT', headers, body: JSON.stringify({
        ...initial, captions: true, apiKey: 'vda_test_only', enabled: true, persona: 'test', imageUrl,
      }) });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).imageUrl, stripSignature(imageUrl));
      assert.equal(readToolSettings().avatarCall?.imageUrl, stripSignature(imageUrl));
      // Also cover legacy settings that already contain an expired signature.
      const stored = readToolSettings();
      stored.avatarCall!.imageUrl = imageUrl;
      writeToolSettings(stored);
      const clone = await fetch(base + '/api/admin/assistant/call/voices', { method: 'POST', headers,
        body: JSON.stringify({ audioUrl, name: 'test_voice', transcript: '', voiceProvider: 'qwen_omni' }),
      });
      assert.equal(clone.status, 200);
      assert.equal(calls.find(call => call.url === '/live/v1/voices/clone')?.body.audio_url, sign(audioUrl));
      const call = await fetch(base + '/api/assistant/call', { method: 'POST', headers: { 'X-Voice-Capture': VOICE_CAPTURE_VERSION, 'X-Call-Visitor': 'tester', 'X-Call-Mime': 'video/webm' } });
      await call.text();
      assert.equal(calls.find(call => call.url === '/live/s_avatar/realtime')?.body.avatar.image_uri, sign(imageUrl));
      assert.deepEqual(signedInputs, [audioUrl, imageUrl]);
      assert.equal(readToolSettings().avatarCall?.imageUrl, imageUrl, 'Signing at call time must not rewrite stored settings');
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(folder, { recursive: true, force: true });
      if (previousFile === undefined) delete process.env.TOOL_SETTINGS_FILE; else process.env.TOOL_SETTINGS_FILE = previousFile;
      if (previousSecret === undefined) delete process.env.TOOL_SETTINGS_SECRET; else process.env.TOOL_SETTINGS_SECRET = previousSecret;
    }
  });
}
