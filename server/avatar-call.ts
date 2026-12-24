import { artcMember, synthesizeAvatarVoice } from './avatar-minimax';
import { setTimeout as delay } from 'node:timers/promises';
import { openCallArchive, registerArchiveRoutes } from './call-archive';
import { VOICE_CAPTURE_VERSION } from '../src/voice/protocol';
import { PassThrough } from 'node:stream';
import { recognizeContinuousPcmWithIflytek } from './iflytek-realtime.cjs';
import { randomUUID } from 'node:crypto';
import { raw, type Express, type RequestHandler } from 'express';
import { voiceAsr } from './voice-asr';
import { voiceLog } from './voice-log';
import { SmartTurnEndpoint } from './smart-turn-endpoint';
import { AvatarSpeechTurn } from './avatar-speech-turn';
import type { SupabaseClient } from '@supabase/supabase-js';
import { WebSocket } from 'ws';
import { readToolSettings, writeToolSettings } from './tool-settings';
import { avatarAgent, registerAvatarDify } from './avatar-dify';

export type AvatarCallSettings = {
  speechMode?: 'native' | 'legacy' | 'agent' | 'minimax'; rtcAppId?: string; minimaxVoice?: string; minimaxModel?: string; enabled: boolean; model: 'vidu-s1' | 'vidu-s2'; persona: string; greeting: string;
  avatarId: string; imageUrl: string; voice: string; voiceProvider: 'qwen_omni' | 'doubao'; idleSeconds: number; maxSeconds: number;
  interruption: 'server' | 'semantic'; silenceMs: number; temperature: number;
  idleAction: boolean; personaEnhance: boolean; captions: boolean; updatedAt?: string;
};
const defaults: AvatarCallSettings = {
  rtcAppId: '', minimaxVoice: '', minimaxModel: 'speech-2.8-turbo', speechMode: 'native', enabled: false, model: 'vidu-s2', persona: '', greeting: '', avatarId: '', imageUrl: '',
  voice: '', voiceProvider: 'qwen_omni', idleSeconds: 60, maxSeconds: 300, interruption: 'semantic', silenceMs: 400,
  temperature: 0.7, idleAction: false, personaEnhance: false, captions: true,
};
const base = 'https://api.vidu.cn';
const adminPath = '/api/admin/assistant/call';
const callPath = '/api/assistant/call';
const minimaxKeyFrom = (settings: ReturnType<typeof readToolSettings>) => settings.secrets.minimaxApiKey || settings.secrets.avatarMinimaxKey;
const keyFrom = (settings: ReturnType<typeof readToolSettings>) => settings.secrets.avatarCallApiKey || process.env.VIDU_API_KEY?.trim() || '';
const current = (settings: ReturnType<typeof readToolSettings>) => ({ ...defaults, ...settings.avatarCall });
const within = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const short = (v: unknown, n: number): v is string => typeof v === 'string' && v.length <= n;
const httpsUrl = (value: string) => { try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; } };
const safeOrigin: RequestHandler = (req, res, next) => {
  if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: '不允许跨站操作。' });
  next();
};

export function parseAvatarSettings(body: any): AvatarCallSettings | null {
  if (!body || (body.speechMode !== undefined && !['native', 'legacy', 'agent', 'minimax'].includes(body.speechMode)) || !['vidu-s1', 'vidu-s2'].includes(body.model) || !['server', 'semantic'].includes(body.interruption)
    || !['qwen_omni', 'doubao'].includes(body.voiceProvider)
    || ['enabled', 'idleAction', 'personaEnhance', 'captions'].some(key => typeof body[key] !== 'boolean')
    || !short(body.persona, 8000) || !short(body.greeting, 1000) || !short(body.avatarId, 160)
    || (body.rtcAppId !== undefined && !short(body.rtcAppId, 128))
    || (body.minimaxVoice !== undefined && !short(body.minimaxVoice, 256))
    || (body.minimaxModel !== undefined && !['speech-2.8-turbo', 'speech-2.8-hd'].includes(body.minimaxModel))
    || !short(body.imageUrl, 2048) || !short(body.voice, 128)
    || (body.imageUrl.trim() && !httpsUrl(body.imageUrl.trim()))
    || !within(body.idleSeconds, 10, 300) || !Number.isInteger(body.idleSeconds)
    || !within(body.maxSeconds, 30, 600) || !Number.isInteger(body.maxSeconds) || body.idleSeconds > body.maxSeconds
    || !within(body.silenceMs, 200, 1500) || !Number.isInteger(body.silenceMs)
    || !within(body.temperature, 0, 1.5)) return null;
  const { enabled, model, persona, greeting, avatarId, imageUrl, voice, voiceProvider, idleSeconds, maxSeconds, interruption, silenceMs, temperature, idleAction, personaEnhance, captions } = body;
  return { rtcAppId: body.rtcAppId?.trim(), minimaxVoice: body.minimaxVoice?.trim(), minimaxModel: body.minimaxModel, speechMode: body.speechMode ?? 'native', enabled, model, persona: persona.trim(), greeting: greeting.trim(), avatarId: avatarId.trim(),
    imageUrl: imageUrl.trim(), voice: voice.trim(), voiceProvider, idleSeconds, maxSeconds, interruption, silenceMs,
    temperature, idleAction, personaEnhance, captions };
}

export function avatarCreateBody(config: AvatarCallSettings) {
  return {
    call_mode: 'video', character_id: '1', model: config.model,
    avatar: {
      persona: config.speechMode === 'agent' ? '按提供的文本播报。' : config.persona, name: '个人虚拟人',
      ...(config.avatarId ? { id: config.avatarId } : { image_uri: config.imageUrl }),
      ...(config.voice ? { voice: config.voice } : {}),
      ...(config.speechMode === 'agent' ? { greeting_disabled: true } : config.greeting ? { greeting_instruction: config.greeting } : {}),
      idle_action: config.idleAction, persona_enhance: config.speechMode !== 'agent' && config.personaEnhance,
    },
    ...(config.model === 'vidu-s2' ? { voice_model: { provider: config.voiceProvider, ...(config.speechMode === 'agent' && config.voice ? { doubao: { voice: config.voice } } : {}) } } : {}),
    // Recognition acknowledgements stay available even when visible captions are off.
    audio: { enable_transcription: true },
    vad: { type: config.interruption, silence_duration_ms: config.silenceMs },
    ...(config.speechMode === 'agent' ? {} : { llm: { temperature: config.temperature } }),
    // Text input does not refresh the provider's audio-idle clock. Enforce
    // inactivity locally and keep this fallback beyond our hard call limit.
    idle_timeout_seconds: (config.speechMode === 'legacy' || config.speechMode === 'agent') ? config.maxSeconds + 60 : config.idleSeconds,
  };
}

// Only explicit requests go to the realtime action channel. A visitor may also
// describe their own movements or ask a question about the same gesture.
function requestedAvatarAction(text: string) {
  const request = text.trim().replace(/^[，。！？、\s]+|[，。！？、?!\s]+$/gu, '');
  const match = request.match(/^(?:麻烦|请问|请)?(?:你)?(?:可不可以|能不能|可以|能|帮我|给我)?(?:再)?(把眼镜(?:摘|戴)(?:下来|掉|上去|上)?|摘(?:一下|下)?眼镜|戴(?:一下|上)?眼镜|站(?:起来|起身)|坐下(?:来)?|挥(?:一挥|挥|一下)?手|招(?:招|一下)?手|点(?:点|一下)?头|摇(?:摇|一下)?头|转(?:个|一下)?身|比(?:个)?心|笑(?:一笑|一下))(?:一下|吧|吗|嘛|呀|啊|好吗|好不好)?$/u);
  return match?.[1];
}

class ServiceError extends Error {}
const hangupMessages: Record<string, string> = {
  timeout: '数字人等待语音超时，通话已结束。',
  credit_insufficient: '数字人服务积分不足，通话已结束。',
  audit_violation: '数字人服务因内容审核结束了通话。',
  provider_closed: '云端语音服务已断开，请稍后重试。',
  ai_output_closed: '云端语音输出中断，请稍后重试。',
};
export function avatarHangupError(reason: unknown): string | undefined {
  if (reason === 'user_end') return undefined;
  return typeof reason === 'string' && Object.hasOwn(hangupMessages, reason)
    ? hangupMessages[reason] : '数字人服务结束了通话，请检查服务状态后重试。';
}
async function provider(key: string, pathname: string, body?: unknown, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(body ? 35_000 : 12_000);
  const response = await fetch(base + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' },
    redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    if (response.status === 401 || response.status === 403) throw new ServiceError('服务凭证无效或没有权限，请在后台检查。');
    if (response.status === 402 || result?.code === 'CreditInsufficient' || result?.reason === 'CreditInsufficient') throw new ServiceError('数字人服务积分不足。');
    if (response.status === 429) throw new ServiceError('数字人服务繁忙，请稍后再试。');
    throw new ServiceError(`数字人服务未接受请求（HTTP ${response.status}），请检查形象、音色或参考音频。`);
  }
  return result;
}

const dial = (url: string, key: string) => new WebSocket(url, { headers: { Authorization: `Token ${key}` }, handshakeTimeout: 10_000, maxPayload: 256 * 1024, followRedirects: false });

function cleanUserTranscript(text: string) {
  return text.trim().replace(/^(?:[\s，,、；;。？！?!]|\.(?!\d))+/u, '');
}

function isStandaloneHum(text: string) {
  return /^嗯+$/u.test(text.replace(/[\s\p{P}…~～]/gu, ''));
}

export function registerAvatarCall(app: Express, requireAdmin: RequestHandler, supabase: SupabaseClient | null,
  transport = { request: provider, dial },
  mediaUrls = { stripSignature: (url: string) => url, sign: (url: string) => url },
  asr: Pick<typeof voiceAsr, 'ready' | 'transcribe'> = voiceAsr, recognizeRealtime = recognizeContinuousPcmWithIflytek, synthesize = synthesizeAvatarVoice) {
  registerArchiveRoutes(app, requireAdmin, safeOrigin);
  registerAvatarDify(app, requireAdmin, safeOrigin);
  const sessions = new Map<string, { signal: AbortSignal; greet?: () => Promise<void>; send(text: string): Promise<void>; processing: boolean; input?: PassThrough; startRealtime?: () => void; observeAudio?: (pcm: Buffer, remotePeak?: string) => void }>();
  app.post(callPath + '/:session/greeting', safeOrigin, requireAdmin, async (req, res) => {
    const session = sessions.get(req.params.session as string);
    if (!session?.greet) return res.sendStatus(410);
    try { await session.greet(); res.sendStatus(204); }
    catch { res.status(502).json({ error: 'Agent 开场问候生成或发送失败。' }); }
  });
  app.post(callPath + '/:session/stream', safeOrigin, requireAdmin, raw({ type: 'application/octet-stream', limit: '64kb' }), (req, res) => {
    const session = sessions.get(String(req.params.session));
    const input = session?.input;
    if (!input || input.destroyed) return res.sendStatus(410);
    if (!Buffer.isBuffer(req.body) || !req.body.length || req.body.length % 2) return res.sendStatus(400);
    if (input.readableLength + input.writableLength > 96000) return res.status(429).json({error:'实时音频积压，请重新接通。'});
    session.startRealtime?.();
    session.startRealtime = undefined;
    session.observeAudio?.(req.body, req.get('X-Remote-Audio-Peak'));
    input.write(req.body);
    res.sendStatus(204);
  });
  app.post(callPath + '/:session/audio', safeOrigin, requireAdmin, raw({ type: 'application/octet-stream', limit: 960000 }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = sessions.get(req.params.session as string);
    if (!session || session.signal.aborted) return res.status(410).json({ error: '通话已结束，请重新接通。' });
    if (session.input) return res.sendStatus(409);
    if (!Buffer.isBuffer(req.body) || req.body.length < 3840 || req.body.length % 2) return res.status(400).json({ error: '需要 16kHz 单声道 PCM16 音频。' });
    if (session.processing) return res.status(429).json({ error: '上一句还在识别，请稍后再说。' });
    session.processing = true;
    const disconnected = new AbortController();
    const signal = AbortSignal.any([session.signal, disconnected.signal]);
    res.on('close', () => { if (!res.writableEnded) disconnected.abort(); });
    const started = Date.now();
    const diagnostic = { session: req.params.session, utterance: randomUUID(), audioMs: req.body.length / 32 };
    voiceLog('audio_received', diagnostic);
    try {
      const text = cleanUserTranscript(await asr.transcribe(req.body, signal));
      signal.throwIfAborted();
      voiceLog('recognized', { ...diagnostic, decodeMs: Date.now() - started, textLength: text.length });
      if (!/[\p{L}\p{N}]/u.test(text)) return res.status(422).json({ error: '收到音频，但未识别出文字；请检查麦克风或提高增益。' });
      if (isStandaloneHum(text)) return res.status(204).end();
      await session.send(text);
      voiceLog('text_sent', diagnostic);
      res.json({ text, decodeMs: Date.now() - started });
    } catch (error) {
      voiceLog('utterance_failed', { ...diagnostic, cancelled: signal.aborted });
      if (!res.destroyed) res.status(502).json({ error: signal.aborted ? '本句已取消。' : error instanceof Error ? error.message : '语音识别失败。' });
    } finally { session.processing = false; }
  });
  let busy = false;
  let lastCall = 0;
  let lastClone = 0;
  const masked = (stored: ReturnType<typeof readToolSettings>) => ({ ...current(stored), rtcConfigured: !!stored.secrets.avatarRtcKey, minimaxConfigured: !!minimaxKeyFrom(stored), configured: Boolean(keyFrom(stored)) });
  app.get(adminPath + '/settings', requireAdmin, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json(masked(readToolSettings())); }
    catch { res.status(500).json({ error: '读取失败，请检查应用配置加密密钥。' }); }
  });
  app.put(adminPath + '/settings', safeOrigin, requireAdmin, (req, res) => {
    const next = parseAvatarSettings(req.body);
    const key = req.body?.apiKey;
    if (!next || ['rtcAppKey', 'minimaxApiKey'].some(field => req.body[field] !== undefined && !short(req.body[field], 16000)) || (key !== undefined && (!short(key, 300) || (key.trim() && !/^vda_[\w-]+$/.test(key.trim()))))) {
      return res.status(400).json({ error: '设置格式不正确，请检查密钥、形象链接和通话时长。' });
    }
    try {
      const stored = readToolSettings();
      if (req.body.speechMode === undefined) next.speechMode = current(stored).speechMode;
      if (next.speechMode === 'legacy' && (next.model !== 'vidu-s2' || next.voiceProvider !== 'qwen_omni')) {
        return res.status(400).json({ error: '旧版转写需要 S2 模型和 Qwen Omni 音色服务。' });
      }
      if (next.speechMode === 'agent' && (next.model !== 'vidu-s2' || next.voiceProvider !== 'doubao')) {
        return res.status(400).json({ error: 'Agent 播报需要 S2 模型和豆包音色服务。' });
      }
      for (const field of ['rtcAppId', 'minimaxVoice', 'minimaxModel'] as const) next[field] ??= current(stored)[field];
      if (req.body.rtcAppKey?.trim()) stored.secrets.avatarRtcKey = req.body.rtcAppKey.trim();
      if (req.body.minimaxApiKey?.trim()) stored.secrets.avatarMinimaxKey = req.body.minimaxApiKey.trim();
      const component = next.speechMode === 'minimax';
      if (component && next.enabled && (!next.rtcAppId || !stored.secrets.avatarRtcKey || !minimaxKeyFrom(stored) || !next.minimaxVoice || !avatarAgent(stored, 'config-check'))) {
        return res.status(400).json({ error: '请先配置 Dify Agent、MiniMax 密钥和音色，以及阿里云 RTC App ID 和 App Key。' });
      }
      if (key?.trim()) stored.secrets.avatarCallApiKey = key.trim();
      if (next.enabled && (!keyFrom(stored) || (!component && next.speechMode !== 'agent' && !next.persona) || (!next.avatarId && !next.imageUrl))) {
        return res.status(400).json({ error: component || next.speechMode === 'agent' ? '启用前请填写 API Key 和形象。' : '启用前请填写 API Key、人设和形象。' });
      }
      stored.avatarCall = { ...next, imageUrl: mediaUrls.stripSignature(next.imageUrl), updatedAt: new Date().toISOString() };
      writeToolSettings(stored);
      res.set('Cache-Control', 'no-store').json(masked(stored));
    } catch { res.status(500).json({ error: '保存失败，请配置应用加密密钥并检查目录权限。' }); }
  });
  app.get(adminPath + '/voices', requireAdmin, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const key = keyFrom(readToolSettings());
      if (!key) return res.status(400).json({ error: '请先保存服务密钥。' });
      const body = await transport.request(key, '/live/v1/voices');
      if (!Array.isArray(body?.voices)) throw new ServiceError('音色列表返回格式异常。');
      const sources = [
        { items: body.voices, shared: false },
        { items: Array.isArray(body.public_voices) ? body.public_voices : [], shared: true },
      ];
      const voices = new Map<string, { voice: string; provider: string; shared: boolean }>();
      for (const { items, shared } of sources) {
        for (const item of items) {
          const voice = item?.voice;
          if (typeof voice !== 'string' || !voice.trim() || !short(voice, 128)) continue;
          const id = JSON.stringify([item.provider, voice]);
          if (voices.has(id)) continue;
          voices.set(id, {
            voice, shared,
            provider: typeof item.provider === 'string' && item.provider.length <= 32 ? item.provider : '',
          });
        }
      }
      res.json({ voices: [...voices.values()] });
    } catch (e) { res.status(502).json({ error: e instanceof ServiceError ? e.message : '暂时无法读取云端音色。' }); }
  });
  app.get(adminPath + '/avatars', requireAdmin, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const key = keyFrom(readToolSettings());
      if (!key) return res.status(400).json({ error: '请先保存服务密钥。' });
      const avatars = [];
      for (let page = 0; page < 5; page++) {
        const body = await transport.request(key, `/live/v1/avatars?pager.page=${page}&pager.pagesz=100`);
        if (!Array.isArray(body?.items)) throw new ServiceError('形象列表返回格式异常。');
        for (const item of body.items) {
          if (item?.id === undefined || item?.id === null) continue;
          const id = String(item.id);
          if (!id || id.length > 160) continue;
          avatars.push({
            id,
            name: typeof item.name === 'string' ? item.name : '',
            imageUrl: typeof item.image_uri === 'string' && httpsUrl(item.image_uri) ? item.image_uri : '',
            status: typeof item.status === 'string' ? item.status : '',
            createdAt: typeof item.created_at === 'string' ? item.created_at : '',
          });
        }
        if (body.items.length < 100) break;
      }
      res.json({ avatars });
    } catch (e) { res.status(502).json({ error: e instanceof ServiceError ? e.message : '暂时无法读取云端形象。' }); }
  });
  app.post(adminPath + '/voices', safeOrigin, requireAdmin, async (req, res) => {
    const { audioUrl, name, transcript, voiceProvider } = req.body || {};
    if (!short(audioUrl, 2048) || !httpsUrl(audioUrl) || !short(name, 64) || !/^[a-zA-Z0-9_]{1,64}$/.test(name) || !short(transcript, 4096) || !['qwen_omni', 'doubao'].includes(voiceProvider)) {
      return res.status(400).json({ error: '请填写 HTTPS 参考音频地址，音色名只能使用字母、数字和下划线。' });
    }
    try {
      const key = keyFrom(readToolSettings());
      if (!key) return res.status(400).json({ error: '请先保存服务密钥。' });
      if (Date.now() - lastClone < 35_000) return res.status(429).json({ error: '请稍后再发起下一次克隆。' });
      lastClone = Date.now();
      const body = await transport.request(key, '/live/v1/voices/clone', {
        audio_url: mediaUrls.sign(audioUrl), voice: name, language: 'zh', provider: voiceProvider, ...(transcript.trim() ? { text: transcript.trim() } : {}),
      });
      if (!short(body.voice, 128) || !body.voice) throw new ServiceError('未收到新音色，请先刷新云端音色列表确认结果。');
      res.json({ voice: body.voice });
    } catch (e) { res.status(502).json({ error: e instanceof ServiceError ? e.message : '克隆未确认，请先刷新音色列表再重试。' }); }
  });

  // The initial rollout is available to signed-in administrators on the public site.
  // A browser never receives the long-lived key; only the short-lived media credentials.
  app.get(callPath + '/status', requireAdmin, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const stored = readToolSettings();
      const config = current(stored);
      res.json({ enabled: Boolean(config.enabled && keyFrom(stored)), captions: config.captions });
    } catch { res.json({ enabled: false, captions: false }); }
  });
  app.post(callPath, safeOrigin, requireAdmin, async (req, res) => {
    let stored;
    try { stored = readToolSettings(); }
    catch { return res.status(503).json({ error: '暂时无法读取通话配置。' }); }
    const config = current(stored);
    const key = keyFrom(stored);
    if (!config.enabled || !key) return res.status(503).json({ error: '数字人通话尚未启用。' });
    if (req.get('X-Voice-Capture') !== VOICE_CAPTURE_VERSION) return res.status(409).json({ error: '语音功能已更新，请刷新页面后重新发起通话。' });
    const id = randomUUID();
    const component = config.speechMode === 'minimax';
    const agentMode = component || config.speechMode === 'agent';
    const ask = agentMode ? avatarAgent(stored, 'avatar-' + id) : null;
    if (component && (!ask || !config.rtcAppId || !stored.secrets.avatarRtcKey || !minimaxKeyFrom(stored) || !config.minimaxVoice)) return res.status(400).json({ error: '组件版通话配置不完整。' });
    if (!component && agentMode && (!ask || config.model !== 'vidu-s2' || config.voiceProvider !== 'doubao')) {
      return res.status(400).json({ error: '请配置所选 Agent 的密钥，并选择 S2 模型和豆包音色服务。' });
    }
    const externalAsr = config.speechMode === 'legacy' || agentMode;
    if (config.speechMode === 'legacy' && (config.model !== 'vidu-s2' || config.voiceProvider !== 'qwen_omni')) return res.status(400).json({ error: '独立语音识别需要 vidu-s2 / qwen_omni，请在后台调整。' });
    if (busy || Date.now() - lastCall < 3000) return res.status(429).json({ error: '已有通话正在进行，请稍后重试。' });
    busy = true;
    const { iflytekAppId: appId, secrets } = stored;
    const credentials = appId && secrets.iflytekApiKey && secrets.iflytekApiSecret
      ? { appId, apiKey: secrets.iflytekApiKey, apiSecret: secrets.iflytekApiSecret } : null;
    try { if (externalAsr && !credentials) await asr.ready(); }
    catch { busy = false; return res.status(503).json({ error: '开源语音模型未就绪，请检查服务器安装日志。' }); }
    if (res.destroyed) { busy = false; return; }
    lastCall = Date.now();
    const conn = randomUUID();
    const created = new Date();
    const visitor = req.get('X-Call-Visitor');
    let archive: ReturnType<typeof openCallArchive>;
    const clientStart = Number(req.get('X-Call-Start'));
    const started = Math.min(created.getTime(), Math.max(created.getTime() - 300000, clientStart || created.getTime()));
    try { archive = openCallArchive(visitor || '', id, req.get('X-Call-Mime') || '', started); }
    catch { busy = false; return res.status(503).json({ error: '无法创建通话档案。' }); }
    const abort = new AbortController();
    let liveId = '';
    const captionIds = new Set<string>();
    let sequence = 0;
    let upstream: WebSocket | undefined;
    let readyAt: number | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    let generating = false;
    let playback: AbortController | undefined;
    let logAudioWindow: (() => void) | undefined;
    let pongs = true;
    let rtc: { token: string; userId: string } | undefined;
    function event(type: string, data: unknown = null) {
      if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
    }
    function signal(type: number, payload: unknown) {
      upstream?.send(JSON.stringify({ type, live_id: liveId, conn_id: conn, seq_id: ++sequence, payload }), () => {});
    }
    function touchInput() {
      clearTimeout(idle);
      if (done || generating || playback) return;
      idle = setTimeout(() => finish('idle_timeout', '长时间没有新的语音输入，通话已结束。'), config.idleSeconds * 1000);
    }
    function interruptPlayback() {
      if (!playback) return;
      playback.abort();
      playback = undefined;
      signal(7, {});
      touchInput();
    }
    function finish(reason: string, error?: string, remoteReason?: string) {
      if (done) return;
      done = true;
      logAudioWindow?.();
      sessions.delete(id);
      voiceLog('call_end', { session: id, reason, remoteReason });
      try { archive?.end(reason); } catch { console.error('[avatar-call] archive end failed'); }
      abort.abort();
      clearTimeout(retry); clearTimeout(limit); clearTimeout(idle); clearInterval(heartbeat);
      if (upstream?.readyState === WebSocket.OPEN) {
        signal(5, { hangup: { hangup_reason: component ? 'client_hangup' : 'user_end' } });
        upstream.close();
        const kill = setTimeout(() => upstream?.terminate(), 1500);
        kill.unref();
      } else upstream?.terminate();
      busy = false;
      if (!res.destroyed && !res.writableEnded) { event(error ? 'error' : 'end', error || reason); res.end(); }
      if (supabase) void Promise.resolve(supabase.from('portfolio_avatar_calls').insert({
        id, started_at: created.toISOString(), ended_at: new Date().toISOString(), outcome: reason,
        setup_ms: readyAt ? readyAt - created.getTime() : null, settings_version: config.updatedAt || null,
      })).then(({ error }) => { if (error) console.warn('[avatar-call] session record unavailable', error.code); })
        .catch(() => console.warn('[avatar-call] session record unavailable'));
    }
    res.on('close', () => finish('client_closed'));
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    event('connecting', { sessionId: id });
    limit = setTimeout(() => finish('setup_timeout', '连接超时，请稍后重试。'), 60_000);
    heartbeat = setInterval(() => {
      logAudioWindow?.();
      if (res.destroyed) return finish('client_closed');
      if (upstream?.readyState === WebSocket.OPEN) {
        if (!pongs) return finish('connection_lost', '通话服务连接中断。');
        pongs = false;
        upstream.ping(undefined, undefined, () => {});
      }
      res.write(': keepalive\n\n');
    }, 10_000);
    try {
      const imageUrl = config.avatarId ? config.imageUrl : mediaUrls.sign(config.imageUrl);
      let session;
      if (component) {
        const expiry = Math.floor(Date.now() / 1000) + config.maxSeconds + 180;
        const member = (uid: string) => artcMember(config.rtcAppId!, secrets.avatarRtcKey, id, uid, expiry);
        const publisher = member('avatar');
        rtc = member('visitor');
        session = await transport.request(key, '/live/v1/external-lives', {
          ...(config.avatarId ? { avatar_id: config.avatarId } : { image_uri: imageUrl }),
          action: { enabled: true },
          persona: '面向镜头自然交流。倾听时目光专注，自然眨眼，偶尔轻轻点头。说话时表情跟随语意变化：问候时略带笑意，疑惑时轻抬眉，安慰时目光柔和。表情之间平缓过渡，停顿时自然放松。访客明确请求动作时配合，普通聊天时手势适度。',
          rtc_info: { provider: 'artc', app_id: config.rtcAppId, channel_id: id, user_id: publisher.userId, token: publisher.token },
        }, abort.signal);
      } else {
        session = await transport.request(key, '/live/s_avatar/realtime', avatarCreateBody({ ...config, imageUrl }), abort.signal);
        rtc = { token: session.rtc?.token, userId: session.rtc?.user_id };
      }
      if (done) return;
      if (typeof session.live?.id !== 'string' || !session.live.id || typeof rtc.token !== 'string' || !rtc.token || typeof rtc.userId !== 'string' || !rtc.userId) {
        return finish('invalid_session', '通话服务未返回完整的入会凭证。');
      }
      liveId = session.live.id;
      const query = new URLSearchParams({ live_id: liveId, conn_id: conn });
      upstream = transport.dial(component ? 'wss://api.vidu.cn/live/v1/external-lives/' + encodeURIComponent(liveId) + '/stream?conn_id=' + conn
        : 'wss://api.vidu.cn/live/ws/live/connect?' + query, key);
      const init = () => { if (upstream?.readyState === WebSocket.OPEN && !done) signal(1, { conn_init: { version: 1 } }); };
      upstream.on('open', init);
      upstream.on('pong', () => { pongs = true; });
      upstream.on('message', raw => {
        if (done) return;
        let message: any;
        try { message = JSON.parse(raw.toString()); } catch { return; }
        if (message?.type === 104 && message.payload?.msg?.source === 'text_action') {
          const result = message.payload.msg;
          voiceLog('vidu_action_result', { session: id, msgId: result.msg_id, success: result.success === true, code: result.code });
          return;
        }
        const ack = message?.payload?.conn_init_ack;
        if (message?.type === 2 && ack && !readyAt) {
          clearTimeout(retry);
          if (ack.success === true) {
            readyAt = Date.now();
            clearTimeout(limit);
            limit = setTimeout(() => finish('time_limit'), config.maxSeconds * 1000);
            if (externalAsr) {
              touchInput();
              const input = credentials ? new PassThrough() : undefined;
              const sendTurn = async (text: string, greeting = false) => {
                if (done || upstream?.readyState !== WebSocket.OPEN) throw new Error('数字人连接已断开。');
                const recordInput = () => {
                  archive?.line('user', text);
                  event('speech');
                  if (config.captions) event('caption', { role: 'user', text });
                };
                const transcript = (content: string) => ({ text_msg: { msg_id: randomUUID(), content, timestamp: Date.now() } });
                if (component) {
                  interruptPlayback();
                  signal(9, transcript(greeting ? '微笑着向镜头轻轻挥手打招呼' : text));
                }
                const action = config.speechMode === 'agent' && !greeting ? requestedAvatarAction(text) : undefined;
                if (action) {
                  const msgId = randomUUID();
                  signal(101, { text_action: { msg_id: msgId, content: action } });
                  voiceLog('vidu_action_sent', { session: id, msgId });
                }
                let answer: string | undefined;
                if (ask) {
                  if (!greeting) recordInput();
                  generating = true;
                  clearTimeout(idle);
                  const query = (component || action) && !greeting
                    ? '视频通话中，以下访客原话已同步发送给画面做动作匹配。若访客请你做动作，用第一人称简短接话，例如“摘眼镜”可以答“好呀，我来摘。”你看不到执行结果。若访客在提问或描述自己的动作，直接回应原意。只输出自然口语，通常一两句即可。\n访客原话：' + text
                    : text;
                  const started = Date.now();
                  if (component) {
                    const control = new AbortController();
                    playback = control;
                    const playing = AbortSignal.any([abort.signal, control.signal]);
                    let queued = Promise.resolve();
                    let sent = false;
                    let firstSentence = true;
                    let spoken = '';
                    let recorded = false;
                    let releaseFirstFrame!: () => void;
                    const firstFrame = new Promise<void>(resolve => { releaseFirstFrame = resolve; });
                    const recordAnswer = (content: string) => {
                      if (recorded || !content) return;
                      recorded = true;
                      archive?.line('assistant', content);
                      if (config.captions) event('caption', { role: 'assistant', text: content });
                    };
                    const enqueue = (sentence: string) => {
                      if (firstSentence) {
                        firstSentence = false;
                        voiceLog('dify_first_sentence', { session: id, greeting, elapsedMs: Date.now() - started });
                      }
                      queued = queued.then(async () => {
                        playing.throwIfAborted();
                        let announced = false;
                        for await (const audio of synthesize(minimaxKeyFrom(stored), config.minimaxModel!, config.minimaxVoice!, sentence, playing)) {
                          for (let offset = 0; offset < audio.length; offset += 4800) {
                            playing.throwIfAborted();
                            if (!announced) {
                              signal(10, transcript(sentence));
                              announced = true;
                              spoken += sentence;
                            }
                            const frame = audio.subarray(offset, offset + 4800);
                            await new Promise<void>((resolve, reject) => upstream!.send(frame, error => error ? reject(error) : resolve()));
                            playing.throwIfAborted();
                            if (!sent) {
                              sent = true;
                              voiceLog('vidu_first_pcm_sent', { session: id, greeting, elapsedMs: Date.now() - started });
                              event('reply');
                              releaseFirstFrame();
                            }
                            await delay(frame.length / 48, undefined, { signal: playing });
                          }
                        }
                      }).catch(() => {
                        if (!playing.aborted) finish('audio_send_failed', 'MiniMax 合成或组件音频发送失败，请检查服务日志。');
                        releaseFirstFrame();
                      });
                    };
                    try {
                      answer = await ask(query, playing, enqueue);
                      voiceLog('dify_answer_ready', { session: id, greeting, elapsedMs: Date.now() - started });
                      await firstFrame;
                      if (!playing.aborted) recordAnswer(answer);
                    } catch {
                      if (!playing.aborted) {
                        interruptPlayback();
                        throw new Error('Dify Agent 回答失败，请检查应用运行日志。');
                      }
                    } finally {
                      if (!done && playing.aborted) recordAnswer(spoken);
                      generating = false;
                      void queued.finally(() => { if (playback === control) { playback = undefined; touchInput(); } });
                      touchInput();
                    }
                    return;
                  }
                  try {
                    answer = await ask(query, abort.signal);
                    voiceLog('dify_answer_ready', { session: id, greeting, elapsedMs: Date.now() - started });
                  }
                  catch { throw new Error('Dify Agent 回答失败，请检查应用运行日志。'); }
                  finally { generating = false; touchInput(); }
                  abort.signal.throwIfAborted();
                }
                const payload = answer === undefined
                  ? { text_msg: { msg_id: randomUUID(), content: text, timestamp: Date.now() } }
                  : { text_tts: { msg_id: randomUUID(), content: answer } };
                await new Promise<void>((resolve, reject) => {
                  const timer = setTimeout(() => reject(new Error('发送文字超时，请挂断重连。')), 5000);
                  upstream!.send(JSON.stringify({ type: ask ? 100 : 99, live_id: liveId, conn_id: conn, seq_id: ++sequence,
                    payload }), error => {
                    clearTimeout(timer); if (error) reject(new Error('发送文字失败，请挂断重连。')); else resolve();
                  });
                });
                abort.signal.throwIfAborted();
                touchInput();
                if (answer !== undefined) {
                  archive?.line('assistant', answer);
                  event('reply');
                  if (config.captions) event('caption', { role: 'assistant', text: answer });
                } else recordInput();
              };
              let opening: Promise<void> | undefined;
              const greet = ask ? () => opening ??= sendTurn(
                '视频通话刚接通，请以你的身份主动向访客问好，只输出可以直接说出口的一两句自然问候。'
                + (component ? '\n本次视频通话中，访客的原话会同时交给数字人画面匹配动作。后续遇到挥手、站起来等请求，请自然回应，只说台词。你看不到画面执行结果，不要声称动作已经完成。' : '')
                + (config.greeting ? '\n本次开场要求：' + config.greeting : ''), true) : undefined;
              sessions.set(id, { input, signal: abort.signal, processing: false, greet, send: async text => {
                if (greet) await greet();
                await sendTurn(text);
              } });
              if (input) {
                const turn = new AvatarSpeechTurn();
                let finals = 0;
                let received = 0, forwarded = 0, activeBytes = 0, remotePeak: number | null = null;
                let previousReceived = 0, previousForwarded = 0, previousFinals = 0, windowStart = Date.now();
                sessions.get(id)!.observeAudio = (pcm, remote) => {
                  received += pcm.length;
                  for (let start = 0; start < pcm.length; start += 1280) {
                    const end = Math.min(start + 1280, pcm.length);
                    let sum = 0;
                    for (let i = start; i < end; i += 2) sum += pcm.readInt16LE(i) ** 2;
                    // RMS above -40 dBFS indicates energy, including environmental noise.
                    if (sum >= (end - start) / 2 * 327.68 ** 2) {
                      activeBytes += end - start;
                    }
                  }
                  if (remote && /^\d{1,3}$/.test(remote) && Number(remote) <= 100) remotePeak = Math.max(remotePeak ?? 0, Number(remote));
                };
                logAudioWindow = () => {
                  const now = Date.now();
                  voiceLog('stream_window', { session: id, windowMs: now - windowStart,
                    receivedMs: (received - previousReceived) / 32, activeMs: activeBytes / 32,
                    forwardedMs: (forwarded - previousForwarded) / 32, queuedMs: (received - forwarded) / 32,
                    finals: finals - previousFinals, remotePeak });
                  windowStart = now; previousReceived = received; previousForwarded = forwarded;
                  previousFinals = finals; activeBytes = 0; remotePeak = null;
                };
                let pending = Promise.resolve();
                const endpoint = new SmartTurnEndpoint(turn, raw => {
                  const text = cleanUserTranscript(raw);
                  if (!/[\p{L}\p{N}]/u.test(text) || isStandaloneHum(text)) return;
                  voiceLog('realtime_turn', { session: id, textLength: text.length });
                  pending = pending.then(async () => { await sessions.get(id)?.send(text); })
                    .catch(error => finish('text_send_failed', error instanceof Error ? error.message : '发送失败，请重新接通。'));
                }, fields => voiceLog('smart_turn', { session: id, ...fields }));
                abort.signal.addEventListener('abort', () => endpoint.close(), { once: true });
                let cancel: (() => void) | undefined;
                abort.signal.addEventListener('abort', () => { input.destroy(); cancel?.(); }, { once: true });
                sessions.get(id)!.startRealtime = () => {
                  voiceLog('stream_started', { session: id });
                  void recognizeRealtime(input, credentials, {
                    registerTask(task) { cancel = task.cancel; },
                    onProgress(bytes: number, frame?: Buffer) {
                      forwarded = bytes;
                      if (done) return;
                      endpoint.progress(bytes, frame);
                    },
                    isCancelled: () => done,
                    onEmptyFinal(segId: number) {
                      if (done || !turn.discardPartial(segId)) return;
                      voiceLog('asr_partial_cleared', { session: id, segId });
                      endpoint.evaluate();
                    },
                    onPartial(segId: number) {
                      if (done) return;
                      if (component) interruptPlayback();
                      turn.partial(segId, Date.now());
                      touchInput();
                    },
                    onResult(segments) {
                      if (done) return;
                      finals = segments.length;
                      for (const { segId, text, end } of segments) {
                        turn.final(segId, text, Date.now());
                        // Only speech identified by ASR can extend the turn. Room noise
                        // and loudspeaker echo can keep PCM energy high throughout a call.
                        if (Number.isFinite(end)) turn.observeVoice(Math.min(forwarded / 32, end * 1000));
                      }
                      endpoint.evaluate();
                      touchInput();
                    },
                  }).then(() => { if (!done) finish('asr_closed', '实时转写连接已结束，请重新接通。'); })
                    .catch(() => { if (!done) finish('asr_error', '后台实时转写服务连接失败，请检查服务状态后重新接通。'); });
                };
              }
            }
            voiceLog('call_ready', { session: id, liveId, asr: externalAsr ? (credentials ? 'iflytek' : 'local') : 'vidu' });
            event('ready', { ...rtc, sessionId: id, speechMode: externalAsr ? 'legacy' : 'native', replySource: agentMode ? 'dify' : 'vidu', realtime: externalAsr && !!credentials });
          } else if (ack.error_code === 'NOT_READY') retry = setTimeout(init, 2000);
          else finish('handshake_rejected', '数字人未能就绪，请检查后台配置。');
        } else if (readyAt && (message?.type === 9 || message?.type === 10)) {
          const content = message.payload?.text_msg?.content;
          if (typeof content === 'string' && content.trim()) {
            const role = message.type === 9 ? 'user' : 'assistant';
            if (agentMode || (externalAsr && role === 'user')) return; // Echo of our own text input.
            const text = role === 'user' ? cleanUserTranscript(content) : content.trim();
            if (!text) return;
            const msgId = message.payload.text_msg.msg_id;
            if (msgId != null) {
              const key = role + '/' + msgId;
              if (captionIds.has(key)) return;
              captionIds.add(key);
            }
            voiceLog('provider_caption', { session: id, role, textLength: text.length });
            try { archive?.line(role, text); } catch { return finish('archive_failed', '通话文字保存失败。'); }
            event(role === 'user' ? 'speech' : 'reply');
            if (config.captions) event('caption', { role, text: text.slice(0, 500) });
          }
        } else if (message?.type === 6) {
          const reason = message.payload?.hangup?.hangup_reason;
          const known = typeof reason === 'string' && (reason === 'user_end' || Object.hasOwn(hangupMessages, reason));
          finish('remote_ended', avatarHangupError(reason), known ? reason : 'unknown');
        }
      });
      upstream.on('close', () => finish('connection_lost', '通话连接已断开。'));
      upstream.on('error', () => finish('connection_error', '暂时无法连接通话服务。'));
    } catch (e) {
      finish('create_failed', e instanceof ServiceError ? e.message : '创建通话失败，请稍后重试。');
    }
  });
}
