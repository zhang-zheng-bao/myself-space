import { playCallEnded, ringWhileWaiting } from "../voice/callSounds";
import "./assistant-video-call.css";
import { useEffect, useRef, useState } from 'react';
import { getVisitorKey } from '../tracking';
import { recordCall } from '../voice/call-recording';
import { Mic, MicOff, Phone } from 'lucide-react';
import { VOICE_CAPTURE_VERSION } from '../voice/protocol';
import { watchAudioUpload } from './avatar-audio-health';

type Rtc = {
  resumeRemoteAudioStream(userId: string): void;
  getAudioTrack(userId: string): MediaStreamTrack | undefined | Promise<MediaStreamTrack | undefined>;
  on(name: string, handler: (...args: any[]) => void): void;
  setChannelProfile(profile: string): void | Promise<void>;
  setDefaultSubscribeAllRemoteAudioStreams(enabled: boolean): void;
  setDefaultSubscribeAllRemoteVideoStreams(enabled: boolean): void;
  joinChannel(token: string, name: string): Promise<void>;
  leaveChannel(): Promise<void>;
  publishLocalAudioStream(enabled: boolean): Promise<void>;
  switchMicrophone(deviceId: string, track?: MediaStreamTrack): Promise<void>;
  setAudioConstraints(constraints: MediaTrackConstraints): Promise<void>;
  enableAudioVolumeIndication(interval: number): void;
  setRecordingVolume(volume: number): void;
  publishLocalVideoStream(enabled: boolean): Promise<void>;
  setRemoteViewConfig(video: HTMLVideoElement, user: string, stream: number): void;
  destroy(): void;
};
type RtcSDK = { isSupported(): Promise<{ support: boolean }>; getInstance(): Rtc };
const sdkUrl = 'https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.1.9/aliyun-rtc-sdk.js';
const microphoneStorageKey = 'assistant-call-mic';
const microphoneGainStorageKey = 'assistant-call-mic-gain';
const microphoneGains = [100, 150, 200, 300] as const;
type MicrophoneGain = typeof microphoneGains[number];
type LevelMonitorCallbacks = {
  onLevel(level: number): void;
  onReady?(stream: MediaStream): void;
  onError?(error: unknown): void;
  onRequest?(request: Promise<MediaStream>): void;
};
let sdkPromise: Promise<RtcSDK> | undefined;
function readStoredMicrophone() {
  if (typeof window === 'undefined') return '';
  try { return window.localStorage.getItem(microphoneStorageKey) || ''; }
  catch { return ''; }
}
function readStoredMicrophoneGain(): MicrophoneGain {
  if (typeof window === 'undefined') return 100;
  try {
    const gain = Number(window.localStorage.getItem(microphoneGainStorageKey));
    return microphoneGains.includes(gain as MicrophoneGain) ? gain as MicrophoneGain : 100;
  } catch { return 100; }
}
function displayMicrophoneLevel(rawLevel: number) {
  return Math.round(Math.sqrt(Math.max(0, Math.min(100, rawLevel)) / 100) * 100);
}
function microphoneConstraints(deviceId: string): MediaTrackConstraints {
  return { deviceId: deviceId ? { exact: deviceId } : undefined, channelCount: 1,
    echoCancellation: true, noiseSuppression: true, autoGainControl: true };
}

function noiseSuppressionStatus(stream: MediaStream) {
  const enabled = stream.getAudioTracks()[0]?.getSettings?.().noiseSuppression;
  return enabled === undefined ? '浏览器未报告降噪状态' : enabled ? '浏览器降噪已开启' : '浏览器降噪未开启';
}

function startLevelMonitor(deviceId: string, callbacks: LevelMonitorCallbacks) {
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let interval: number | null = null;
  let disposed = false;
  const dispose = () => {
    disposed = true;
    if (interval !== null) window.clearInterval(interval);
    interval = null;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    const activeContext = context;
    context = null;
    if (activeContext && activeContext.state !== 'closed') void activeContext.close().catch(() => {});
  };
  const start = async () => {
    try {
      const request = navigator.mediaDevices.getUserMedia({
        audio: microphoneConstraints(deviceId),
      });
      callbacks.onRequest?.(request);
      stream = await request;
      if (disposed) { stream.getTracks().forEach(track => track.stop()); stream = null; return; }
      callbacks.onReady?.(stream);
      context = new AudioContext();
      await context.resume();
      if (disposed) { dispose(); return; }
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.frequencyBinCount);
      interval = window.setInterval(() => {
        if (disposed) return;
        analyser.getByteFrequencyData(samples);
        callbacks.onLevel(Math.min(100, Math.round(samples.reduce((total, sample) => total + sample, 0) / samples.length)));
      }, 80);
    } catch (error) {
      const wasDisposed = disposed;
      dispose();
      if (!wasDisposed) callbacks.onError?.(error);
    }
  };
  void start();
  return dispose;
}
function loadSdk() {
  const sdk = () => (window as Window & { AliRtcEngine?: RtcSDK }).AliRtcEngine;
  if (sdk()) return Promise.resolve(sdk()!);
  return sdkPromise ??= new Promise<RtcSDK>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer); script.remove(); sdkPromise = undefined;
      reject(new Error('无法加载通话组件，请检查网络后重试。'));
    };
    const timer = window.setTimeout(fail, 12_000);
    script.src = sdkUrl;
    script.onload = () => { const loaded = sdk(); if (!loaded) return fail(); clearTimeout(timer); resolve(loaded); };
    script.onerror = fail;
    document.head.appendChild(script);
  });
}

export default function AssistantVideoCall({ close, identityName = "视频通话", identityAvatar, deviceCall = false, voiceOnly = false }: { voiceOnly?: boolean; deviceCall?: boolean; close(): void; identityName?: string; identityAvatar?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const selfView = useRef<HTMLVideoElement>(null);
  const [previewCamera, setPreviewCamera] = useState(false);
  const [showPanel, setShowPanel] = useState(false);
  const active = useRef<AbortController | null>(null);
  const rtc = useRef<Rtc | null>(null);
  const capture = useRef<Awaited<ReturnType<typeof import('../voice/recorder').captureVoice>> | null>(null);
  const [blockedAudioUser, setBlockedAudioUser] = useState('');
  const [manualSend, setManualSend] = useState(false);
  const microphoneTrack = useRef<MediaStreamTrack | undefined>(undefined);
  const mounted = useRef(false);
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'connected'>('idle');
  const cleanView = phase === 'connected';
  useEffect(() => {
    const preview = selfView.current;
    const signal = active.current?.signal;
    if (phase !== 'connected' || !previewCamera || !preview || !signal || signal.aborted) return;
    let stream: MediaStream | undefined;
    let cancelled = false;
    function stop() {
      cancelled = true;
      stream?.getTracks().forEach(track => track.stop());
      if (preview) preview.srcObject = null;
    }
    signal.addEventListener('abort', stop, { once: true });
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user' } })
      .then(media => {
        stream = media;
        if (cancelled) stop();
        else preview.srcObject = media;
      }).catch(() => {
        if (!cancelled) {
          setPreviewCamera(false);
          setMessage('本机摄像头未能打开，语音通话可以继续。');
          setShowPanel(true);
        }
      });
    return () => { signal.removeEventListener('abort', stop); stop(); };
  }, [phase, previewCamera]);
  const [muted, setMuted] = useState(false);
  const [message, setMessage] = useState('');
  const [hasPicture, setHasPicture] = useState(false);
  const [audioControlBusy, setAudioControlBusy] = useState(false);
  const [captions, setCaptions] = useState<{ id: number; role: 'user' | 'assistant'; text: string }[]>([]);
  const [micLevel, setMicLevel] = useState(0);
  const [availability, setAvailability] = useState<'checking' | 'ready' | 'preview' | 'disabled' | 'error'>('checking');
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [microphoneId, setMicrophoneId] = useState(readStoredMicrophone);
  const [microphoneGain, setMicrophoneGain] = useState(readStoredMicrophoneGain);
  const [noiseStatus, setNoiseStatus] = useState('');
  const [microphoneTestActive, setMicrophoneTestActive] = useState(false);
  const [silenceHint, setSilenceHint] = useState(false);
  const [speechStatus, setSpeechStatus] = useState('');
  const captionId = useRef(0);
  const captionBox = useRef<HTMLDivElement>(null);
  const microphoneIdRef = useRef(microphoneId);
  const microphoneGainRef = useRef(microphoneGain);
  const phaseRef = useRef(phase);
  const microphoneTest = useRef<(() => void) | null>(null);
  const microphoneTestRequest = useRef<Promise<MediaStream> | null>(null);
  const microphoneTestGeneration = useRef(0);
  const mutedRef = useRef(false);
  const silenceTimer = useRef<number | null>(null);

  function saveMicrophoneId(deviceId: string) {
    microphoneIdRef.current = deviceId;
    setMicrophoneId(deviceId);
    try {
      if (deviceId) window.localStorage.setItem(microphoneStorageKey, deviceId);
      else window.localStorage.removeItem(microphoneStorageKey);
    } catch { /* storage may be unavailable */ }
  }
  function saveMicrophoneGain(gain: MicrophoneGain) {
    microphoneGainRef.current = gain;
    setMicrophoneGain(gain);
    try { window.localStorage.setItem(microphoneGainStorageKey, String(gain)); }
    catch { /* storage may be unavailable */ }
  }
  function resolveMicrophoneId(deviceId: string, devices = microphones) {
    if (deviceId) return deviceId;
    return devices.find(device => device.deviceId === 'default')?.deviceId || devices[0]?.deviceId || '';
  }
  function disposeMicrophoneTest() {
    microphoneTestGeneration.current++;
    const dispose = microphoneTest.current;
    microphoneTest.current = null;
    dispose?.();
  }
  function stopMicrophoneTest() {
    disposeMicrophoneTest();
    setMicrophoneTestActive(false);
    setMicLevel(0);
  }
  async function refreshMicrophones() {
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'audioinput');
      setMicrophones(devices);
      const selected = microphoneIdRef.current;
      if (selected && !devices.some(device => device.deviceId === selected)) {
        stopMicrophoneTest();
        saveMicrophoneId('');
        if (phaseRef.current === 'connected') setMessage('麦克风设备已变化，请挂断后重新选择。');
      }
      return devices;
    } catch { return []; }
  }
  async function selectMicrophone(deviceId: string) {
    if (phaseRef.current !== 'idle') return;
    stopMicrophoneTest(); saveMicrophoneId(deviceId);
  }
  async function selectMicrophoneGain(value: string) {
    const gain = Number(value);
    if (!microphoneGains.includes(gain as MicrophoneGain)) return;
    saveMicrophoneGain(gain as MicrophoneGain);
    if (capture.current) { capture.current.gain(gain); return; }
    const engine = rtc.current;
    if (phaseRef.current !== 'connected' || !engine) return;
    try { await engine.setRecordingVolume(gain); }
    catch { if (rtc.current === engine) setMessage('调整麦克风增益失败，请重试。'); }
  }
  async function toggleMicrophoneTest() {
    if (microphoneTestActive) { stopMicrophoneTest(); return; }
    const generation = ++microphoneTestGeneration.current;
    const selected = microphoneIdRef.current;
    setNoiseStatus('');
    setMicrophoneTestActive(true);
    setMicLevel(0);
    setMessage('');
    microphoneTest.current = startLevelMonitor(selected, {
      onRequest: request => {
        microphoneTestRequest.current = request;
        void request.then(() => {
          if (microphoneTestRequest.current === request) microphoneTestRequest.current = null;
        }, () => {
          if (microphoneTestRequest.current === request) microphoneTestRequest.current = null;
        });
      },
      onReady: stream => { setNoiseStatus(noiseSuppressionStatus(stream)); void refreshMicrophones(); },
      onLevel: level => {
        if (generation === microphoneTestGeneration.current) setMicLevel(level);
      },
      onError: error => {
        if (generation !== microphoneTestGeneration.current) return;
        setMicrophoneTestActive(false);
        setMicLevel(0);
        setMessage(error instanceof Error ? error.message : '无法试用麦克风，请检查权限和设备。');
      },
    });
  }

  useEffect(() => {
    const box = captionBox.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [captions]);
  useEffect(() => {
    const mediaDevices = navigator.mediaDevices;
    const onDeviceChange = () => {
      stopMicrophoneTest();
      void refreshMicrophones();
    };
    void refreshMicrophones();
    mediaDevices?.addEventListener('devicechange', onDeviceChange);
    return () => {
      mediaDevices?.removeEventListener('devicechange', onDeviceChange);
      disposeMicrophoneTest();
    };
  }, []);
  useEffect(() => {
    if (phase !== 'connected' || muted || micLevel >= 2) {
      if (silenceTimer.current !== null) window.clearTimeout(silenceTimer.current);
      silenceTimer.current = null;
      setSilenceHint(false);
    } else if (!silenceHint && silenceTimer.current === null) {
      silenceTimer.current = window.setTimeout(() => {
        silenceTimer.current = null;
        setSilenceHint(true);
      }, 6000);
    }
  }, [phase, muted, micLevel, silenceHint]);
  useEffect(() => () => {
    if (silenceTimer.current !== null) window.clearTimeout(silenceTimer.current);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function checkAvailability() {
      try {
        const response = await fetch('/api/assistant/call/status', { signal: controller.signal });
        if (response.status === 401) {
          setAvailability('preview');
          return;
        }
        if (!response.ok) throw new Error('读取通话状态失败');
        const status = await response.json();
        if (!controller.signal.aborted) {
          setAvailability(status.enabled === true ? 'ready' : 'disabled');
          if (status.enabled === true) void connect();
        }
      } catch {
        if (!controller.signal.aborted) setAvailability('error');
      }
    }
    void checkAvailability();
    return () => controller.abort();
  }, []);
  useEffect(() => {
    mounted.current = true;
    const leave = () => active.current?.abort();
    window.addEventListener('pagehide', leave);
    return () => { mounted.current = false; window.removeEventListener('pagehide', leave); leave(); };
  }, []);

  const dialing = phase === 'connecting' || (phase === 'idle' && availability === 'checking');
  const stopRing = useRef<(() => void) | undefined>(undefined);
  const endSoundPlayed = useRef(false);
  function silenceRing() {
    stopRing.current?.();
    stopRing.current = undefined;
  }
  function soundEnd() {
    silenceRing();
    if (!endSoundPlayed.current) playCallEnded();
    endSoundPlayed.current = true;
  }
  function hangUp() {
    if (dialing || active.current) soundEnd();
    active.current?.abort();
    close();
  }
  useEffect(() => {
    if (dialing) stopRing.current = ringWhileWaiting();
    window.addEventListener('pagehide', silenceRing);
    return () => { window.removeEventListener('pagehide', silenceRing); silenceRing(); };
  }, [dialing]);

  async function connect() {
    if (active.current) return;
    const selectedMicrophoneId = microphoneIdRef.current;
    const selectedMicrophoneGain = microphoneGainRef.current;
    stopMicrophoneTest();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    let engine: Rtc | undefined;
    let setup: Promise<void> | undefined;
    let failure = '';
    let remoteEnd = false;
    let mediaTimeout: number | undefined;
    let callStream: MediaStream | undefined;
    let recognitionTimeout: number | undefined;
    let voicedSamples = 0;
    let uploadHealthy = false;
    let recording: ReturnType<typeof recordCall> | undefined;
    const started = Date.now();
    const element = video.current;
    const clearMediaTimeout = () => window.clearTimeout(mediaTimeout);
    element?.addEventListener('playing', clearMediaTimeout);
    phaseRef.current = 'connecting';
    setShowPanel(false);
    mutedRef.current = false;
    setPhase('connecting'); setMessage(''); setMuted(false); setHasPicture(false); setCaptions([]); setMicLevel(0);
    setSpeechStatus('正在连接麦克风…');
    const fail = (text: string) => { failure = text; controller.abort(); };
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前页面无法使用麦克风，请用 HTTPS 或本地浏览器打开。');
      if (!element) throw new Error('无法录制通话画面。');
      recording = recordCall(element);
      const pendingMicrophoneTest = microphoneTestRequest.current;
      if (pendingMicrophoneTest) await pendingMicrophoneTest.catch(() => {});
      signal.throwIfAborted();
      const [sdk] = await Promise.all([
        loadSdk(),
        navigator.mediaDevices.getUserMedia({
          audio: microphoneConstraints(selectedMicrophoneId),
          video: false,
        }).then(async stream => {
          if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); return; }
          callStream = stream;
          microphoneTrack.current = stream.getAudioTracks()[0];
          recording?.attach('microphone', stream.getAudioTracks()[0]);
          setNoiseStatus(noiseSuppressionStatus(stream));
          await refreshMicrophones();
        }, error => {
          const name = (error as { name?: string } | null)?.name;
          if (name === 'OverconstrainedError' || name === 'NotFoundError') {
            saveMicrophoneId('');
            throw new Error('所选麦克风不可用，请重新选择。');
          }
          throw new Error('无法使用麦克风，请检查浏览器权限和输入设备。');
        }),
      ]);
      signal.throwIfAborted();
      if (!(await sdk.isSupported()).support) throw new Error('当前浏览器不支持音视频通话，请用 Chrome 或 Edge 重试。');
      signal.throwIfAborted();
      const visitor = getVisitorKey();
      const response = await fetch('/api/assistant/call', { method: 'POST', headers: { 'X-Voice-Capture': VOICE_CAPTURE_VERSION, 'X-Call-Visitor': visitor, 'X-Call-Mime': recording.mime, 'X-Call-Start': String(started) }, signal });
      if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || '无法发起通话。');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = '';
      try {
        while (!signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          pending += chunk.value;
          const frames = pending.split('\n\n');
          pending = frames.pop() || '';
          for (const frame of frames) {
            if (!frame.startsWith('data: ')) continue;
            const { type, data } = JSON.parse(frame.slice(6));
            if (type === 'connecting' && data?.sessionId) recording.bind('/api/admin/analytics/visitors/' + encodeURIComponent(visitor) + '/calls/' + encodeURIComponent(data.sessionId) + '/video');
            if (type === 'error') { failure = data; remoteEnd = true; setCaptions([]); break; }
            if (type === 'end') {
              soundEnd();
              remoteEnd = true;
              setCaptions([]);
              if (data === 'time_limit') setMessage('本次通话已到时长上限。');
              else setMessage('本次通话已结束。');
              break;
            }
            if (type === 'reply') { setSpeechStatus('已收到数字人回复，可以继续说话'); continue; }
            if (type === 'caption') {
              if ((data.role === 'user' || data.role === 'assistant') && typeof data.text === 'string') {
                const caption = { id: ++captionId.current, role: data.role, text: data.text };
                setCaptions(previous => [...previous, caption].slice(-4));
              }
              continue;
            }
            if (type === 'speech') {
              window.clearTimeout(recognitionTimeout);
              recognitionTimeout = undefined;
              voicedSamples = 0;
              setSpeechStatus('已识别到你说的话');
              continue;
            }
            if (type === 'ready' && !setup) {
              mediaTimeout = window.setTimeout(() => fail('接收通话画面超时，请稍后重试。'), 25_000);
              setup = (async () => {
                engine = sdk.getInstance();
                rtc.current = engine;
                engine.on('occurError', (error: unknown) => {
                  if (signal.aborted) return;
                  const code = typeof error === 'number' ? error : (error as { code?: unknown })?.code;
                  fail(`音视频服务发生错误${typeof code === 'number' ? `（${code}）` : ''}，请检查网络及麦克风后重试。`);
                });
                engine.on('remoteAudioAutoPlayFail', (userId: string) => {
                  if (!signal.aborted) setBlockedAudioUser(userId);
                });
                let audioRevision = 0;
                engine.on('audioSubscribeStateChanged', (userId: string, _previous: number, next: number) => {
                  const revision = ++audioRevision;
                  recording?.attach('remote');
                  if (next === 3 && !signal.aborted) silenceRing();
                  if (next === 3 && engine) void Promise.resolve(engine.getAudioTrack(userId)).then(track => {
                    if (!signal.aborted && revision === audioRevision) recording?.attach('remote', track);
                  }).catch(() => {});
                });
                engine.on('videoSubscribeStateChanged', (userId: string, _previous: number, next: number) => {
                  const element = video.current;
                  if (signal.aborted || !element || !engine) return;
                  if (next === 3) {
                    engine.setRemoteViewConfig(element, userId, 1);
                    void element.play().catch(() => {});
                  } else if (next === 1) setHasPicture(false);
                });
                engine.on('bye', () => { if (!signal.aborted) fail('音视频连接已断开。'); });
                await engine.setChannelProfile('communication');
                signal.throwIfAborted();
                // AliRTC 7.1.9 has no setDefaultPublish* methods; publish flags set before join become the defaults.
                await engine.publishLocalVideoStream(false);
                signal.throwIfAborted();
                let remotePeak: number | undefined;
                if (data.realtime) {
                  engine.on('audioVolume', (levels: { userId: string; volume: number }[]) => {
                    if (signal.aborted || !Array.isArray(levels)) return;
                    for (const level of levels) {
                      if (level.userId && Number.isFinite(level.volume)) remotePeak = Math.max(remotePeak ?? 0, level.volume);
                    }
                  });
                  engine.enableAudioVolumeIndication(200);
                }
                const legacy = data.speechMode === 'legacy';
                if (legacy) {
                  await engine.publishLocalAudioStream(false);
                  signal.throwIfAborted();
                } else {
                  engine.on('audioVolume', (levels: { userId: string; volume: number }[]) => {
                    if (signal.aborted || phaseRef.current !== 'connected' || mutedRef.current) return;
                    // AliRTC uses an empty userId for the actual local capture.
                    const local = levels.find(level => level.userId === '');
                    setMicLevel(Number.isFinite(local?.volume) ? Math.max(0, Math.min(100, local!.volume)) : 0);
                    if (uploadHealthy && (local?.volume ?? 0) >= 2 && ++voicedSamples >= 15 && recognitionTimeout === undefined) {
                      setSpeechStatus('检测到声音，等待云端识别…');
                      recognitionTimeout = window.setTimeout(() => {
                        if (!signal.aborted && !mutedRef.current && uploadHealthy) setSpeechStatus('音频数据正在发送，但尚未识别出文字。请确认所选麦克风，并尝试调整麦克风增益。');
                      }, 15_000);
                    }
                  });
                  // Apply the input device before join automatically captures/publishes.
                  // AliRTC looks the id up as a plain string; an { exact } object makes it fall back to the first microphone.
                  await engine.setAudioConstraints({
                    ...(selectedMicrophoneId ? { deviceId: selectedMicrophoneId } : {}),
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                  });
                  signal.throwIfAborted();
                  const track = callStream?.getAudioTracks()[0];
                  if (!track || track.readyState !== 'live') throw new Error('麦克风音轨已失效，请重新发起通话。');
                  await engine.switchMicrophone(track.getSettings().deviceId || selectedMicrophoneId || 'default', track);
                  signal.throwIfAborted();
                  engine.enableAudioVolumeIndication(200);
                }
                engine.setDefaultSubscribeAllRemoteAudioStreams(true);
                engine.setDefaultSubscribeAllRemoteVideoStreams(true);
                await engine.joinChannel(data.token, data.userId);
                signal.throwIfAborted();
                if (data.replySource === 'dify') {
                  void fetch('/api/assistant/call/' + encodeURIComponent(data.sessionId) + '/greeting', {
                    method: 'POST', signal,
                  }).then(result => {
                    if (!result.ok) throw new Error('Agent 开场问候生成或发送失败。');
                  }).catch(() => { if (!signal.aborted) fail('Agent 开场问候生成或发送失败。'); });
                }
                if (legacy) {
                  await engine.publishLocalAudioStream(false);
                  if (!callStream || !data.sessionId) throw new Error('语音采集会话未就绪。');
                  setManualSend(!data.realtime);
                  const { captureVoice } = await import('../voice/recorder');
                  signal.throwIfAborted();
                  capture.current = await captureVoice(callStream, selectedMicrophoneGain, signal, {
                    utteranceTimeoutMs: data.replySource === 'dify' ? 210_000 : undefined,
                    stream: data.realtime ? async (pcm, signal) => {
                      const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
                      if (remotePeak !== undefined) headers['X-Remote-Audio-Peak'] = String(Math.round(remotePeak));
                      remotePeak = undefined;
                      const result = await fetch('/api/assistant/call/' + encodeURIComponent(data.sessionId) + '/stream', {
                        method: 'POST', headers, body: pcm, signal,
                      });
                      if (!result.ok) throw new Error('实时音频上传失败（HTTP ' + result.status + '），请重新接通。');
                    } : undefined,
                    fatal: fail,
                    level: rms => setMicLevel(Math.min(100, rms * 100)),
                    status: setSpeechStatus,
                    error: text => setSpeechStatus(text),
                    utterance: async (pcm, utteranceSignal) => {
                      setSpeechStatus('正在上传并识别这一句…');
                      const result = await fetch('/api/assistant/call/' + encodeURIComponent(data.sessionId) + '/audio', {
                        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: pcm, signal: utteranceSignal,
                      });
                      if (result.status === 204) {
                        setSpeechStatus('可以说话了，停顿后自动识别');
                        return;
                      }
                      const body = await result.json().catch(() => null);
                      if (!result.ok) throw new Error(body?.error || '语音识别请求失败（HTTP ' + result.status + '）。');
                    },
                  });
                  signal.throwIfAborted();
                  phaseRef.current = 'connected'; setPhase('connected'); setSpeechStatus('麦克风已就绪，请说话');
                } else {
                  const liveInput = (track?: MediaStreamTrack) => track?.kind === 'audio' && track.readyState === 'live' && track.enabled;
                  let input = await engine.getAudioTrack('');
                  signal.throwIfAborted();
                  if (!liveInput(input)) {
                    const track = callStream?.getAudioTracks()[0];
                    if (!track || !liveInput(track)) throw new Error('麦克风已断开，请重新选择设备。');
                    await engine.switchMicrophone(track.getSettings().deviceId || selectedMicrophoneId || 'default', track);
                    signal.throwIfAborted();
                    input = await engine.getAudioTrack('');
                    signal.throwIfAborted();
                    if (!liveInput(input)) throw new Error('通话未接入麦克风音轨，请重新接通。');
                  }
                  const reportUpload = watchAudioUpload(signal, fail, () => {
                    phaseRef.current = 'connected';
                    setPhase('connected');
                    setSpeechStatus(previous => previous === '已识别到你说的话' ? previous : '声音正在上传，请说话，等待识别反馈');
                  }, 15_000, {
                    isPaused: () => mutedRef.current,
                    onHealth: healthy => {
                      uploadHealthy = healthy;
                      window.clearTimeout(recognitionTimeout);
                      recognitionTimeout = undefined;
                      voicedSamples = 0;
                      setSpeechStatus(healthy
                        ? '音频数据正在发送，请说话，等待识别反馈'
                        : '麦克风声音上传已中断，请检查网络，或挂断后重新接通。');
                    },
                  });
                  engine.on('rtcLocalAudioStats', reportUpload);
                  await engine.publishLocalAudioStream(true);
                  try { await engine.setRecordingVolume(selectedMicrophoneGain); }
                  catch { if (!signal.aborted) setMessage('调整麦克风增益失败，请重试。'); }
                }
              })().catch(error => { if (!signal.aborted) fail(error instanceof Error ? error.message : '无法加入音视频通话。'); });
            }
          }
          if (remoteEnd) break;
        }
      } finally { void reader.cancel().catch(() => {}); }
      if (!remoteEnd && !signal.aborted) failure = '通话连接已断开。';
    } catch (error) {
      if (!signal.aborted) failure = error instanceof Error && error.name !== 'TypeError' ? error.message : '通话连接已断开，请稍后重试。';
    } finally {
      silenceRing();
      void recording?.stop().catch(() => { if (mounted.current && !active.current) setMessage('通话已结束，录像未完整上传。'); });
      controller.abort();
      callStream?.getTracks().forEach(track => track.stop());
      window.clearTimeout(mediaTimeout);
      window.clearTimeout(recognitionTimeout);
      capture.current?.dispose(); capture.current = null;
      setBlockedAudioUser('');
      setManualSend(false);
      microphoneTrack.current = undefined;
      element?.removeEventListener('playing', clearMediaTimeout);
      // Destroy the SDK instance even if joinChannel did not settle.
      if (engine) {
        const closing = engine;
        try {
          await Promise.race([Promise.resolve(closing.leaveChannel()).catch(() => {}), new Promise(resolve => window.setTimeout(resolve, 1000))]);
        } catch { /* already disconnected */ }
        try { closing.destroy(); } catch { /* already disposed */ }
      }
      rtc.current = null;
      active.current = null;
      if (mounted.current) { phaseRef.current = 'idle'; setPhase('idle'); setHasPicture(false); setCaptions([]); setMicLevel(0); if (failure) setMessage(failure); }
    }
  }

  async function toggleMute() {
    const engine = rtc.current;
    if (!engine || audioControlBusy) return;
    setAudioControlBusy(true);
    try {
      if (capture.current) capture.current.mute(!muted);
      else await engine.publishLocalAudioStream(muted);
      if (rtc.current === engine && microphoneTrack.current) microphoneTrack.current.enabled = muted;
      if (rtc.current === engine) {
        mutedRef.current = !muted;
        setMuted(!muted);
        setMicLevel(0);
      }
    } catch { if (rtc.current === engine) setMessage('切换麦克风失败，请重试。'); }
    finally { setAudioControlBusy(false); }
  }
  return <div className={`assistant-video-call${' assistant-video-call--' + phase}`}>
    <section className="assistant-video-call__stage" data-clean={cleanView} aria-label={voiceOnly ? "语音通话" : "视频通话"}>
      <video ref={video} autoPlay playsInline muted
        onPlaying={() => { if (active.current && !active.current.signal.aborted) { silenceRing(); setHasPicture(true); } }}
        style={{ visibility: hasPicture && !voiceOnly ? 'visible' : 'hidden' }} />
      {(voiceOnly || !hasPicture) && <div role="status" className="assistant-video-call__state">
        {identityAvatar && <img src={identityAvatar} alt="" />}
        <strong>{deviceCall || dialing || phase === 'idle' ? identityName : '正在连接画面…'}</strong>
        {(dialing || (deviceCall && cleanView)) && <small>{voiceOnly && cleanView ? '语音通话中' : '等待对方接听…'}</small>}
        {phase === 'idle' && !dialing && <small>{message || {
          checking: '',
          ready: '通话已结束。',
          preview: '当前为管理员预览，请先登录后台。',
          disabled: '暂时无法接通，请稍后再试。',
          error: '暂时无法读取通话状态，请返回后重试。',
        }[availability]}</small>}
        {!deviceCall && phase === 'connecting' && <small>本次通话将保存全程画面、双方声音和对话文字。</small>}
      </div>}
      {phase === 'connected' && previewCamera && <video className="assistant-video-call__self" ref={selfView} autoPlay playsInline muted aria-label="本机摄像头预览" />}
      {deviceCall && !cleanView && <button className="assistant-video-call__hangup" aria-label={dialing ? "挂断" : "返回聊天"} onClick={hangUp}><Phone size={28} fill="currentColor" style={{ transform: 'rotate(135deg)' }} /></button>}
      {cleanView && <>
        <button className="assistant-video-call__surface" aria-label="通话菜单" aria-expanded={showPanel} onClick={() => setShowPanel(value => !value)} />
        {(showPanel || blockedAudioUser) && <div className="assistant-video-call__sheet" role="group" aria-label="通话操作">
          <button type="button" onClick={() => void toggleMute()} disabled={audioControlBusy} aria-pressed={muted}>{muted ? '取消静音' : '静音'}</button>
          {!voiceOnly && <button type="button" onClick={() => setPreviewCamera(value => !value)} aria-pressed={previewCamera}>{previewCamera ? '关闭自拍小窗' : '打开自拍小窗'}</button>}
          {manualSend && !muted && <button type="button" onClick={() => capture.current?.flush()}>发送当前语音</button>}
          {blockedAudioUser && <button type="button" onClick={() => {
            try { rtc.current?.resumeRemoteAudioStream(blockedAudioUser); setBlockedAudioUser(''); }
            catch { setMessage('恢复数字人声音失败，请重试。'); }
          }}>播放数字人声音</button>}
          {message && <p role="status">{message}</p>}
        </div>}
        <button className="assistant-video-call__hangup" aria-label="挂断" onClick={hangUp}><Phone size={28} fill="currentColor" style={{ transform: 'rotate(135deg)' }} /></button>
      </>}
    </section>
      {phase !== 'idle' && captions.length > 0 && <div ref={captionBox} className="assistant-video-call__captions" aria-live="polite">
        {captions.map(caption => <p key={caption.id} className="assistant-video-call__caption" data-role={caption.role}
          aria-label={caption.role === 'user' ? '你说' : identityName + '说'}>
          <span className="assistant-video-call__speaker">{caption.role === 'user' ? '你' : identityName}</span>{caption.text}
        </p>)}
      </div>}
    {message && <p role="status" className="assistant-video-call__message">{message}</p>}
    {phase === 'connected' && <p role="status" className="assistant-video-call__progress"><span aria-hidden="true" />{muted ? '麦克风已静音' : speechStatus}</p>}
    <div className="assistant-video-call__controls">
      {phase !== 'connecting' && <div className="assistant-video-call__audio">
        <details className="assistant-video-call__devices">
        <summary>音频设置 <span>{microphoneGain}% · {microphones.find(device => device.deviceId === microphoneId)?.label || '系统默认麦克风'}</span></summary>
        <div className="assistant-video-call__mic-settings">
        <label htmlFor="assistant-call-mic-select">麦克风</label>
        <select id="assistant-call-mic-select" disabled={audioControlBusy || phase !== 'idle'} value={microphoneId} onChange={event => void selectMicrophone(event.target.value)}>
          <option value="">系统默认</option>
          {microphones.map((device, index) => <option key={`${device.deviceId}-${index}`} value={device.deviceId}>
            {device.label || `麦克风 ${index + 1}`}
          </option>)}
        </select>
        <label htmlFor="assistant-call-gain-select">麦克风增益</label>
        <select id="assistant-call-gain-select" value={microphoneGain} onChange={event => void selectMicrophoneGain(event.target.value)}>
          {microphoneGains.map(gain => <option key={gain} value={gain}>{gain}%</option>)}
        </select>
        {phase === 'idle' && <button type="button" onClick={() => void toggleMicrophoneTest()}>
          {microphoneTestActive ? '停止试音' : '试一下麦克风'}
        </button>}
        {microphoneGain > 100 && <small className="assistant-video-call__silence-hint">增益过高可能使声音失真，正常音量建议使用 100%。</small>}
        {(microphoneTestActive || phase === 'connected') && noiseStatus && <small>{noiseStatus}</small>}
        </div>
        </details>
        {(phase === 'connected' || microphoneTestActive) && <div className="assistant-video-call__mic-meter" data-phase={phase}>
          <div className="assistant-video-call__mic-level" role="meter" aria-label="麦克风"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={displayMicrophoneLevel(micLevel)}
            aria-valuetext={`${displayMicrophoneLevel(micLevel)}%`} data-raw-level={micLevel}>
            <span>{muted ? '已静音' : '输入音量'}</span>
            <span className="assistant-video-call__mic-level-track"><span style={{ width: `${displayMicrophoneLevel(micLevel)}%` }} /></span>
          </div>
        </div>}
        {phase === 'connected' && !muted && silenceHint && <small className="assistant-video-call__silence-hint">
          没有检测到麦克风声音，请检查系统输入音量，或换一个麦克风。
        </small>}
      </div>}
      <div className="assistant-video-call__actions">
        {phase !== 'connecting' && <label className="assistant-video-call__camera"><input type="checkbox" checked={previewCamera}
          onChange={event => setPreviewCamera(event.target.checked)} />显示自己的摄像头（仅本机）</label>}
        {phase === 'connected' && <button type="button" onClick={() => setShowPanel(false)}>返回清屏通话</button>}
        {phase !== 'idle' && blockedAudioUser && <button type="button" onClick={() => {
          setBlockedAudioUser('');
          try { rtc.current?.resumeRemoteAudioStream(blockedAudioUser); }
          catch { setMessage('恢复数字人声音失败，请重新接通。'); }
        }}>播放数字人声音</button>}
        {phase === 'connected' && <button type="button" onClick={() => void toggleMute()} disabled={audioControlBusy} aria-pressed={muted}>
          {muted ? <MicOff size={16} /> : <Mic size={16} />}{muted ? '取消静音' : '静音'}
        </button>}
        {phase === 'connected' && !muted && manualSend && <button type="button" onClick={() => capture.current?.flush()}>发送当前语音</button>}
        <button type="button" onClick={hangUp}>{phase === 'idle' && availability !== 'checking' ? '返回聊天' : '取消通话'}</button>
      </div>
    </div>
  </div>;
}
