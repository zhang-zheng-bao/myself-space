// Browser regression: actual Chinese speech over continuous non-speech noise.
// Run after setup:voice and prepare-voice-vad, with: node scripts/check-voice-endpoint.mjs
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

fs.mkdirSync('tmp', { recursive: true });
const wav = fs.readFileSync('.private/voice-model/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/test_wavs/zh.wav');
let pcm;
for (let p = 12; p < wav.length;) {
  const n = wav.readUInt32LE(p + 4);
  if (wav.toString('ascii', p, p + 4) === 'data') { pcm = wav.subarray(p + 8, p + 8 + n); break; }
  p += 8 + n + n % 2;
}
assert(pcm);
const cycleMs = pcm.length / 32 + 2400;
const data = Buffer.concat(Array.from({ length: 5 }, () => Buffer.concat([pcm, Buffer.alloc(76800)])));
let seed = 42;
for (let i = 0; i < data.length / 2; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const noise = 650 * Math.sin(i * 2 * Math.PI * 120 / 16000) + (seed / 4294967296 - 0.5) * 400;
  data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data.readInt16LE(i * 2) + noise))), i * 2);
}
const header = Buffer.alloc(44);
header.write('RIFF'); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
const fixture = path.resolve('tmp/voice-noisy-five.wav');
fs.writeFileSync(fixture, Buffer.concat([header, data]));
const bundle = await build({ stdin: { contents: `
import {captureVoice} from './src/voice/recorder';
import {createSpeechDetector} from './src/voice/speech-detector';
window.createSpeechDetector=createSpeechDetector;
window.results=[];window.errors=[];
window.start=async()=>{
  const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
  window.capture=await captureVoice(stream,100,new AbortController().signal,{
    level:()=>{},status:()=>{},error:e=>window.errors.push(e),
    utterance:async pcm=>window.results.push({at:performance.now()-window.ready,audioMs:pcm.byteLength/32})
  });window.ready=performance.now();
};`, resolveDir: process.cwd() }, bundle: true, format: 'esm', write: false });
const server = http.createServer((req, res) => {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else if (req.url.startsWith('/voice-vad/')) {
    const file = path.resolve('public', '.' + req.url);
    if (!file.startsWith(path.resolve('public/voice-vad') + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', file.endsWith('.mjs') ? 'text/javascript' : 'application/wasm');
    fs.createReadStream(file).pipe(res);
  } else res.end('<button onclick="start()">Start</button><script type="module" src="/app.js"></script>');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ executablePath: process.env.VOICE_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + fixture] });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.getByRole('button').click();
  await page.waitForFunction(() => window.ready, {}, { timeout: 60000 });
  await page.waitForFunction(() => window.results.length >= 5 || window.errors.length, {}, { timeout: 60000 });
  const result = await page.evaluate(() => ({ results: window.results, errors: window.errors }));
  assert.deepEqual(result.errors, []);
  assert.equal(result.results.length, 5);
  result.results.forEach((r, i) => {
    assert(r.audioMs < cycleMs, 'Background noise must not hold a sentence until the 30-second cap');
    assert(r.at < (i + 1) * cycleMs + 500, 'Each sentence must upload before the next sentence starts');
  });
  console.log(JSON.stringify({ cycleMs, ...result }));
  await page.evaluate(() => window.capture.mute(true));
  await page.waitForTimeout(cycleMs + 1000);
  assert.equal(await page.evaluate(() => window.results.length), 5, 'Muted speech must not submit');
  await page.evaluate(() => window.capture.mute(false));
  await page.waitForFunction(() => window.results.length > 5, {}, { timeout: cycleMs * 2 });
  await page.evaluate(() => window.capture.dispose());
  const count = await page.evaluate(() => window.results.length);
  await page.waitForTimeout(2000);
  assert.equal(await page.evaluate(() => window.results.length), count, 'Disposed capture must not submit');
  const manual = await page.evaluate(async samples => {
    const output = [], errors = [];
    const detector = await window.createSpeechDetector(p => output.push(p.byteLength / 32), () => {}, e => errors.push(e));
    // End in the middle of actual speech, then flush without waiting for silence.
    for (let i = 16000; i + 512 < 48000; i += 512) await detector.push(Int16Array.from(samples.slice(i, i + 512)));
    await detector.flush();
    const flushed = output.length;
    for (let i = 16000; i + 512 < 48000; i += 512) await detector.push(Int16Array.from(samples.slice(i, i + 512)));
    detector.reset(); await detector.flush();
    const afterReset = output.length;
    await detector.dispose();
    return { flushed, afterReset, errors };
  }, Array.from(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2)));
  assert.equal(manual.flushed, 1, 'Manual send must submit active speech');
  assert.equal(manual.afterReset, 1, 'Reset must discard pending speech');
  assert.deepEqual(manual.errors, []);
  console.log('PASS: five noisy sentences, mute, resume and dispose');
} finally { await browser.close(); server.closeAllConnections(); server.close(); }
