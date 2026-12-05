// Keep the same output tracks while the RTC subscription and microphone come online.
export function recordCall(video: HTMLVideoElement) {
  const mime = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(t => window.MediaRecorder?.isTypeSupported(t));
  if (!mime) throw new Error('此浏览器无法录制通话，请使用 Chrome 或 Edge。');
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 480;
  const paint = canvas.getContext('2d')!;
  let hasPicture = false;
  function draw() {
    paint.fillStyle = '#171717';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    if (video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const w = video.videoWidth * scale, h = video.videoHeight * scale;
      paint.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      hasPicture = true;
    } else {
      paint.fillStyle = '#fff'; paint.textAlign = 'center'; paint.font = '22px sans-serif';
      paint.fillText('正在连接画面…', canvas.width / 2, canvas.height / 2);
    }
  }
  const stream = canvas.captureStream(15);
  const audio = new AudioContext();
  const mix = audio.createMediaStreamDestination();
  const microphoneGain = audio.createGain();
  microphoneGain.gain.value = 2;
  const limiter = audio.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 0;
  limiter.ratio.value = 16;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.12;
  microphoneGain.connect(limiter).connect(mix);
  stream.addTrack(mix.stream.getAudioTracks()[0]);
  const releaseMedia = () => {
    stream.getTracks().forEach(track => track.stop());
    return audio.close().catch(() => {});
  };
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 650000 });
  } catch (error) {
    void releaseMedia();
    throw error;
  }
  const sources = new Map<string, MediaStreamAudioSourceNode>();
  let hasRemote = false;
  let stopped = false;
  let invalid = false;
  let offset = 0;
  let queued = 0;
  let bind!: (url: string) => void;
  const endpoint = new Promise<string>(resolve => { bind = resolve; });
  let uploads = Promise.resolve();
  async function put(url: string, body?: Blob) {
    for (let attempt = 0; ; attempt++) {
      try {
        const headers: Record<string, string> = { 'X-Video-Offset': String(offset) };
        if (body) headers['Content-Type'] = 'application/octet-stream';
        else headers['X-Video-End'] = hasPicture && hasRemote && !invalid ? 'complete' : 'partial';
        const response = await fetch(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error('通话录像上传失败');
        return;
      } catch (error) {
        if (attempt >= 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
      }
    }
  }
  let uploadFailed = false;
  recorder.ondataavailable = ({ data }) => {
    if (!data.size || uploadFailed) return;
    queued += data.size;
    if (queued > 32 * 1024 * 1024) { uploadFailed = true; return; }
    uploads = uploads.then(async () => {
      const url = await endpoint;
      if (!url || uploadFailed) return;
      for (let i = 0; i < data.size; i += 1024 * 1024) {
        const part = data.slice(i, i + 1024 * 1024);
        await put(url, part);
        offset += part.size;
      }
    }).catch(() => { uploadFailed = true; }).finally(() => { queued -= data.size; });
  };
  recorder.onerror = () => { invalid = true; };
  const ended = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
  void audio.resume().catch(() => { invalid = true; });
  try {
    draw();
    recorder.start(2000);
  } catch (error) {
    void releaseMedia();
    throw error;
  }
  const interval = window.setInterval(draw, 1000 / 15);
  return {
    mime: mime.split(';')[0], bind,
    attach(key: string, track?: MediaStreamTrack) {
      if (stopped) return;
      sources.get(key)?.disconnect();
      sources.delete(key);
      if (!track) return;
      const source = audio.createMediaStreamSource(new MediaStream([track]));
      source.connect(key === 'microphone' ? microphoneGain : mix); sources.set(key, source);
      if (key === 'remote') hasRemote = true;
    },
    async stop() {
      stopped = true;
      bind(''); // Only settles an unbound recording (no call was accepted).
      clearInterval(interval);
      if (recorder.state !== 'inactive') recorder.stop();
      await ended;
      await releaseMedia();
      await uploads;
      const url = await endpoint;
      if (url && (!offset || uploadFailed)) throw new Error('录像未完整上传。');
      if (url) await put(url);
    },
  };
}
