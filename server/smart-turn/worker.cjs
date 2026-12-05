// Pipecat smart-turn v3.2 CPU, distributed with pipecat-ai 1.18.0 (see LICENSE).
// Whisper input: last 8s of mono s16le at 16 kHz, left padded, standardized,
// centered 400-sample periodic Hann windows and 80 Slaney-normalized mel bands.
const { parentPort } = require('node:worker_threads');
const { join } = require('node:path');
const ort = require('onnxruntime-web/wasm');
ort.env.wasm.numThreads = 1;

const frameSize = 400, bins = 201, frames = 800, bands = 80;
const hann = Float64Array.from({ length: frameSize }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / frameSize));
const cos = new Float64Array(bins * frameSize), sin = new Float64Array(cos.length);
for (let k = 0; k < bins; k++) for (let i = 0; i < frameSize; i++) {
  const angle = 2 * Math.PI * k * i / frameSize;
  cos[k * frameSize + i] = Math.cos(angle);
  sin[k * frameSize + i] = Math.sin(angle);
}
const upperMel = 15 + 27 * Math.log(8) / Math.log(6.4);
const edges = Array.from({ length: bands + 2 }, (_, i) => {
  const mel = i * upperMel / (bands + 1);
  return mel < 15 ? mel * 200 / 3 : 1000 * 6.4 ** ((mel - 15) / 27);
});
const filters = Array.from({ length: bands }, (_, b) => {
  const [left, center, right] = edges.slice(b, b + 3);
  const weights = [];
  for (let k = 1; k < bins; k++) {
    const hz = k * 40;
    const w = Math.min((hz - left) / (center - left), (right - hz) / (right - center));
    if (w > 0) weights.push([k, 2 * w / (right - left)]);
  }
  return weights;
});

function features(pcm) {
  const x = new Float32Array(128000);
  const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const n = Math.min(x.length, buf.length >> 1);
  let sum = 0, squares = 0;
  for (let i = 0; i < n; i++) {
    const value = buf.readInt16LE(buf.length - 2 * (n - i)) / 32768;
    x[x.length - n + i] = value;
    sum += value;
    squares += value * value;
  }
  const mean = sum / x.length, scale = Math.sqrt(squares / x.length - mean * mean + 1e-7);
  const output = new Float32Array(bands * frames);
  const window = new Float64Array(frameSize), power = new Float64Array(bins);
  let peak = -10;
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < frameSize; i++) {
      let j = Math.abs(t * 160 + i - 200);
      if (j >= x.length) j = 2 * x.length - 2 - j;
      window[i] = (x[j] - mean) / scale * hann[i];
    }
    for (let k = 1; k < bins; k++) {
      let re = 0, im = 0;
      const base = k * frameSize;
      for (let i = 0; i < frameSize; i++) {
        re += window[i] * cos[base + i];
        im += window[i] * sin[base + i];
      }
      power[k] = re * re + im * im;
    }
    for (let b = 0; b < bands; b++) {
      let energy = 0;
      for (const [k, weight] of filters[b]) energy += weight * power[k];
      const value = Math.log10(Math.max(1e-10, energy));
      output[b * frames + t] = value;
      peak = Math.max(peak, value);
    }
  }
  return output.map(value => (Math.max(value, peak - 8) + 4) / 4);
}

const fs = require('node:fs');
const model = fs.readFileSync(join(__dirname, 'smart-turn-v3.2-cpu.onnx'));
ort.InferenceSession.create(model, { executionProviders: ['wasm'] }).then(session => {
  parentPort.on('message', async pcm => {
    try {
      const input = new ort.Tensor('float32', features(pcm), [1, bands, frames]);
      const result = await session.run({ input_features: input });
      parentPort.postMessage({ probability: result[session.outputNames[0]].data[0] });
    } catch (error) { parentPort.postMessage({ error: error.message }); }
  });
}).catch(error => { throw error; });
