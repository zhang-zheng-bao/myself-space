import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';

export class VoiceAsr {
  private worker?: Worker;
  private loading?: Promise<void>;
  private pending?: { id: number; resolve(text: string): void; reject(error: Error): void };
  private sequence = 0;
  async ready() {
    if (!this.loading) this.loading = new Promise<void>((accept, reject) => {
      const worker = new Worker(resolve('server/voice-asr-worker.cjs'), {
        workerData: process.env.VOICE_MODEL_DIR || resolve('.private/voice-model/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'),
      });
      this.worker = worker;
      const timer = setTimeout(() => { fail(); void worker.terminate(); }, 30_000);
      const fail = () => {
        clearTimeout(timer);
        if (this.worker !== worker) return;
        this.worker = undefined; this.loading = undefined;
        const error = new Error('开源语音模型未就绪，请检查服务端模型安装。');
        reject(error); this.pending?.reject(error); this.pending = undefined;
      };
      worker.on('error', fail);
      worker.on('exit', fail);
      worker.on('message', message => {
        if (this.worker !== worker) return;
        if (message.ready) { clearTimeout(timer); worker.unref(); accept(); return; }
        if (this.pending?.id !== message.id) return;
        const pending = this.pending; this.pending = undefined; worker.unref();
        if (message.error) pending.reject(new Error(message.error)); else pending.resolve(message.text);
      });
    });
    try { await this.loading; }
    catch (error) { this.loading = undefined; throw error; }
  }
  async transcribe(pcm: Buffer, signal: AbortSignal) {
    await this.ready(); signal.throwIfAborted();
    if (this.pending) throw new Error('识别服务忙，请稍后再说。');
    const worker = this.worker!;
    return new Promise<string>((resolve, reject) => {
      const id = ++this.sequence;
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
      const cancel = () => {
        cleanup(); this.pending = undefined; this.loading = undefined; this.worker = undefined;
        void worker.terminate(); reject(new Error('本次语音识别已取消。'));
      };
      const timer = setTimeout(cancel, 20_000);
      signal.addEventListener('abort', cancel, { once: true });
      this.pending = { id, resolve: text => { cleanup(); resolve(text); }, reject: error => { cleanup(); reject(error); } };
      try { worker.ref(); worker.postMessage({ id, pcm }); }
      catch { cancel(); }
    });
  }
}
export const voiceAsr = new VoiceAsr();
