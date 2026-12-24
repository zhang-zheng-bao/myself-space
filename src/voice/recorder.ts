import { MIC_CAPTURE_WORKLET_SOURCE } from './mic-capture';
import { createSpeechDetector } from './speech-detector';
import { takeStreamBatch } from './stream-batch';

export async function captureVoice(stream: MediaStream, gain: number, signal: AbortSignal,
  callbacks: { utteranceTimeoutMs?: number; stream?(pcm: ArrayBuffer, signal: AbortSignal): Promise<void>; fatal?(text: string): void; level(rms: number): void; status(text: string): void; utterance(pcm: ArrayBuffer, signal: AbortSignal): Promise<void>; error(text: string): void }) {
  const context = new AudioContext();
  const url = URL.createObjectURL(new Blob([MIC_CAPTURE_WORKLET_SOURCE], { type: 'text/javascript' }));
  let node: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  const volume = context.createGain(); volume.gain.value = gain / 100;
  let stopped = false, paused = false, running = false;
  let generation = new AbortController();
  let queue: ArrayBuffer[] = [];
  const drain = async () => {
    if (running) return;
    running = true;
    try {
      while (queue.length && !stopped) {
        const pcm = callbacks.stream ? takeStreamBatch(queue) : queue.shift()!;
        const current = generation;
        try { await (callbacks.stream || callbacks.utterance)(pcm, AbortSignal.any([signal, current.signal, AbortSignal.timeout(callbacks.stream ? 5000 : callbacks.utteranceTimeoutMs ?? 30_000)])); }
        catch (error) { if (!stopped && !current.signal.aborted) (callbacks.stream ? callbacks.fatal : callbacks.error)?.(error instanceof Error ? error.message : '语音上传失败。'); }
      }
    } finally { running = false; }
  };
  let segments: Awaited<ReturnType<typeof createSpeechDetector>> | undefined;
  let batch: Int16Array[] = [];
  let lastFrame = Date.now();
  let watchdog: number | undefined;
  const emit = (pcm: ArrayBuffer) => {
    if (callbacks.stream && queue.length >= 10) { callbacks.fatal?.('实时音频上传积压，请重新接通。'); return; }
    if (!callbacks.stream && queue.length >= 3) { callbacks.error('语音处理跟不上，请稍等再说；本句未发送。'); return; }
    queue.push(pcm); void drain();
  };
  const dispose = () => {
    if (stopped) return;
    stopped = true; window.clearInterval(watchdog); generation.abort(); queue = []; segments?.dispose();
    node?.disconnect(); source?.disconnect(); volume.disconnect();
    stream.getTracks().forEach(track => track.stop());
    void context.close().catch(() => {});
    signal.removeEventListener('abort', dispose);
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    signal.throwIfAborted();
    if (!callbacks.stream) {
      callbacks.status('正在加载人声检测…');
      segments = await createSpeechDetector(emit, () => callbacks.status('正在收音…停顿后自动识别，也可以点击发送当前语音'), callbacks.error);
      if (signal.aborted) { segments.dispose(); signal.throwIfAborted(); }
    }
    await context.audioWorklet.addModule(url); await context.resume(); signal.throwIfAborted();
    node = new AudioWorkletNode(context, 'mic-capture', { numberOfInputs: 1, numberOfOutputs: 0, processorOptions: { chunkMs: callbacks.stream ? 40 : 32 } });
    source = context.createMediaStreamSource(stream); source.connect(volume).connect(node);
    node.port.onmessage = event => {
      if ((paused && !callbacks.stream) || stopped || !(event.data instanceof ArrayBuffer)) return;
      const frame = new Int16Array(event.data);
      callbacks.level(Math.sqrt(frame.reduce((sum, n) => sum + (n / 32768) ** 2, 0) / frame.length));
      lastFrame = Date.now();
      if (callbacks.stream) {
        if (paused) frame.fill(0);
        batch.push(frame);
        if (batch.length === 6) {
          const chunk = new Int16Array(frame.length * batch.length);
          batch.forEach((part, index) => chunk.set(part, index * frame.length));
          batch = [];
          emit(chunk.buffer);
        }
      } else segments.push(frame);
    };
    if (callbacks.stream) {
      lastFrame = Date.now();
      watchdog = window.setInterval(() => {
        if (context.state !== 'running') void context.resume().catch(() => {});
        if (!paused && Date.now() - lastFrame > 8000) callbacks.fatal?.('麦克风已停止提供音频，请重新接通。');
      }, 1500);
    }
    node.onprocessorerror = () => callbacks.error('麦克风采集处理器出错，请挂断重连。');
    for (const track of stream.getAudioTracks()) track.onended = () => { if (!stopped) callbacks.error('麦克风已断开，请挂断后重新选择设备。'); };
    callbacks.status('可以说话了，停顿后自动识别');
    return {
      dispose,
      flush: () => { if (!paused) segments?.flush(); },
      gain: (value: number) => { volume.gain.value = value / 100; },
      mute: (value: boolean) => {
        paused = value;
        lastFrame = Date.now();
        if (callbacks.stream) { batch = []; }
        else { queue = []; segments.reset(); generation.abort(); generation = new AbortController(); }
        // Stop capture while muted; also cancel any in-flight utterance.
        stream.getAudioTracks().forEach(track => { track.enabled = !value; });
        if (!callbacks.stream) node!.port.postMessage({ kind: 'enable', value: !value });
      },
    };
  } catch (error) { dispose(); throw error; }
  finally { URL.revokeObjectURL(url); }
}
