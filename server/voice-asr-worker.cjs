// sherpa-onnx official OfflineRecognizer API; kept outside the HTTP event loop.
const { parentPort, workerData } = require('node:worker_threads');
const path = require('node:path');
const sherpa = require('sherpa-onnx-node');
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    senseVoice: { model: path.join(workerData, 'model.int8.onnx'), useInverseTextNormalization: 1 },
    tokens: path.join(workerData, 'tokens.txt'), numThreads: 2, provider: 'cpu', debug: 0,
  },
});
parentPort.postMessage({ ready: true });
parentPort.on('message', ({ id, pcm }) => {
  try {
    const bytes = Buffer.from(pcm);
    const samples = new Float32Array(bytes.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: 16000, samples });
    recognizer.decode(stream);
    const text = recognizer.getResult(stream).text.replace(/<\|[^|]*\|>/g, '').trim();
    parentPort.postMessage({ id, text });
  } catch { parentPort.postMessage({ id, error: '语音模型识别失败。' }); }
});
