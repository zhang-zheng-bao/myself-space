import { mkdir, copyFile } from 'node:fs/promises';
const target = new URL('../public/voice-vad/0.0.31-1.31.1/', import.meta.url);
await mkdir(target, { recursive: true });
for (const name of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  await copyFile(new URL('../node_modules/onnxruntime-web/dist/' + name, import.meta.url), new URL(name, target));
}
await copyFile(new URL('../node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx', import.meta.url), new URL('silero_vad_v5.onnx', target));
