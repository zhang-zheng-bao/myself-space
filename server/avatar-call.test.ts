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
import { artcMember, synthesizeAvatarVoice } from './avatar-minimax';

test('ARTC member token matches the published signature vector', () => {
  const { token } = artcMember('abc', 'abckey', 'abcChannel', 'abcUser', 1699423634);
  assert.deepEqual(JSON.parse(Buffer.from(token, 'base64').toString()), {
    appid: 'abc', channelid: 'abcChannel', userid: 'abcUser', nonce: '', timestamp: 1699423634,
    token: '3c9ee8d9f8734f0b7560ed8022a0590659113955819724fc9345ab8eedf84f31',
  });
});

test('MiniMax requests mono 24 kHz PCM and rejects incomplete samples and provider failures', async t => {
  let audio = 'ff7f0080';
  let status = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    assert.equal(url, 'https://api.minimaxi.com/v1/t2a_v2');
    assert.equal(new Headers(request.headers).get('authorization'), 'Bearer test-key');
    assert.deepEqual(JSON.parse(String(request.body)), {
      model: 'speech-2.8-turbo', text: '你好', stream: true, stream_options: { exclude_aggregated_audio: true }, voice_setting: { voice_id: 'test-voice' },
      audio_setting: { sample_rate: 24000, channel: 1, format: 'pcm' },
    });
    return new Response('data: ' + JSON.stringify({ base_resp: { status_code: status }, data: { audio, status: 1 } })
      + '\n\ndata: {"data":{"status":2}}\n\n');
  });
  const speak = async () => Buffer.concat(await Array.fromAsync(synthesizeAvatarVoice('test-key', 'speech-2.8-turbo', 'test-voice', '你好', new AbortController().signal)));
  assert.deepEqual(await speak(), Buffer.from([255, 127, 0, 128]));
  audio = 'ff';
  await assert.rejects(speak(), /PCM/);
  status = 1004;
  await assert.rejects(speak(), /MiniMax 合成失败/);
});

test('MiniMax delivers the first samples before completion and rejects truncated streams', async t => {
  const bytes = new TextEncoder();
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { feed = controller; controller.enqueue(bytes.encode('data: {"data":{"audio":"01')); }
  })));
  const stream = synthesizeAvatarVoice('key', 'model', 'voice', '测试', new AbortController().signal);
  const first = stream.next();
  await new Promise(resolve => setImmediate(resolve));
  feed.enqueue(bytes.encode('00","status":1}}\r\n\r\n'));
  assert.deepEqual((await first).value, Buffer.from([1, 0]));
  feed.close();
  await assert.rejects(stream.next(), /未完整结束/);
});

for (const mode of ['agent', 'minimax'] as const) test(mode + ' greeting and two spoken replies share the conversation, TTS text, captions and archive', { timeout: 10000 }, async t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'avatar-agent-call-'));
  const app = express();
  app.use(express.json());
  const queries: { query: string; user: string; conversation_id: string }[] = [];
  const replies = ['你好，欢迎来找小柴！', '我推荐画一只柴犬。', '可以先画耳朵。'];
  const greetingFrame = Promise.withResolvers<void>();
  app.post('/chat-messages', async (req, res) => {
    queries.push(req.body);
    const answer = replies[queries.length - 1];
    const prefixes = ['<think>准备问候</think>', String.raw`\<think> \<!--dify-deepseek-reasoning-->（访客回应了问候。） \</think>`, '<think>第一段</think><think>第二段</think>'];
    const prefix = prefixes[queries.length - 1];
    const events = [
      { event: 'agent_message', answer: prefix.slice(0, 4), conversation_id: 'same-chat' },
      { event: 'agent_message', answer: prefix.slice(4) + answer },
      { event: 'message_end' },
    ];
    res.type('text/event-stream');
    for (const event of events) {
      if (mode === 'minimax' && queries.length === 1 && event.event === 'message_end') await greetingFrame.promise;
      res.write('data: ' + JSON.stringify(event) + '\n\n');
    }
    res.end();
  });
  const rtc = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(rtc, 'listening');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const env = { TOOL_SETTINGS_FILE: path.join(folder, 'settings.enc'), TOOL_SETTINGS_SECRET: 'x'.repeat(32), DIFY_API_BASE: base, DIFY_API_KEY: 'test-shiba' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const controller = new AbortController();
  t.after(() => {
    controller.abort();
    server.closeAllConnections();
    server.close();
    for (const socket of rtc.clients) socket.terminate();
    rtc.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const spoken: string[] = [];
  const delivered = Promise.withResolvers<void>();
  const signals: number[] = [];
  const actionInputs: string[] = [];
  let frames = 0;
  rtc.on('connection', socket => socket.on('message', (raw, binary) => {
    if (binary) {
      assert.equal(mode, 'minimax');
      assert.equal((raw as Buffer).length, 4800);
      frames++;
      greetingFrame.resolve();
      if (spoken.length === 3) delivered.resolve();
      return;
    }
    const msg = JSON.parse(raw.toString());
    signals.push(msg.type);
    if (msg.type === 9) actionInputs.push(msg.payload.text_msg.content);
    if (msg.type === 101) actionInputs.push(msg.payload.text_action.content);
    assert.notEqual(msg.type, 99);
    if (msg.type === 1) socket.send(JSON.stringify({ type: 2, payload: { conn_init_ack: { success: true } } }));
    if (msg.type === 100) {
      spoken.push(msg.payload.text_tts.content);
      socket.send(JSON.stringify({ type: 10, payload: { text_msg: { content: 'provider echo' } } }));
      if (spoken.length === 3) delivered.resolve();
    }
  }));
  const questions = ['请摘眼镜', '我摘了眼镜，我们聊聊画画吧'];
  let turns = 0;
  registerAvatarCall(app, (_req, _res, next) => next(), null, {
    request: async (_key, _path, body) => {
      if (mode === 'minimax') {
        assert.equal(_path, '/live/v1/external-lives');
        assert.deepEqual(body.action, { enabled: true });
        assert.match(String(body.persona), /表情/);
        const { rtc_info } = body as { rtc_info: { user_id: string; token: string } };
        assert.equal(rtc_info.user_id, 'avatar');
        assert.equal(JSON.parse(Buffer.from(rtc_info.token, 'base64').toString()).appid, 'test-rtc');
        return { live: { id: '123' } };
      }
      const legacy = body as ReturnType<typeof avatarCreateBody>;
      assert.equal(legacy.avatar.greeting_disabled, true);
      assert.equal(legacy.avatar.persona_enhance, false);
      assert.equal(legacy.llm, undefined);
      return { live: { id: '123' }, rtc: { token: 'test', user_id: 'test' } };
    },
    dial: () => new WebSocket('ws://127.0.0.1:' + (rtc.address() as { port: number }).port),
  }, undefined, { ready: async () => {}, transcribe: async () => questions[turns++] }, undefined, async function* (key, model, voice, answer) {
    assert.deepEqual([key, model, voice], ['test-tts', 'speech-2.8-turbo', 'voice']);
    spoken.push(answer);
    yield Buffer.alloc(48000);
  });
  const settings = base + '/api/admin/assistant/call/settings';
  const existing = readToolSettings();
  existing.secrets.minimaxApiKey = 'test-tts';
  writeToolSettings(existing);
  const defaults = await (await fetch(settings)).json();
  assert.equal(defaults.minimaxConfigured, true);
  assert.equal((await fetch(settings, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...defaults, enabled: true, apiKey: 'vda_test', persona: '', avatarId: 'test', speechMode: mode, rtcAppId: 'test-rtc', rtcAppKey: 'test-key', minimaxVoice: 'voice', voiceProvider: 'doubao', greeting: '欢迎画画的访客' }),
  })).status, 200);
  const call = base + '/api/assistant/call';
  const response = await fetch(call, { method: 'POST', signal: controller.signal, headers: {
    'X-Voice-Capture': VOICE_CAPTURE_VERSION, 'X-Call-Visitor': 'visitor-agent', 'X-Call-Mime': 'video/webm',
  } });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let stream = '';
  async function readUntil(fragment: string) {
    while (!stream.includes(fragment)) {
      const next = await reader.read();
      assert.equal(next.done, false);
      stream += next.value;
    }
  }
  await readUntil('"replySource":"dify"');
  const events = () => stream.split('\n\n').filter(part => part.startsWith('data: ')).map(part => JSON.parse(part.slice(6)));
  const session = events().find(event => event.type === 'ready').data.sessionId;
  const route = call + '/' + session;
  const greetings = await Promise.all([1, 2].map(() => fetch(route + '/greeting', { method: 'POST' })));
  assert.deepEqual(greetings.map(res => res.status), [204, 204]);
  for (const _ of questions) {
    const res = await fetch(route + '/audio', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(4096) });
    assert.equal(res.status, 200);
  }
  await delivered.promise;
  await readUntil(replies[2]);
  if (mode === 'minimax') {
    assert.ok(frames >= 3);
    assert.deepEqual(actionInputs, ['微笑着向镜头轻轻挥手打招呼', ...questions]);
    assert.match(queries[0].query, /匹配动作/);
    assert.deepEqual(signals.filter(type => [7, 9, 10].includes(type)), [9, 10, 7, 9, 10, 7, 9, 10]);
    const masked = await (await fetch(settings)).json();
    assert.equal(masked.minimaxConfigured && masked.rtcConfigured, true);
    assert.doesNotMatch(JSON.stringify(masked), /test-tts|test-key/);
  }
  if (mode === 'agent') {
    assert.deepEqual(actionInputs, ['摘眼镜']);
    assert.deepEqual(signals.filter(type => type === 100 || type === 101), [100, 101, 100, 100]);
  }
  assert.deepEqual(spoken, replies);
  assert.match(queries[0].query, /欢迎画画的访客/);
  for (const [index, turn] of queries.slice(1).entries()) {
    if (mode === 'minimax') {
      assert.match(turn.query, /已同步发送给画面做动作匹配/);
      assert.ok(turn.query.endsWith('访客原话：' + questions[index]));
    } else if (index === 0) assert.ok(turn.query.endsWith('访客原话：' + questions[index]));
    else assert.equal(turn.query, questions[index]);
  }
  assert.deepEqual(queries.map(turn => turn.conversation_id), ['', 'same-chat', 'same-chat']);
  assert.equal(new Set(queries.map(turn => turn.user)).size, 1);
  const transcript = [replies[0], questions[0], replies[1], questions[1], replies[2]];
  assert.deepEqual(events().filter(event => event.type === 'caption').map(event => event.data.text), transcript);
  const [record] = await (await fetch(base + '/api/admin/analytics/visitors/visitor-agent/calls')).json();
  assert.deepEqual(record.lines.map((line: { text: string }) => line.text), transcript);
  await reader.cancel();
});

test('recognition acknowledgements remain enabled when captions are hidden', () => {
  const validSettings: AvatarCallSettings = {
    enabled: false, model: 'vidu-s2', persona: 'test', greeting: '', avatarId: 'avatar', imageUrl: '',
    voice: '', voiceProvider: 'qwen_omni', idleSeconds: 60, maxSeconds: 300, interruption: 'semantic',
    silenceMs: 400, temperature: 0.7, idleAction: false, personaEnhance: false, captions: true,
  };
  assert.equal(avatarCreateBody({ ...validSettings, captions: false }).audio.enable_transcription, true);
  assert.equal(avatarCreateBody({ ...validSettings, captions: true }).audio?.enable_transcription, true);
  assert.equal(avatarCreateBody(validSettings).idle_timeout_seconds, validSettings.idleSeconds);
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

for (const showCaptions of [true, false]) {
test(`video session acknowledges speech, captions=${showCaptions}, and hangs up on disconnect`, { timeout: 8000 }, async () => {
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
      for (const [msg_id, content] of [[1, '？。'], [1, '？ 和数学的'], [1, '？ 和数学的'], [2, '。 更喜欢哪一门科目？']]) {
        socket.send(JSON.stringify({ type: 9, payload: { text_msg: { msg_id, content } } }));
      }
      socket.send(JSON.stringify({ type: 10, payload: { text_msg: { content: 'OK' } } }));
    }
    if (signal.type === 99) texts.push(signal);
    if (signal.type === 5) hangup.resolve(signal);
  }));
  const texts: any[] = [];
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
    assert.equal(initial.speechMode, 'native');
    const changeMode = (changes: object) => fetch(url + settings, {
      method: 'PUT', headers: admin, body: JSON.stringify({ ...initial, ...changes }),
    });
    assert.equal((await changeMode({ speechMode: 'unknown' })).status, 400);
    const switched = await changeMode({ speechMode: 'legacy' });
    assert.equal(switched.status, 200);
    assert.equal((await switched.json()).enabled, false);
    const persisted = await (await fetch(url + settings, { headers: admin })).json();
    assert.equal(persisted.speechMode, 'legacy');
    assert.equal((await changeMode({ speechMode: 'legacy', model: 'vidu-s1' })).status, 400);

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
    writeToolSettings(currentSettings);
    const beforeOldClient = calls.length;
    const stale = await fetch(url + '/api/assistant/call', { method: 'POST', headers: { 'x-test-admin': '1' } });
    assert.equal(stale.status, 409);
    assert.match((await stale.json()).error, /刷新页面/);
    assert.equal(calls.length, beforeOldClient);
    const response = await fetch(url + '/api/assistant/call', { method: 'POST', headers: admin, signal: controller.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let events = '';
    while ((events.match(/"type":"reply"/g) || []).length < 2) {
      const next = await reader.read();
      assert.equal(next.done, false);
      events += next.value;
    }
    assert.match(events, /"type":"ready"/);
    assert.equal((events.match(/"type":"speech"/g) || []).length, 2);
    assert.equal((events.match(/"role":"user"/g) || []).length, showCaptions ? 2 : 0);
    if (showCaptions) {
      assert.match(events, /"text":"和数学的"/);
      assert.match(events, /"text":"更喜欢哪一门科目？"/);
    } else assert.doesNotMatch(events, /"type":"caption"|和数学的/);
    assert.doesNotMatch(events, /vda_test_only|测试角色提示词/);
    assert.equal(calls.at(-1)?.body.avatar.persona, '测试角色提示词');
    assert.equal(calls.at(-1)?.body.avatar.voice, 'original_voice');
    assert.equal(calls.at(-1)?.body.avatar.id, 'existing-avatar');
    assert.equal(calls.at(-1)?.body.audio.enable_transcription, true);
    assert.equal((await fetch(url + '/api/assistant/call', { method: 'POST', headers: admin })).status, 429);
    const ready = events.split('\n\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6))).find(s => s.type === 'ready');
    assert.equal(texts.length, 0);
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
    const write = { 'x-test-admin': '1', 'Content-Type': 'application/octet-stream', 'X-Video-Offset': '0' };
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
    assert.deepEqual(record.lines.filter((line: any) => line.role === 'user').map((line: any) => line.text), ['和数学的', '更喜欢哪一门科目？']);
    assert.ok(record.lines.some((line: any) => line.role === 'assistant' && line.text === '你好呀'));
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
    }, { stripSignature, sign: url => { signedInputs.push(url); return sign(url); } });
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
