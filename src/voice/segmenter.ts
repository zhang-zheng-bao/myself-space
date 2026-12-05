// Continuous adaptation of beiyege-01/dsh-voice-ai-girlfriend MicRecorder.
// 16 kHz PCM16, 40 ms frames; 400 ms bounded pre-roll, 1.2 s endpoint silence.
export class Segmenter {
  private frames: Int16Array[] = [];
  private voiced = 0;
  private quiet = 0;
  constructor(private emit: (pcm: ArrayBuffer) => void, private started: () => void = () => {}) {}
  reset() { this.frames = []; this.voiced = 0; this.quiet = 0; }
  get bufferedFrames() { return this.frames.length; }
  push(frame: Int16Array) {
    const rms = Math.sqrt(frame.reduce((sum, n) => sum + (n / 32768) ** 2, 0) / frame.length);
    const voice = rms >= 0.01;
    this.frames.push(frame);
    if (voice) { if (!this.voiced) this.started(); this.voiced++; this.quiet = 0; }
    else this.quiet++;
    if (!this.voiced) { if (this.frames.length > 10) this.frames.shift(); return rms; }
    if (this.quiet >= 30 || this.frames.length >= 750) this.flush();
    return rms;
  }
  flush() {
    if (this.voiced >= 3) {
      const output = new Int16Array(this.frames.reduce((n, frame) => n + frame.length, 0));
      let offset = 0;
      for (const frame of this.frames) { output.set(frame, offset); offset += frame.length; }
      this.reset(); this.emit(output.buffer);
    } else this.reset();
  }
}
