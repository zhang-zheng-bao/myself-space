import { MIC_CAPTURE_WORKLET_SOURCE } from './mic-capture';
import { createSpeechDetector } from './speech-detector';

export async function captureVoice(stream: MediaStream, gain: number, signal: AbortSignal,
  callbacks: { level(rms: number): void; status(text: string): void; utterance(pcm: ArrayBuffer, signal: AbortSignal): Promise<void>; error(text: string): void }) {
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
        const pcm = queue.shift()!;
        const current = generation;
        try { await callbacks.utterance(pcm, AbortSignal.any([signal, current.signal, AbortSignal.timeout(30_000)])); }
        catch (error) { if (!stopped && !current.signal.aborted) callbacks.error(error instanceof Error ? error.message : '语音上传失败。'); }
      }
    } finally { running = false; }
  };
  let segments: Awaited<ReturnType<typeof createSpeechDetector>> | undefined;
  const emit = (pcm: ArrayBuffer) => {
    if (queue.length >= 3) { callbacks.error('语音处理跟不上，请稍等再说；本句未发送。'); return; }
    queue.push(pcm); void drain();
  };
  const dispose = () => {
    if (stopped) return;
    stopped = true; generation.abort(); queue = []; segments?.dispose();
    node?.disconnect(); source?.disconnect(); volume.disconnect();
    stream.getTracks().forEach(track => track.stop());
    void context.close().catch(() => {});
    signal.removeEventListener('abort', dispose);
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    signal.throwIfAborted();
    callbacks.status('正在加载人声检测…');
    segments = await createSpeechDetector(emit, () => callbacks.status('正在收音…停顿后自动识别，也可以点击发送当前语音'), callbacks.error);
    if (signal.aborted) { segments.dispose(); signal.throwIfAborted(); }
    await context.audioWorklet.addModule(url); await context.resume(); signal.throwIfAborted();
    node = new AudioWorkletNode(context, 'mic-capture', { numberOfInputs: 1, numberOfOutputs: 0, processorOptions: { chunkMs: 32 } });
    source = context.createMediaStreamSource(stream); source.connect(volume).connect(node);
    node.port.onmessage = event => {
      if (paused || stopped || !(event.data instanceof ArrayBuffer)) return;
      const frame = new Int16Array(event.data);
      callbacks.level(Math.sqrt(frame.reduce((sum, n) => sum + (n / 32768) ** 2, 0) / frame.length));
      segments.push(frame);
    };
    node.onprocessorerror = () => callbacks.error('麦克风采集处理器出错，请挂断重连。');
    for (const track of stream.getAudioTracks()) track.onended = () => { if (!stopped) callbacks.error('麦克风已断开，请挂断后重新选择设备。'); };
    callbacks.status('可以说话了，停顿后自动识别');
    return {
      dispose,
      flush: () => { if (!paused) segments.flush(); },
      gain: (value: number) => { volume.gain.value = value / 100; },
      mute: (value: boolean) => {
        paused = value; queue = []; segments.reset(); generation.abort(); generation = new AbortController();
        // Stop capture while muted; also cancel any in-flight utterance.
        stream.getAudioTracks().forEach(track => { track.enabled = !value; });
        node!.port.postMessage({ kind: 'enable', value: !value });
      },
    };
  } catch (error) { dispose(); throw error; }
  finally { URL.revokeObjectURL(url); }
}
