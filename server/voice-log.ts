import { appendFileSync, mkdirSync, renameSync, statSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

// Diagnostic metadata only: never store raw audio, transcript or credentials.
export function voiceLog(stage: string, fields: Record<string, unknown>) {
  try {
    const directory = resolve('logs');
    mkdirSync(directory, { recursive: true });
    const file = resolve(directory, 'voice-asr.jsonl');
    try { if (statSync(file).size > 2_000_000) { rmSync(file + '.1', { force: true }); renameSync(file, file + '.1'); } } catch { /* first write */ }
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), stage, ...fields }) + '\n');
  } catch { console.warn('[voice-asr] diagnostic log unavailable'); }
}
