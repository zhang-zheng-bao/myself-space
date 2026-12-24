import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import { AvatarSpeechTurn } from './avatar-speech-turn';

// Forwarded PCM and ASR timestamps share a clock. Retain only the latest 8 seconds.
export class SmartTurnEndpoint {
  private frames: Buffer[] = [];
  private size = 0;
  private forwardedMs = 0;
  private worker?: Worker;
  private failed = false;
  private closed = false;
  private pending?: { revision: number; started: number };
  private checked = -1;
  private timeout?: NodeJS.Timeout;
  constructor(private turn: AvatarSpeechTurn, private send: (text: string) => void,
    private log: (fields: Record<string, unknown>) => void) {}

  progress(bytes: number, frame?: Buffer) {
    this.forwardedMs = bytes / 32;
    if (this.closed) return;
    if (frame && !this.failed) {
      this.frames.push(Buffer.from(frame));
      this.size += frame.length;
      while (this.size > 256000 && this.frames.length > 1) this.size -= this.frames.shift()!.length;
      if (!this.worker) {
        try {
          this.worker = new Worker(resolve('server/smart-turn/worker.cjs'));
          this.worker.on('message', result => this.decide(result));
          this.worker.on('error', error => this.fail(error.message));
          this.worker.on('exit', () => { if (!this.closed && !this.failed) this.fail('worker exited'); });
        } catch (error) { this.fail(String(error)); }
      }
    }
    this.evaluate();
  }

  evaluate() {
    if (this.closed) return;
    const now = Date.now();
    if (this.failed || !this.worker) { this.commit(2000, 350, 'fallback'); return; }
    if (!this.turn.ready(this.forwardedMs, now, 160, 0)) return;
    if (this.checked === this.turn.revision) { this.commit(3500, 0, 'incomplete_timeout'); return; }
    if (this.pending) return;
    this.pending = { revision: this.turn.revision, started: now };
    this.log({ phase: 'inference_start', ...this.turn.timing(this.forwardedMs, now) });
    this.worker.postMessage(Buffer.concat(this.frames, this.size));
    this.timeout = setTimeout(() => this.fail('inference timeout'), 4000);
  }

  private decide(result: { probability?: number; error?: string }) {
    if (this.closed || this.failed || !this.pending) return;
    clearTimeout(this.timeout);
    const { revision, started } = this.pending;
    this.pending = undefined;
    if (!Number.isFinite(result.probability)) { this.fail(result.error || 'invalid prediction'); return; }
    if (revision !== this.turn.revision) {
      this.log({ phase: 'inference_superseded', inferenceMs: Date.now() - started });
      this.evaluate();
      return;
    }
    this.checked = revision;
    this.log({ probability: result.probability, inferenceMs: Date.now() - started });
    if (result.probability! > 0.5) this.commit(160, 0, 'complete');
    else this.evaluate();
  }

  private commit(silenceMs: number, settleMs: number, reason: string) {
    const text = this.turn.take(this.forwardedMs, Date.now(), silenceMs, settleMs);
    if (text) {
      this.log({ reason, ...this.turn.timing(this.forwardedMs, Date.now()) });
      this.frames = [];
      this.size = 0;
      this.send(text);
    }
  }
  private fail(error: string) {
    if (this.closed || this.failed) return;
    this.failed = true;
    this.log({ error });
    clearTimeout(this.timeout);
    void this.worker?.terminate();
    this.frames = []; this.size = 0;
    this.evaluate();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timeout);
    void this.worker?.terminate();
    this.frames = []; this.size = 0;
  }
}
