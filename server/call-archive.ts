import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { raw, type Express, type RequestHandler } from 'express';

const root = () => path.join(path.dirname(path.resolve(process.env.TOOL_SETTINGS_FILE || '.private/wanchuang-settings.enc')), 'avatar-archives');
const visitorDir = (visitor: string) => path.join(root(), createHash('sha256').update(visitor).digest('hex'));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const mimeTypes = ['video/webm', 'video/mp4'];
const maxBytes = 128 * 1024 * 1024;
type RecordInfo = { id: string; started: number; ended?: number; reason?: string; mime: string; complete?: boolean };
const info = (dir: string): RecordInfo => JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8'));
function writeInfo(dir: string, data: RecordInfo) {
  const file = path.join(dir, 'info.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(data));
  fs.renameSync(file + '.tmp', file);
}
export function clearCallArchives(visitors?: string[]) {
  for (const dir of visitors ? visitors.map(visitorDir) : [root()]) fs.rmSync(dir, { recursive: true, force: true });
}
export function openCallArchive(visitor: string, id: string, mime: string, started: number) {
  if (!visitor || visitor.length > 80 || !uuid.test(id) || !mimeTypes.includes(mime)) throw new Error('无效的录像信息');
  const dir = path.join(visitorDir(visitor), id);
  fs.mkdirSync(dir, { recursive: true });
  writeInfo(dir, { id, started, mime });
  fs.writeFileSync(path.join(dir, 'video'), '');
  return {
    line(role: 'user' | 'assistant', text: string) {
      if (fs.existsSync(dir)) fs.appendFileSync(path.join(dir, 'dialog.jsonl'), JSON.stringify({ at: Date.now(), role, text }) + '\n');
    },
    end(reason: string) {
      if (fs.existsSync(dir)) writeInfo(dir, { ...info(dir), ended: Date.now(), reason });
    },
  };
}

export function registerArchiveRoutes(app: Express, admin: RequestHandler, origin: RequestHandler) {
  const base = '/api/admin/analytics/visitors/:visitor/calls';
  app.get(base, admin, (req, res) => {
    const dir = visitorDir(String(req.params.visitor));
    const records = fs.existsSync(dir) ? fs.readdirSync(dir).filter(id => uuid.test(id)).map(id => {
      const folder = path.join(dir, id);
      const log = path.join(folder, 'dialog.jsonl');
      return { ...info(folder), bytes: fs.statSync(path.join(folder, 'video')).size,
        lines: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] };
    }) : [];
    res.set('Cache-Control', 'private, no-store').json(records.sort((a,b) => b.started - a.started));
  });
  const route = base + '/:id/video';
  const locate: RequestHandler = (req, res, next) => {
    const id = String(req.params.id);
    if (!uuid.test(id)) return res.sendStatus(404);
    const dir = path.join(visitorDir(String(req.params.visitor)), id);
    if (!fs.existsSync(path.join(dir, 'info.json'))) return res.sendStatus(404);
    res.locals.dir = dir;
    next();
  };
  app.get(route, admin, locate, (_req, res) => {
    const dir = res.locals.dir;
    res.set({ 'Content-Type': info(dir).mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    res.sendFile(path.join(dir, 'video'), { dotfiles: 'allow', cacheControl: false });
  });
  app.put(route, origin, admin, locate, raw({ type: 'application/octet-stream', limit: '2mb' }), (req, res) => {
    const dir = res.locals.dir;
    const meta = info(dir);
    if (Date.now() - (meta.ended || meta.started) > 30 * 60_000) return res.sendStatus(410);
    const file = path.join(dir, 'video');
    const size = fs.statSync(file).size;
    const offset = Number(req.get('X-Video-Offset'));
    if (!Number.isSafeInteger(offset) || offset < 0) return res.sendStatus(400);
    if (req.get('X-Video-End')) {
      if (size !== offset || !size) return res.sendStatus(409);
      writeInfo(dir, { ...meta, complete: req.get('X-Video-End') === 'complete' });
    } else {
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.sendStatus(400);
      if (offset + req.body.length > maxBytes) return res.sendStatus(413);
      if (offset === size && meta.complete === undefined) fs.appendFileSync(file, req.body);
      else if (offset + req.body.length > size) return res.sendStatus(409);
    }
    res.sendStatus(204);
  });
}
