const TURN_SILENCE_MS = 2200;

// The audio clock is milliseconds of 16 kHz mono PCM since the call started.
export class AvatarSpeechTurn {
  private fragments = new Map<number, string>();
  private committed = new Set<number>();
  private partials = new Map<number, number>();
  private lastVoiceMs = 0;
  private lastChangeMs = 0;

  observeVoice(endMs: number) {
    this.lastVoiceMs = Math.max(this.lastVoiceMs, endMs);
  }

  partial(id: number, now: number) {
    if (!this.committed.has(id)) this.partials.set(id, now);
  }

  final(id: number, text: string, now: number) {
    this.partials.delete(id);
    if (this.committed.has(id) || this.fragments.get(id) === text) return;
    this.fragments.set(id, text);
    this.lastChangeMs = now;
  }

  take(forwardedMs: number, now: number) {
    if (!this.fragments.size || forwardedMs - this.lastVoiceMs < TURN_SILENCE_MS || now - this.lastChangeMs < 350) return;
    // An abandoned hypothesis must not block the rest of the call indefinitely.
    for (const updated of this.partials.values()) if (now - updated < 2500) return;
    let text = '';
    for (const [id, part] of [...this.fragments].sort(([a], [b]) => a - b)) {
      if (/[a-z0-9]$/i.test(text) && /^[a-z0-9]/i.test(part)) text += ' ';
      text += part;
      this.committed.add(id);
    }
    this.fragments.clear();
    this.partials.clear();
    return text;
  }
}
