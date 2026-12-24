// Shared by WanChuang media transcription and live avatar calls.
const crypto = require('node:crypto');
const WebSocket = require('ws');
const SPEECH_BYTES_PER_SECOND = 32000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function iflytekRealtimeWebSocketUrl(credentials) {
  const shanghaiNow = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const utc = shanghaiNow.toISOString().replace(/\.\d{3}Z$/, '+0800');
  const request = {accessKeyId:credentials.apiKey,appId:credentials.appId,audio_encode:'pcm_s16le',lang:'autodialect',samplerate:'16000',utc,uuid:crypto.randomUUID().replace(/-/g,'')};
  const query = Object.keys(request).sort().map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(request[key])}`).join('&');
  const base = query;
  const signature = crypto.createHmac('sha1', credentials.apiSecret).update(base).digest('base64');
  return `wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1?${query}&signature=${encodeURIComponent(signature)}`;
}

function recognizeContinuousPcmWithIflytek(pcmStream, credentials, options = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(iflytekRealtimeWebSocketUrl(credentials));
    const segments = new Map();
    let settled = false;
    let started = false;
    let sessionId = '';
    let sentEnd = false;
    let startedResolve;
    let startedReject;
    const startedPromise = new Promise((resolveStarted, rejectStarted) => {
      startedResolve = resolveStarted;
      startedReject = rejectStarted;
    });
    startedPromise.catch(() => {});
    const task = { cancel: () => socket.close() };
    const unregisterTask = options.registerTask?.(task);
    let connectTimer, finishTimer;
    const cleanup = () => { clearTimeout(connectTimer); clearTimeout(finishTimer); unregisterTask?.(); };
    const orderedSegments = () => [...segments.values()].sort((a, b) => a.segId - b.segId);
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      pcmStream.destroy?.();
      startedReject(error);
      try { socket.close(); } catch {}
      reject(error);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try { socket.close(); } catch {}
      resolve(orderedSegments());
    };
    socket.onerror = (error) => fail(new Error(`无法连接实时语音转写服务：${error?.message || '网络或服务授权异常'}`));
    socket.on('unexpected-response', (_request, response) => { const status = response?.statusCode ? `HTTP ${response.statusCode}` : 'HTTP 握手被拒绝'; response?.resume?.(); fail(new Error(`实时语音转写服务拒绝连接：${status}。请确认已开通实时转写大模型服务，并使用该服务绑定的凭据。`)); });
    socket.onclose = () => {
      if (settled) return;
      if (options.isCancelled?.()) {
        const error = new Error('语音识别已取消');
        error.name = 'AbortError';
        fail(error);
      } else if (sentEnd) succeed();
      else fail(new Error('实时语音转写连接提前关闭'));
    };
    socket.onmessage = (event) => {
      let payload;
      try { payload = JSON.parse(String(event.data)); } catch { return; }
      const code = payload.code ?? payload.data?.code;
      if (payload.action === 'error' || (code !== undefined && String(code) !== '0')) {
        return fail(new Error(`实时语音转写失败：${payload.desc || payload.message || payload.data?.desc || code}`));
      }
      if (payload.action === 'started' || (payload.msg_type === 'action' && payload.data?.sessionId) || payload.msg_type === 'started' || payload.res_type === 'started') {
        started = true;
        sessionId = String(payload.sid || payload.sessionId || payload.data?.sessionId || '');
        startedResolve();
        return;
      }
      if (payload.action !== 'result' && payload.msg_type !== 'result' && payload.res_type !== 'asr') return;
      if (!payload.data) return;
      try {
        const result = typeof payload.data === 'string' ? JSON.parse(payload.data) : payload.data;
        const st = result.cn?.st;
        if (String(st?.type) !== '0') {
          if (String(st?.type) === '1' && st.rt?.some(item => item.ws?.some(word => word.cw?.[0]?.w))) {
            options.onPartial?.(Number(result.seg_id || 0));
          }
          if (result.ls === true && sentEnd) succeed();
          return;
        }
        const text = (st.rt || []).flatMap((item) => item.ws || [])
          .map((item) => item.cw?.[0]?.w || '')
          .join('').trim();
        if (!text) {
          if (result.seg_id != null) options.onEmptyFinal?.(Number(result.seg_id));
          if (result.ls === true && sentEnd) succeed();
          return;
        }
        const wordFrames = st.rt.flatMap((item) => item.ws || []).map((item) => Number(item.we) || 0);
        const start = Math.max(0, Number(st.bg || 0) / 1000);
        const explicitEnd = Number(st.ed || 0) / 1000;
        const wordEnd = start + Math.max(0, ...wordFrames) * 0.01;
        segments.set(Number(result.seg_id || 0), {
          segId: Number(result.seg_id || 0),
          start,
          end: Math.max(start + 0.5, explicitEnd, wordEnd),
          text,
        });
        options.onResult?.(orderedSegments());
        if (result.ls === true && sentEnd) succeed();
      } catch {}
    };
    socket.onopen = async () => {
      try {
        await startedPromise;
        let carry = Buffer.alloc(0);
        let sent = 0;
        let audioStartedAt = 0;
        for await (const piece of pcmStream) {
          if (options.isCancelled?.()) {
            const error = new Error('语音识别已取消');
            error.name = 'AbortError';
            throw error;
          }
          carry = carry.length ? Buffer.concat([carry, piece]) : Buffer.from(piece);
          while (carry.length >= 1280) {
            if (settled) return;
            if (!audioStartedAt) audioStartedAt = Date.now();
            await sleep(Math.max(0, audioStartedAt + sent / SPEECH_BYTES_PER_SECOND * 1000 - Date.now()));
            const frame = carry.subarray(0, 1280);
            carry = carry.subarray(1280);
            socket.send(frame);
            sent += frame.length;
            options.onProgress?.(sent, frame);
          }
        }
        if (carry.length) {
          if (settled) return;
          socket.send(carry);
          sent += carry.length;
          options.onProgress?.(sent, carry);
          await sleep(40);
        }
        socket.send(JSON.stringify(sessionId ? { end: true, sessionId } : { end: true }));
        sentEnd = true;
        finishTimer = setTimeout(() => fail(new Error('音频已发送，但服务未确认最终结果，请重试；已识别文稿已保留')), 30000);
      } catch (error) {
        fail(error);
      }
    };
    connectTimer = setTimeout(() => {
      if (!settled && !started) fail(new Error('实时语音转写连接超时'));
    }, 20000);
  });
}

module.exports = { recognizeContinuousPcmWithIflytek };
