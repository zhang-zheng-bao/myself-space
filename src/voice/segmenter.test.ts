import test from 'node:test';
import assert from 'node:assert/strict';
import { Segmenter } from './segmenter';
const voice = () => new Int16Array(640).fill(2000);
const quiet = () => new Int16Array(640);
test('five utterances survive repeated silence and preserve PCM', () => {
  const output: ArrayBuffer[] = []; const s = new Segmenter(pcm => output.push(pcm));
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 20; j++) s.push(voice());
    for (let j = 0; j < 60; j++) s.push(quiet());
  }
  assert.equal(output.length, 5);
  for (const pcm of output) assert.equal(new Int16Array(pcm).filter(n => n === 2000).length, 20 * 640);
  assert.ok(s.bufferedFrames <= 10);
});
test('silence, noise, flush, cancellation and long speech are bounded', () => {
  const output: ArrayBuffer[] = []; const s = new Segmenter(pcm => output.push(pcm));
  for (let i = 0; i < 10000; i++) s.push(quiet());
  assert.equal(s.bufferedFrames, 10);
  s.push(voice()); s.flush(); assert.equal(output.length, 0);
  for (let i = 0; i < 750; i++) s.push(voice());
  assert.equal(output[0].byteLength, 960000);
  for (let i = 0; i < 3; i++) s.push(voice());
  s.flush(); assert.equal(output.length, 2);
  for (let i = 0; i < 3; i++) s.push(voice());
  s.reset(); s.flush(); assert.equal(output.length, 2);
});
