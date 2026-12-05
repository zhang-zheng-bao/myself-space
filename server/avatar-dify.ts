import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, Express, RequestHandler } from 'express';
import { readToolSettings, writeToolSettings } from './tool-settings';

async function* eventLines(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const parts = pending.split('\n');
      pending = parts.pop() ?? '';
      yield* parts;
      if (done) {
        if (pending) yield pending;
        return;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function avatarAgent(stored: ReturnType<typeof readToolSettings>, user: string) {
  const custom = stored.avatarDifyAgent === 'custom';
  const key = custom ? stored.secrets.avatarDifyKey : process.env.DIFY_API_KEY?.trim();
  if (!key) return null;
  let conversationId = '';
  return async (query: string, signal: AbortSignal) => {
    const base = (process.env.DIFY_API_BASE || 'https://api.dify.ai/v1').replace(/\/$/, '');
    const response = await fetch(base + '/chat-messages', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query.trim(), inputs: custom ? {} : { visitor_memory: '' }, response_mode: 'streaming', user, conversation_id: conversationId }),
    });
    if (!response.ok || !response.body) throw new Error(`Dify 请求失败（HTTP ${response.status}），请检查应用密钥和应用类型。`);
    let nextId = conversationId;
    let answer = '';
    for await (const line of eventLines(response.body)) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5));
      if (typeof event.conversation_id === 'string') nextId = event.conversation_id;
      if (event.event === 'error') break;
      if (event.event === 'message_end') {
        const spokenAnswer = answer.replace(/\\?<think\s*>[\s\S]*?(?:\\?<\/think\s*>|$)/gi, '').trim();
        if (!spokenAnswer) break;
        conversationId = nextId;
        return spokenAnswer;
      }
      if (typeof event.answer !== 'string') continue;
      if (event.event === 'message_replace') answer = event.answer;
      if (event.event === 'message' || event.event === 'agent_message') answer += event.answer;
    }
    throw new Error('Dify 没有返回完整回答，请检查应用运行日志。');
  };
}

export function registerAvatarDify(app: Express, admin: RequestHandler, origin: RequestHandler) {
  const route = '/api/admin/assistant/call/dify';
  const state = (stored: ReturnType<typeof readToolSettings>) => ({
    agent: stored.avatarDifyAgent ?? 'shiba',
    customConfigured: Boolean(stored.secrets.avatarDifyKey),
    shibaConfigured: Boolean(process.env.DIFY_API_KEY?.trim()),
  });
  app.get(route, admin, (_req, res) => {
    res.set('Cache-Control', 'no-store').json(state(readToolSettings()));
  });
  app.put(route, origin, admin, (req, res) => {
    const { agent, apiKey = '' } = req.body ?? {};
    if (!['shiba', 'custom'].includes(agent) || typeof apiKey !== 'string' || !/^[\x21-\x7e]{0,300}$/.test(apiKey)) {
      return res.status(400).json({ error: '请检查 Agent 选项和应用密钥。' });
    }
    const stored = readToolSettings();
    if (agent === 'custom') {
      if (apiKey) stored.secrets.avatarDifyKey = apiKey;
      if (!stored.secrets.avatarDifyKey) return res.status(400).json({ error: '请填写自定义应用的 API Key。' });
    }
    stored.avatarDifyAgent = agent;
    writeToolSettings(stored);
    res.set('Cache-Control', 'no-store').json(state(stored));
  });
  app.post(route + '/test', origin, admin, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const query = req.body?.query;
    if (typeof query !== 'string' || !query.trim() || query.length > 2000) return res.status(400).json({ error: '请输入 1–2000 字的测试问题。' });
    let stored: ReturnType<typeof readToolSettings>;
    try { stored = readToolSettings(); } catch (error) { return next(error); }
    const ask = avatarAgent(stored, 'admin-test-' + randomUUID());
    if (!ask) return res.status(400).json({ error: '所选 Agent 缺少应用密钥。' });
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      res.json({ answer: await ask(query, controller.signal) });
    } catch {
      if (!res.destroyed) res.status(502).json({ error: 'Dify 试答失败，请检查应用配置和运行日志。' });
    } finally { controller.abort(); }
  });
  const settingsError: ErrorRequestHandler = (_error, _req, res, next) => {
    if (res.headersSent) return next(_error);
    res.status(500).json({ error: '无法读写 Agent 设置，请检查服务端配置密钥和目录权限。' });
  };
  app.use(route, settingsError);
}
