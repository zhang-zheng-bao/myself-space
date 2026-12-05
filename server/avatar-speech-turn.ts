const TURN_SILENCE_MS = 2000;

// The audio clock is milliseconds of 16 kHz mono PCM since the call started.
export class AvatarSpeechTurn {
  private fragments = new Map<number, string>();
  private committed = new Set<number>();
  private partials = new Map<number, number>();
  private lastVoiceMs = 0;
  private lastChangeMs = 0;

  revision = 0;

  observeVoice(endMs: number) {
    if (endMs > this.lastVoiceMs) { this.lastVoiceMs = endMs; this.revision++; }
  }

  partial(id: number, now: number) {
    if (!this.committed.has(id)) { this.partials.set(id, now); this.revision++; }
  }

  discardPartial(id: number) {
    return this.partials.delete(id);
  }

  final(id: number, text: string, now: number) {
    this.partials.delete(id);
    if (this.committed.has(id) || this.fragments.get(id) === text) return;
    this.revision++;
    this.fragments.set(id, text);
    this.lastChangeMs = now;
  }

  timing(forwardedMs: number, now: number) {
    return { silenceMs: forwardedMs - this.lastVoiceMs, sinceFinalMs: now - this.lastChangeMs };
  }

  ready(forwardedMs: number, now: number, silenceMs: number, settleMs: number) {
    if (!this.fragments.size || forwardedMs - this.lastVoiceMs < silenceMs || now - this.lastChangeMs < settleMs) return false;
    // An abandoned hypothesis must not block the rest of the call indefinitely.
    for (const updated of this.partials.values()) if (now - updated < 2500) return false;
    return true;
  }

  take(forwardedMs: number, now: number, silenceMs = TURN_SILENCE_MS, settleMs = 350) {
    if (!this.ready(forwardedMs, now, silenceMs, settleMs)) return;
    let text = '';
    for (const [id, part] of [...this.fragments].sort(([a], [b]) => a - b)) {
      if (/[a-z0-9]$/i.test(text) && /^[a-z0-9]/i.test(part)) text += ' ';
      text += part;
      this.committed.add(id);
    }
    this.revision++;
    this.fragments.clear();
    this.partials.clear();
    return text;
  }
}
