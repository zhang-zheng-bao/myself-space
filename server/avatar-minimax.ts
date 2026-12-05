import { createHash } from 'node:crypto';

export function artcMember(appid: string, key: string, channelid: string, userid: string, timestamp: number) {
  const signature = createHash('sha256').update(appid + key + channelid + userid + timestamp).digest('hex');
  const token = Buffer.from(JSON.stringify({ appid, channelid, userid, nonce: '', timestamp, token: signature })).toString('base64');
  return { userId: userid, token };
}

export async function synthesizeAvatarVoice(apiKey: string, model: string, voice: string, text: string, signal: AbortSignal) {
  const response = await fetch('https://api.minimaxi.com/v1/t2a_v2', {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, text, stream: false, voice_setting: { voice_id: voice },
      audio_setting: { sample_rate: 24000, channel: 1, format: 'pcm' } }),
  });
  if (!response.ok) throw new Error('MiniMax 合成失败（HTTP ' + response.status + '）。');
  const result = await response.json();
  if (result.base_resp?.status_code !== 0) throw new Error('MiniMax 合成失败，请检查密钥、模型、音色与余额。');
  const hex = result.data?.audio;
  if (typeof hex !== 'string' || !hex.length || hex.length % 4 || /[^0-9a-f]/i.test(hex)) throw new Error('MiniMax 返回的 PCM 音频无效。');
  return Buffer.from(hex, 'hex');
}
