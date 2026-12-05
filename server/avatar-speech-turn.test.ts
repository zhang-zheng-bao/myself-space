import assert from 'node:assert/strict';
import test from 'node:test';
import { AvatarSpeechTurn } from './avatar-speech-turn';

test('long speech, a short breath and delayed final form one turn', () => {
  const turn = new AvatarSpeechTurn();
  turn.final(0, '我想问一下', 1000);
  for (let ms = 1000; ms <= 12000; ms += 40) {
    turn.observeVoice(ms);
    assert.equal(turn.take(ms, ms), undefined);
  }
  assert.equal(turn.take(12720, 12720), undefined);
  turn.observeVoice(14000);
  turn.partial(1, 14600);
  assert.equal(turn.take(15300, 15300), undefined);
  turn.final(1, '，明天可以来吗？', 15400);
  assert.equal(turn.take(16200, 16200), '我想问一下，明天可以来吗？');
  turn.final(0, '我想问一下', 16000);
  turn.final(1, '，明天可以来吗？', 16000);
  turn.observeVoice(17700);
  turn.final(2, '谢谢。', 18000);
  assert.equal(turn.take(19900, 19900), '谢谢。');
});

test('network stall does not advance silence and a stale partial eventually expires', () => {
  const turn = new AvatarSpeechTurn();
  turn.observeVoice(900);
  turn.final(0, '听到了', 1000);
  turn.partial(1, 1050);
  assert.equal(turn.take(1080, 8000), undefined);
  assert.equal(turn.take(3090, 8200), undefined);
  assert.equal(turn.take(3100, 8300), '听到了');
  assert.equal(turn.take(3200, 8400), undefined);
});

test('a thinking pause after a time or comma keeps the continuation in the same message', () => {
  for (const first of ['明天下午三点', '约在15:30。', '十二月五号，', '我看了一下，']) {
    const turn = new AvatarSpeechTurn();
    turn.observeVoice(1000);
    turn.final(0, first, 1200);
    assert.equal(turn.take(3199, 3199), undefined);
    turn.observeVoice(5400);
    turn.final(1, '我们在门口见。', 5600);
    assert.equal(turn.take(7600, 7600), first + '我们在门口见。');
  }
});

test('a time given as the entire answer is eventually submitted once', () => {
  const turn = new AvatarSpeechTurn();
  turn.observeVoice(1000);
  turn.final(0, '下午三', 1100);
  turn.final(1, '点半。', 1300);
  assert.equal(turn.take(3199, 5000), undefined);
  assert.equal(turn.take(3200, 5100), '下午三点半。');
  assert.equal(turn.take(3300, 5200), undefined);
});
