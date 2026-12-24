import * as ort from 'onnxruntime-web/wasm';
import { Silero } from '@ricky0123/vad-web/dist/models/silero';
import { FrameProcessor, type FrameProcessorEvent } from '@ricky0123/vad-web/dist/frame-processor';
import { Message } from '@ricky0123/vad-web/dist/messages';

export async function createSpeechDetector(emit: (pcm: ArrayBuffer) => void, started: () => void, error: (text: string) => void) {
  const base = new URL('/voice-vad/0.0.31-1.31.1/', location.href).href;
  ort.env.wasm.wasmPaths = base;
  ort.env.wasm.numThreads = 1;
  const model = await Silero.new(ort, async () => {
    const response = await fetch(base + 'silero_vad_v5.onnx', { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error('人声检测模型加载失败，请重新连接。');
    return response.arrayBuffer();
  });
  const processor = new FrameProcessor(model.process, model.reset_state, {
    positiveSpeechThreshold: 0.3, negativeSpeechThreshold: 0.25,
    redemptionMs: 800, preSpeechPadMs: 320, minSpeechMs: 160,
    submitUserSpeechOnPause: false,
  }, 32);
  processor.resume();
  let epoch = 0, pending = 0, closed = false;
  let tail = Promise.resolve();
  const handle = (event: FrameProcessorEvent) => {
    if (event.msg === Message.SpeechRealStart) started();
    if (event.msg === Message.SpeechEnd) {
      const pcm = Int16Array.from(event.audio, n => Math.round(Math.max(-1, Math.min(1, n)) * 32767));
      emit(pcm.buffer);
    }
  };
  const schedule = (operation: (onEvent: (event: FrameProcessorEvent) => void) => void | Promise<void>) => {
    const current = epoch;
    pending++;
    tail = tail.then(async () => {
      if (closed || current !== epoch) return;
      await operation(event => { if (!closed && current === epoch) handle(event); });
    }).catch(() => {
      if (!closed && current === epoch) {
        epoch++; processor.reset();
        error('人声检测失败，请挂断重连。');
      }
    }).finally(() => { pending--; });
    return tail;
  };
  const reset = () => { epoch++; tail = tail.then(() => processor.reset()); };
  return {
    push(frame: Int16Array) {
      if (closed) return;
      if (pending >= 64) { reset(); error('设备人声检测处理过慢，请关闭其他占用较高的应用。'); return; }
      const audio = Float32Array.from(frame, n => n / 32768);
      return schedule(async onEvent => {
        await processor.process(audio, onEvent);
        if (processor.audioBuffer.length >= 937) processor.endSegment(onEvent);
      });
    },
    flush: () => schedule(onEvent => { processor.endSegment(onEvent); }),
    reset,
    dispose: () => { closed = true; epoch++; return tail.then(() => model.release()); },
  };
}

