import { mkdir, access, readFile, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join, dirname, delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';

const name = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';
const root = resolve('.private/voice-model');
const target = process.env.VOICE_MODEL_DIR || join(root, name);
try { await access(join(target, 'model.int8.onnx')); await access(join(target, 'tokens.txt')); }
catch {
  await mkdir(root, { recursive: true });
  const archive = process.env.VOICE_MODEL_ARCHIVE || join(root, 'model.tar.bz2');
  if (!process.env.VOICE_MODEL_ARCHIVE) {
    const { Readable } = await import('node:stream');
    const { pipeline } = await import('node:stream/promises');
    const { createWriteStream } = await import('node:fs');
    const response = await fetch(`https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${name}.tar.bz2`, { signal: AbortSignal.timeout(600000) });
    if (!response.ok) throw Error(`Model download failed: ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));
  }
  const hash = createHash('sha256').update(await readFile(archive)).digest('hex');
  if (hash !== '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e') throw Error('Model archive checksum mismatch');
  const staging = join(root, 'install-staging');
  await mkdir(staging, { recursive: true });
  const env = { ...process.env };
  if (process.platform === 'win32') env.PATH = `${process.env.ProgramFiles || 'C:/Program Files'}/Git/usr/bin${delimiter}${process.env.PATH || ''}`;
  execFileSync('tar', ['-xf', archive, '-C', staging], { stdio: 'inherit', env });
  await mkdir(dirname(target), { recursive: true });
  await rename(join(staging, name), target);
  await rm(staging, { recursive: true, force: true });
}
await new Promise((accept, reject) => {
  const worker = new Worker(resolve('server/voice-asr-worker.cjs'), { workerData: target });
  const timer = setTimeout(() => { void worker.terminate(); reject(Error('Model load timeout')); }, 30000);
  worker.once('error', error => { clearTimeout(timer); reject(error); });
  worker.once('message', message => { clearTimeout(timer); void worker.terminate(); message.ready ? accept() : reject(Error('Model unavailable')); });
});
console.log('SenseVoice CPU model verified.');
