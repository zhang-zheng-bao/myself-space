import assert from 'node:assert/strict';
import test from 'node:test';
import { hasOutboundAudio, watchAudioUpload } from './avatar-audio-health';

test('capture volume and publication flags do not prove audio upload', () => {
  for (const value of [null, {}, [{ volume: 90 }], [{ stats: { bytesSent: 0 } }], [{ stats: { bytesSent: NaN } }]]) {
    assert.equal(hasOutboundAudio(value), false);
  }
  assert.equal(hasOutboundAudio([{ stats: { bytesSent: 1024 } }]), true);
});

test('successful upload connects once and cancels its timeout', async () => {
  const controller = new AbortController();
  let ready = 0;
  const failures: string[] = [];
  const report = watchAudioUpload(controller.signal, text => failures.push(text), () => ready++, 10);
  report([{ stats: { bytesSent: 0 } }]);
  assert.equal(ready, 0);
  report([{ stats: { bytesSent: 120 } }]);
  report([{ stats: { bytesSent: 240 } }]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(ready, 1);
  assert.deepEqual(failures, []);
});

test('a stalled upload fails; cancellation prevents stale callbacks', async () => {
  const failures: string[] = [];
  const controller = new AbortController();
  watchAudioUpload(controller.signal, text => failures.push(text), () => assert.fail('not uploading'), 10);
  const cancelled = new AbortController();
  const report = watchAudioUpload(cancelled.signal, () => assert.fail('cancelled'), () => assert.fail('cancelled'), 10);
  cancelled.abort();
  report([{ stats: { bytesSent: 100 } }]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /未能上传/);
});

test('upload health detects frozen counters and missing reports, then recovers', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const changes: boolean[] = [];
  let ready = 0;
  const report = watchAudioUpload(controller.signal, () => assert.fail('initial upload succeeded'), () => ready++, 100,
    { onHealth: healthy => changes.push(healthy) });
  report([{ stats: { bytesSent: 100 } }]);
  t.mock.timers.tick(60);
  report([{ stats: { bytesSent: 100 } }]);
  t.mock.timers.tick(40);
  assert.deepEqual(changes, [true, false]);
  report([{ stats: { bytesSent: 200 } }]);
  assert.deepEqual(changes, [true, false, true]);
  t.mock.timers.tick(100);
  assert.deepEqual(changes, [true, false, true, false]);
  assert.equal(ready, 1);
  controller.abort();
  report([{ stats: { bytesSent: 300 } }]);
  t.mock.timers.tick(200);
  assert.equal(changes.length, 4);
});

test('intentional mute grants a fresh upload window when resumed', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const changes: boolean[] = [];
  let paused = false;
  const report = watchAudioUpload(controller.signal, () => assert.fail('initial upload succeeded'), () => {}, 100,
    { onHealth: healthy => changes.push(healthy), isPaused: () => paused });
  report([{ stats: { bytesSent: 100 } }]);
  paused = true;
  t.mock.timers.tick(100);
  assert.deepEqual(changes, [true]);
  paused = false;
  report([{ stats: { bytesSent: 10 } }]); // SDK counter resets on republishing.
  t.mock.timers.tick(50);
  assert.deepEqual(changes, [true]);
  t.mock.timers.tick(50);
  assert.deepEqual(changes, [true, false]);
  controller.abort();
});
