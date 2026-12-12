let audio: AudioContext | undefined;
let dialingTone: Promise<AudioBuffer> | undefined;

// Unlock playback during the click, before the asynchronous availability check.
export function enableCallSounds() {
  try {
    audio ??= new AudioContext();
    if (audio.state !== 'running') void audio.resume().catch(() => {});
  } catch { /* A call can still proceed without local sounds. */ }
}

function playNotes(notes: readonly number[], spacing: number, duration: number) {
  if (!audio || audio.state !== 'running') return () => {};
  const context = audio;
  const nodes = notes.map((frequency, index) => {
    const start = context.currentTime + index * spacing;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.055, start + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(start);
    oscillator.stop(start + duration);
    return oscillator;
  });
  return () => nodes.forEach(node => node.stop());
}

export function ringWhileWaiting() {
  const context = audio;
  if (!context) return () => {};
  let cancelled = false;
  let stop: () => void = () => {};
  // Tencent TUICallKit, Flutter/assets/audios (public/licenses/TUICallKit.txt).
  dialingTone ??= fetch('/desk/phone_dialing.mp3')
    .then(response => {
      if (!response.ok) throw new Error('Dial tone unavailable');
      return response.arrayBuffer();
    })
    .then(bytes => context.decodeAudioData(bytes));
  void dialingTone.then(buffer => {
    if (cancelled) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const volume = context.createGain();
    volume.gain.value = 0.42;
    source.connect(volume).connect(context.destination);
    source.start();
    stop = () => { source.stop(); source.disconnect(); volume.disconnect(); };
  }).catch(() => {
    dialingTone = undefined;
    if (cancelled) return;
    const ring = () => playNotes([440, 554], 0.21, 0.32);
    let endNotes = ring();
    const timer = window.setInterval(() => { endNotes = ring(); }, 2400);
    stop = () => { window.clearInterval(timer); endNotes(); };
  });
  return () => { if (!cancelled) { cancelled = true; stop(); } };
}

export function playCallEnded() {
  playNotes([494, 370], 0.12, 0.18);
}
