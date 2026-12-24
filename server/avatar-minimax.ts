import { eventLines } from './avatar-event-lines';
import { createHash } from 'node:crypto';

export function artcMember(appid: string, key: string, channelid: string, userid: string, timestamp: number) {
  const signature = createHash('sha256').update(appid + key + channelid + userid + timestamp).digest('hex');
  const token = Buffer.from(JSON.stringify({ appid, channelid, userid, nonce: '', timestamp, token: signature })).toString('base64');
  return { userId: userid, token };
}

export async function* synthesizeAvatarVoice(apiKey: string, model: string, voice: string, text: string, signal: AbortSignal) {
  const response = await fetch('https://api.minimaxi.com/v1/t2a_v2', {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, text, stream: true, stream_options: { exclude_aggregated_audio: true }, voice_setting: { voice_id: voice },
      audio_setting: { sample_rate: 24000, channel: 1, format: 'pcm' } }),
  });
  if (!response.ok) throw new Error('MiniMax 合成失败（HTTP ' + response.status + '）。');
  if (!response.body) throw new Error('MiniMax 未返回音频流。');
  let received = false;
  for await (const line of eventLines(response.body)) {
    if (!line.startsWith('data:')) {
      if (line.trimStart().startsWith('{')) throw new Error('MiniMax 合成失败，请检查密钥、模型、音色与余额。');
      continue;
    }
    const result = JSON.parse(line.slice(5));
    if (result.base_resp?.status_code) throw new Error('MiniMax 合成失败，请检查密钥、模型、音色与余额。');
    const hex = result.data?.audio;
    if (hex) {
      if (typeof hex !== 'string' || hex.length % 4 || /[^0-9a-f]/i.test(hex)) throw new Error('MiniMax 返回的 PCM 音频无效。');
      received = true;
      yield Buffer.from(hex, 'hex');
    }
    if (result.data?.status === 2 && received) return;
  }
  throw new Error('MiniMax 音频流未完整结束。');
}
