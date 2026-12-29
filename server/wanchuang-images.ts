import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import type { Express, RequestHandler, Response } from 'express';
import { readToolSettings, writeToolSettings, type Settings } from './tool-settings';

type Model = { id: string; name: string; enabled: boolean; edits: boolean };
type Provider = { id: string; name: string; enabled: boolean; baseUrl: string; models: Model[] };
type ImageSettings = Settings & { imageProviders?: Provider[] };
const keyFor = (id: string) => `imageProvider:${id}`;
const MiB = 1024 * 1024;
const sizes = new Map(Object.entries({
  '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536', '16:9': '1536x864',
  '9:16': '864x1536', '4:3': '1344x1008', '3:4': '1008x1344', '21:9': '1792x768',
}));
const modelId = /^[a-zA-Z0-9/.:_@+-]{1,200}$/;

class ImageError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
function fail(res: Response, error: unknown) {
  if (error instanceof ImageError) res.status(error.status).json({ error: error.message });
  else res.status(503).json({ error: '读写生图配置失败，请检查服务器配置加密密钥和权限。' });
}
function text(input: unknown, max: number, label: string) {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max) {
    throw new ImageError(`请填写不超过 ${max} 字的${label}`);
  }
  return input.trim();
}

// Accept only HTTPS DNS names. The actual socket lookup below also checks every
// resolved address so a DNS change cannot bypass validation between requests.
function publicUrl(raw: string, asset = false) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ImageError('请填写正确的 HTTPS 地址'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.includes('#') ||
      !url.hostname.includes('.') || net.isIP(url.hostname) || url.hostname.includes(':') ||
      /\.(localhost|local|internal)\.?$/i.test(url.hostname) || (!asset && url.href.includes('?'))) {
    throw new ImageError('请使用公网 HTTPS 域名和默认端口，不要包含账号、查询参数或锚点');
  }
  return url;
}

const blocked = new net.BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(ip, prefix);
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
const safeLookup: net.LookupFunction = (host, options, callback) => {
  dns.lookup(host, { all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    if (!addresses.length || addresses.some(({ address, family }) => family === 6
      ? !globalV6.check(address, 'ipv6') || blocked.check(address, 'ipv6')
      : blocked.check(address))) {
      return callback(new ImageError('供应商或图片地址必须指向公网', 502), '', 4);
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};

type Call = { signal: AbortSignal; maxBytes: number; key?: string; body?: Buffer; type?: string };
function exchange(url: URL, { signal, maxBytes, key, body, type }: Call) {
  return new Promise<Buffer>((resolve, reject) => {
    // No automatic redirects: never forward the bearer token to a redirect target.
    const request = https.request(url, {
      agent: false, lookup: safeLookup, signal, method: body ? 'POST' : 'GET',
      headers: {
        ...(key && { Authorization: `Bearer ${key}` }),
        ...(body && { 'Content-Type': type!, 'Content-Length': body.length }),
      },
    }, response => {
      const status = response.statusCode || 0;
      if (status < 200 || status >= 300) {
        response.destroy();
        reject(new ImageError(status === 401 || status === 403 ? '服务鉴权失败，请检查供应商密钥和模型权限' :
          status === 429 ? '上游请求过多或额度不足，请稍后重试' :
          `上游请求失败（HTTP ${status}），请检查接口地址、模型和图片参数`, 502));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('error', reject);
      response.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) response.destroy(new ImageError('供应商返回内容过大', 502));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
    });
    request.on('error', reject);
    request.end(body);
  });
}

function credentials(input: any, config: ImageSettings) {
  const id = text(input?.id, 64, '供应商标识');
  if (!/^[\w-]+$/.test(id)) throw new ImageError('供应商标识无效');
  const url = publicUrl(text(input.baseUrl, 2048, '供应商接口地址'));
  if (/\/(?:models|images\/(?:generations|edits))\/?$/i.test(url.pathname)) {
    throw new ImageError('请填写接口根地址（如 https://api.openai.com/v1），不要包含具体接口');
  }
  const baseUrl = url.href.replace(/\/+$/, '');
  const existing = config.imageProviders?.find(p => p.id === id);
  let key = config.secrets[keyFor(id)] || '';
  if (input.apiKey != null && typeof input.apiKey !== 'string') throw new ImageError('密钥格式无效');
  if (input.apiKey?.trim()) {
    key = input.apiKey.trim();
    if (!/^[!-~]{1,8192}$/.test(key)) throw new ImageError('密钥格式无效');
  } else if (key && existing?.baseUrl !== baseUrl) {
    throw new ImageError('更改接口地址后请重新输入 API Key');
  }
  return { id, baseUrl, key };
}

function saveProviders(rows: unknown, config: ImageSettings) {
  if (!Array.isArray(rows) || rows.length > 20) throw new ImageError('最多可配置 20 家供应商');
  const ids = new Set<string>();
  const secrets = { ...config.secrets };
  for (const p of config.imageProviders || []) delete secrets[keyFor(p.id)];
  const providers: Provider[] = rows.map(p => {
    const { id, baseUrl, key } = credentials(p, config);
    if (ids.has(id)) throw new ImageError('供应商标识重复');
    ids.add(id);
    if (typeof p.enabled !== 'boolean' || !Array.isArray(p.models) || p.models.length > 200) {
      throw new ImageError('供应商参数无效，每家最多可配置 200 个模型');
    }
    if (p.enabled && !key) throw new ImageError('请先为启用的供应商填写 API Key');
    if (key) secrets[keyFor(id)] = key;
    const seen = new Set<string>();
    const models = p.models.map((m: any) => {
      const id = text(m?.id, 200, '模型 ID');
      if (!modelId.test(id) || seen.has(id) || typeof m.enabled !== 'boolean' || typeof m.edits !== 'boolean') {
        throw new ImageError('请检查模型 ID、重复项和模型开关');
      }
      seen.add(id);
      return { id, name: text(m.name || id, 200, '模型名称'), enabled: m.enabled, edits: m.edits };
    });
    return { id, name: text(p.name, 100, '供应商名称'), baseUrl, enabled: p.enabled, models };
  });
  config.imageProviders = providers;
  config.secrets = secrets;
  writeToolSettings(config);
}

function catalog(config: ImageSettings, admin: boolean) {
  const providers = config.imageProviders || [];
  if (admin) return { providers: providers.map(p => ({ ...p, hasKey: !!config.secrets[keyFor(p.id)] })) };
  return { providers: providers.filter(p => p.enabled && config.secrets[keyFor(p.id)])
    .map(p => ({ id: p.id, name: p.name, enabled: true, models: p.models.filter(m => m.enabled) }))
    .filter(p => p.models.length) };
}

function imageType(data: Buffer) {
  if (data.length >= 24 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && data.toString('ascii', 12, 16) === 'IHDR') return 'image/png';
  if (data.length >= 10 && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data.length >= 20 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 15) === 'WEBPVP8') return 'image/webp';
  return '';
}
function reference(value: unknown) {
  if (typeof value !== 'string' || value.length > 7 * MiB) throw new ImageError('每张参考图不能超过 5 MB');
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-zA-Z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new ImageError('请上传 PNG、JPEG 或 WebP 参考图');
  const data = Buffer.from(match[2], 'base64');
  if (data.length > 5 * MiB || imageType(data) !== match[1]) throw new ImageError('参考图格式不正确或超过 5 MB');
  return new Blob([data], { type: match[1] });
}

async function generationBody(model: string, prompt: string, size: string, n: number, refs: Blob[]) {
  const params = { model, prompt, size, n };
  if (!refs.length) return { type: 'application/json', body: Buffer.from(JSON.stringify(params)) };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, String(v));
  refs.forEach((file, i) => form.append(refs.length === 1 ? 'image' : 'image[]', file, `reference-${i}.${file.type.slice(6)}`));
  const encoded = new Response(form);
  return { type: encoded.headers.get('content-type')!, body: Buffer.from(await encoded.arrayBuffer()) };
}

async function upstream<T>(timeout: number, run: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.timeout(timeout);
  try { return await run(signal); }
  catch (error) {
    if (error instanceof ImageError) throw error;
    if (signal.aborted) throw new ImageError('供应商请求超时，请稍后检查结果', 504);
    throw new ImageError('无法连接供应商或响应格式异常，请检查接口配置', 502);
  }
}

/** Mount after WanChuang's same-site, audit and browser session middleware. */
export function registerWanchuangImages(app: Express, requireAdmin: RequestHandler, send = exchange) {
  const admin = '/api/admin/tools/wanchuang/images';
  const studio = '/api/tools/wanchuang/images';
  const active = new Set<string>();
  const usage = new Map<string, { expires: number; count: number }>();

  app.get(admin, requireAdmin, (_req, res) => {
    try { res.json(catalog(readToolSettings(), true)); } catch (error) { fail(res, error); }
  });
  app.put(admin, requireAdmin, (req, res) => {
    try {
      const config = readToolSettings();
      saveProviders(req.body?.providers, config);
      res.json(catalog(config, true));
    } catch (error) { fail(res, error); }
  });
  app.post(admin + '/models', requireAdmin, async (req, res) => {
    try {
      const { baseUrl, key } = credentials(req.body, readToolSettings());
      if (!key) throw new ImageError('请先填写 API Key');
      const models = await upstream(20_000, async signal => {
        const bytes = await send(new URL(baseUrl + '/models'), { key, signal, maxBytes: 4 * MiB });
        const json = JSON.parse(bytes.toString());
        const rows = json?.data ?? json?.models ?? json;
        if (!Array.isArray(rows)) throw new ImageError('供应商没有返回模型列表', 502);
        const ids = new Set<string>();
        for (const row of rows) {
          const id = typeof row === 'string' ? row : row?.id;
          if (typeof id === 'string' && modelId.test(id) && !id.includes(key)) ids.add(id);
        }
        return [...ids].sort();
      });
      res.json({ models });
    } catch (error) { fail(res, error); }
  });
  app.get(studio, (_req, res) => {
    try { res.json(catalog(readToolSettings(), false)); } catch (error) { fail(res, error); }
  });
  app.post(studio, async (req, res) => {
    try {
      const session = res.locals.wanchuang?.id;
      if (!session) throw new ImageError('请刷新应用后重试', 401);
      const config: ImageSettings = readToolSettings();
      const { providerId, modelId, prompt, ratio, count, references = [] } = req.body || {};
      const provider = config.imageProviders?.find(p => p.id === providerId && p.enabled);
      const model = provider?.models.find(m => m.id === modelId && m.enabled);
      const key = provider && config.secrets[keyFor(provider.id)];
      if (!provider || !model || !key) throw new ImageError('该生图模型未配置或已停用，请刷新后重选');
      const description = text(prompt, 4000, '提示词');
      const size = sizes.get(ratio);
      if (!size || !Number.isInteger(count) || count < 1 || count > 4) throw new ImageError('请选择有效比例和 1–4 张图片');
      if (!Array.isArray(references) || references.length > 4) throw new ImageError('最多使用 4 张参考图');
      if (references.length && !model.edits) throw new ImageError('该模型不支持参考图');
      if (active.has(session) || active.size >= Math.max(1, Math.min(config.concurrency || 2, 3))) {
        throw new ImageError('当前有生图任务运行中，请稍后再试', 429);
      }
      const now = Date.now(), ip = req.ip || req.socket.remoteAddress || 'unknown';
      for (const [address, row] of usage) if (row.expires <= now) usage.delete(address);
      const row = usage.get(ip) || { expires: now + 3_600_000, count: 0 };
      if (row.count + count > 20) throw new ImageError('每个网络地址每小时最多申请 20 张图片，请稍后再试', 429);
      const refs = references.map(reference);
      row.count += count;
      usage.set(ip, row);
      active.add(session);
      try {
        const images = await upstream(180_000, async signal => {
          const url = new URL(provider.baseUrl + (refs.length ? '/images/edits' : '/images/generations'));
          const payload = await generationBody(model.id, description, size, count, refs);
          const bytes = await send(url, { key, signal, maxBytes: 48 * MiB, ...payload });
          const data = JSON.parse(bytes.toString())?.data;
          if (!Array.isArray(data) || !data.length) throw new ImageError('供应商未返回图片，请检查模型和提示词', 502);
          const results: string[] = [];
          let total = 0;
          for (const item of data.slice(0, count)) {
            let buffer: Buffer;
            if (typeof item?.b64_json === 'string') {
              buffer = Buffer.from(item.b64_json.replace(/^data:image\/(?:png|jpeg|webp);base64,/, ''), 'base64');
            } else if (typeof item?.url === 'string' && item.url.length <= 16384) {
              // Results often use a signed CDN URL, never send the API key there.
              buffer = await send(publicUrl(item.url, true), { signal, maxBytes: 16 * MiB });
            } else throw new ImageError('供应商返回的图片格式无效', 502);
            const mime = imageType(buffer);
            total += buffer.length;
            if (!mime || buffer.length > 16 * MiB || total > 32 * MiB) throw new ImageError('生成图片格式不支持或体积过大', 502);
            results.push(`data:${mime};base64,${buffer.toString('base64')}`);
          }
          return results;
        });
        res.json({ images });
      } finally { active.delete(session); }
    } catch (error) { fail(res, error); }
  });
}
