import { useEffect, useState } from 'react';
import type { AvatarCallSettings } from '../../server/avatar-call';

type Config = AvatarCallSettings & { configured: boolean; rtcConfigured: boolean; minimaxConfigured: boolean };
type VoiceOption = { voice: string; provider: string; shared: boolean };
type AvatarOption = { id: string; name: string; imageUrl: string; status: string; createdAt: string };
const route = '/api/admin/assistant/call';
const input = 'mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100';
const button = 'rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-100 hover:bg-zinc-800 disabled:opacity-50';
async function request(path: string, init?: RequestInit) {
  const response = await fetch(route + path, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败，请稍后再试。');
  return data;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function MiniMaxVoicePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  type Catalog = { configured: boolean; models: { id: string; name: string; type: string }[] };
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function read(sync: boolean): Promise<Catalog> {
      const response = await fetch('/api/admin/tools/wanchuang/voices' + (sync ? '/refresh' : ''), {
        method: sync ? 'POST' : 'GET', signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '读取音色失败');
      return data;
    }
    async function load() {
      setLoading(true);
      setError('');
      try {
        let result = await read(refresh > 0);
        if (!refresh && result.configured && !result.models.length) result = await read(true);
        if (!controller.signal.aborted) setCatalog(result);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取音色失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [refresh]);
  const voices = catalog?.models ?? [];
  const types: Record<string, string> = { system: '系统', clone: '克隆', generated: '设计' };
  return <div>
    <label>MiniMax 音色<select className={input} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">请选择音色</option>
      {value && !voices.some(voice => voice.id === value) && <option value={value}>{value}</option>}
      {voices.map(voice => <option key={voice.id} value={voice.id}>{voice.name || voice.id}{types[voice.type] && ' · ' + types[voice.type]}</option>)}
    </select></label>
    <button className={button + ' mt-2'} type="button" disabled={loading} onClick={() => setRefresh(count => count + 1)}>{loading ? '正在读取音色…' : '刷新账号音色'}</button>
    <p role="status" className="text-xs text-zinc-400">{error || (!loading && !voices.length && (catalog?.configured ? '账号音色列表为空。' : '请在「语音生成」配置共享密钥以读取账号音色。'))}</p>
    <details className="mt-2 text-xs text-zinc-400"><summary className="cursor-pointer">查看或手动填写音色 ID</summary>
      <label>音色 ID<input className={input} maxLength={256} value={value} onChange={e => onChange(e.target.value)} /></label>
    </details>
  </div>;
}

function DifyAgentSettings() {
  type Agent = 'shiba' | 'custom';
  type State = { agent: Agent; shibaConfigured: boolean; customConfigured: boolean };
  const [saved, setSaved] = useState<State | null>(null);
  const [agent, setAgent] = useState<Agent>('shiba');
  const [key, setKey] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request('/dify', { signal: controller.signal }).then(data => {
      setSaved(data); setAgent(data.agent);
    }).catch(() => { if (!controller.signal.aborted) setResult('读取 Agent 设置失败，请刷新重试。'); });
    return () => controller.abort();
  }, []);
  const dirty = saved?.agent !== agent || Boolean(key.trim());
  async function submit(test: boolean) {
    setBusy(true); setResult('');
    try {
      if (test) setResult((await request('/dify/test', json('POST', { query }))).answer);
      else {
        setSaved(await request('/dify', json('PUT', { agent, apiKey: key.trim() })));
        setKey(''); setResult('Agent 设置已保存。');
      }
    } catch (error) { setResult(error instanceof Error ? error.message : '操作失败。'); }
    finally { setBusy(false); }
  }
  return <details className="mt-4 rounded-xl border border-zinc-700">
    <summary className="cursor-pointer px-4 py-3 text-sm font-medium">通话使用的 Dify Agent{saved && ' · ' + (saved.agent === 'shiba' ? '小柴' : '自定义应用')}</summary>
    <fieldset disabled={!saved || busy} className="grid gap-3 p-4 text-sm">
      <label>选择 Agent<select className={input} value={agent} onChange={e => { setAgent(e.target.value as Agent); setKey(''); setResult(''); }}>
        <option value="shiba">小柴（默认）</option><option value="custom">自定义 Dify 应用</option>
      </select></label>
      {agent === 'custom' ? <label>同一 Dify 服务上的应用 API Key<input className={input} type="password" autoComplete="new-password" maxLength={300} value={key}
        onChange={e => setKey(e.target.value)} placeholder={saved?.customConfigured ? '已配置，留空保留' : '填写应用 API Key'} /></label>
        : <p>复用小柴的服务端密钥{saved && (saved.shibaConfigured ? '（已配置）' : '（未配置）')}。</p>}
      {dirty && saved && <button className={button} type="button" onClick={() => void submit(false)}>保存 Agent</button>}
      <label>单轮文字试答<input className={input} value={query} maxLength={2000} onChange={e => { setQuery(e.target.value); setResult(''); }} /></label>
      <button className={button} type="button" disabled={dirty || !query.trim() || !(agent === 'shiba' ? saved?.shibaConfigured : saved?.customConfigured)} onClick={() => void submit(true)}>发送测试问题</button>
      <p className="text-xs text-zinc-400">此模式由所选 Dify 应用管理人设和知识库。</p>
    </fieldset>
    {(busy || result) && <p role="status" className="whitespace-pre-wrap px-4 pb-4 text-sm">{busy ? '处理中…' : result}</p>}
  </details>;
}

export type VoiceUploadProps = { uploadFile: (file: File, onUrl: (url: string) => void) => Promise<boolean> };

export default function AvatarCallSettingsAdmin({ uploadFile }: VoiceUploadProps) {
  const [config, setConfig] = useState<Config | null>(null);
  const [baseline, setBaseline] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [rtcAppKey, setRtcAppKey] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [avatars, setAvatars] = useState<AvatarOption[]>([]);
  const [audioUrl, setAudioUrl] = useState('');
  const [voiceName, setVoiceName] = useState('');
  const [transcript, setTranscript] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    request('/settings', { signal: controller.signal })
      .then(data => { setConfig(data); setBaseline(JSON.stringify(data)); })
      .catch(error => { if (!controller.signal.aborted) setStatus(error.message); });
    return () => controller.abort();
  }, []);
  const update = <K extends keyof Config>(key: K, value: Config[K]) => setConfig(previous => previous && ({ ...previous, [key]: value }));
  async function perform(operation: () => Promise<void>) {
    setBusy(true); setStatus('');
    try { await operation(); }
    catch (error) { setStatus(error instanceof Error ? error.message : '操作失败，请重试。'); }
    finally { setBusy(false); }
  }
  const dirty = Boolean(apiKey || rtcAppKey) || JSON.stringify(config) !== baseline;
  const component = config?.speechMode === 'minimax';
  const agentMode = component || config?.speechMode === 'agent';
  const nativeMode = (config?.speechMode ?? 'native') === 'native';
  const provider = config?.model === 'vidu-s1' ? 'qwen_omni' : config?.voiceProvider;
  const compatibleVoices = voices.filter(voice => voice.provider === provider);
  const group = 'rounded-xl border border-zinc-700 bg-zinc-950/40';
  const title = 'cursor-pointer rounded-xl px-4 py-3 text-sm font-medium';
  const fields = 'grid gap-4 border-t border-zinc-800 p-4 sm:grid-cols-2';
  return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100">
    <h2 className="text-lg font-semibold">数字人通话 · 应用配置</h2>
    <p className="mt-2 text-sm leading-6 text-zinc-400">启用后，管理员可在官网的小柴窗口发起通话。设置在下一通生效。</p>
    {status && <p role="status" className="adm-note my-4 text-sm leading-6">{status}</p>}
    {!config && !status && <p className="mt-4 text-sm text-zinc-400">正在读取配置…</p>}
    {config && <form className="mt-5" onInvalidCapture={event => {
      const panel = (event.target as HTMLElement).closest('details'); if (panel) panel.open = true;
    }} onSubmit={event => {
      event.preventDefault();
      void perform(async () => {
        const data = await request('/settings', json('PUT', { ...config, apiKey, rtcAppKey }));
        setConfig(data); setBaseline(JSON.stringify(data)); if (apiKey) { setVoices([]); setAvatars([]); } setApiKey(''); setRtcAppKey(''); setStatus('已保存。');
      });
    }}>
      <fieldset disabled={busy} className="space-y-3 disabled:opacity-60">
        <div className={`${group} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={config.enabled} onChange={e => update('enabled', e.target.checked)} />启用数字人通话（管理员预览）</label>
          <span className="flex flex-wrap gap-3 text-xs">{([
            ['API Key', config.configured || Boolean(apiKey)],
            ...(agentMode ? [] : [['人设', Boolean(config.persona.trim())] as const]),
            ['形象', Boolean(config.avatarId.trim() || config.imageUrl.trim())],
          ] as const).map(([name, ok]) => <span key={name} className={ok ? 'text-emerald-400' : 'text-amber-400'}>{ok ? '已填' : '未填'} {name}</span>)}</span>
        </div>
        <label className={`${group} block px-4 py-3 text-sm font-medium`}>通话语音版本
          <select className={input} value={config.speechMode ?? 'native'} onChange={e => {
            const speechMode = e.target.value as Config['speechMode'];
            const voiceProvider = speechMode === 'agent' ? 'doubao' : 'qwen_omni';
            setConfig({ ...config, speechMode, ...(speechMode === 'native' || speechMode === 'minimax' ? {} : {
              model: 'vidu-s2', voiceProvider, voice: config.voiceProvider === voiceProvider ? config.voice : '',
            }) });
          }}>
            <option value="native">Vidu 原生通话</option>
            <option value="agent">Dify Agent 回答 · Vidu 豆包音色播报</option>
            <option value="minimax">Dify Agent 回答 · MiniMax 音色 · VIDU 组件版</option>
            <option value="legacy">旧版独立转写（优先使用后台讯飞）</option>
          </select>
          <span className="mt-2 block text-xs text-zinc-400">{component ? '使用后台转写和 MiniMax 音色，由 VIDU 驱动形象，通过阿里云 RTC 传输画面与声音。' : agentMode ? '由 Dify 生成回答，使用 VIDU 账号下的豆包音色。' : nativeMode ? '由 VIDU 接收语音并生成回答。' : '独立转写后交给 VIDU 回答，使用 S2 和 Qwen Omni。'}</span>
        </label>
        {agentMode && <DifyAgentSettings />}
        {component && <details open className={group}>
          <summary className={title}>MiniMax 语音合成</summary>
          <div className={fields}>
            <p className="sm:col-span-2 text-sm">{config.minimaxConfigured ? 'MiniMax 密钥已配置' : '请在应用管理的「语音生成」中配置 MiniMax API Key'}</p>
            <label>合成模型<select className={input} value={config.minimaxModel} onChange={e => update('minimaxModel', e.target.value)}><option>speech-2.8-turbo</option><option>speech-2.8-hd</option></select></label>
            <MiniMaxVoicePicker value={config.minimaxVoice ?? ''} onChange={id => update('minimaxVoice', id)} />
          </div>
        </details>}
        {component && <details open className={group}>
          <summary className={title}>阿里云 RTC</summary>
          <div className={fields}>
            <label>阿里云 RTC App ID<input className={input} maxLength={128} value={config.rtcAppId ?? ''} onChange={e => update('rtcAppId', e.target.value)} /></label>
            <label>阿里云 RTC App Key<input className={input} type="password" autoComplete="new-password" value={rtcAppKey} onChange={e => setRtcAppKey(e.target.value)} placeholder={config.rtcConfigured ? '已配置，留空保留' : '填写 RTC 应用密钥'} /></label>
          </div>
        </details>}
        <details className={group}>
          <summary className={title}>服务凭证与通话设置 · {config.enabled ? '已启用' : '未启用'}</summary>
          <div className={fields}>
            <label className="sm:col-span-2 text-sm">VIDU API Key · {config.configured ? '已配置' : '未配置'}
              <input type="password" autoComplete="new-password" className={input} value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="留空保留原值" />
            </label>
            {nativeMode && <label className="text-sm">通话模型<select className={input} value={config.model} onChange={e => setConfig({ ...config, model: e.target.value as Config['model'], ...(e.target.value === 'vidu-s1' && config.voiceProvider !== 'qwen_omni' ? { voiceProvider: 'qwen_omni', voice: '' } : {}) })}><option value="vidu-s2">S2</option><option value="vidu-s1">S1</option></select></label>}
            <label className="text-sm">无输入挂断（秒）<input type="number" min={10} max={Math.min(300, config.maxSeconds)} required className={input} value={config.idleSeconds} onChange={e => update('idleSeconds', Number(e.target.value))} /></label>
            <label className="text-sm">单通上限（秒）<input type="number" min={Math.max(30, config.idleSeconds)} max={600} required className={input} value={config.maxSeconds} onChange={e => update('maxSeconds', Number(e.target.value))} /></label>
            {nativeMode && <label className="text-sm">打断方式<select className={input} value={config.interruption} onChange={e => update('interruption', e.target.value as Config['interruption'])}><option value="semantic">开口打断</option><option value="server">过滤附和与背景音</option></select></label>}
            {nativeMode && <label className="text-sm">判定停顿（毫秒）<input type="number" min={200} max={1500} required className={input} value={config.silenceMs} onChange={e => update('silenceMs', Number(e.target.value))} /></label>}
          </div>
        </details>
        <details className={group}>
          <summary className={title}>{agentMode ? 'Agent 开场问候' : '人设与话术 · ' + (config.persona ? '已填写' : '未填写')}</summary>
          <div className={fields}>
            {!agentMode && <><label className="sm:col-span-2 text-sm">系统提示词<textarea rows={7} maxLength={8000} className={input} value={config.persona} onChange={e => update('persona', e.target.value)} /></label>
            <label className="sm:col-span-2 text-sm">导入原人设 TXT
              <input type="file" className={input} accept=".txt,text/plain" onChange={async e => {
                const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
                if (!file) return;
                try {
                  if (file.size > 32_000) throw new Error('人设文件过长。');
                  const text = (await file.text()).trim();
                  if (text.length > 8000) throw new Error('系统提示词最多 8000 字符。');
                  update('persona', text);
                  setStatus('已导入人设，请保存。');
                } catch (error) { setStatus(error instanceof Error ? error.message : '无法读取人设文件。'); }
              }} />
            </label></>}
            <label className="text-sm">{agentMode ? '开场问候要求（留空时由 Agent 自由生成）' : '开场白'}<textarea rows={2} maxLength={1000} className={input} value={config.greeting} onChange={e => update('greeting', e.target.value)} /></label>
            {!agentMode && <><label className="text-sm">表达创意度<input type="number" min={0} max={1.5} step={.05} required className={input} value={config.temperature} onChange={e => update('temperature', Number(e.target.value))} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={config.personaEnhance} onChange={e => update('personaEnhance', e.target.checked)} />启用人设扩写</label></>}
          </div>
        </details>
        <details className={group}>
          <summary className={title}>{component ? 'VIDU 形象与字幕' : '形象与声音 · ' + (config.voice || '默认音色')}</summary>
          <div className={fields}>
            <div className="sm:col-span-2 flex items-end gap-2">
              <label className="min-w-0 flex-1 text-sm">原云端形象 ID<input maxLength={160} className={input} value={config.avatarId} placeholder="点右侧按钮从账号里选" onChange={e => update('avatarId', e.target.value)} /></label>
              <button className={`${button} shrink-0`} type="button" disabled={!config.configured} onClick={() => void perform(async () => {
                const data = await request('/avatars');
                setAvatars(data.avatars);
                setStatus(data.avatars.length ? `已读取 ${data.avatars.length} 个形象，点击即可选用，记得保存。` : '当前账号没有形象。');
              })}>读取账号形象</button>
            </div>
            {avatars.length > 0 && <div className="sm:col-span-2">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {avatars.map(avatar => {
                  const name = avatar.name || `形象 ${avatar.id.slice(-4)}`;
                  const selected = config.avatarId === avatar.id;
                  return <button key={avatar.id} type="button" aria-pressed={selected} onClick={() => update('avatarId', avatar.id)}
                    className={`overflow-hidden rounded-lg border bg-zinc-950 text-left transition hover:bg-zinc-900 ${selected ? 'border-emerald-500 ring-1 ring-emerald-500' : 'border-zinc-700'}`}>
                    {avatar.imageUrl && <img className="h-32 w-full object-cover" src={avatar.imageUrl} alt={name} loading="lazy" referrerPolicy="no-referrer" />}
                    <span className="block p-3">
                      <span className="block text-sm text-zinc-100">{name}</span>
                      <span className="mt-1 block text-xs text-zinc-400">{avatar.status}</span>
                      <span className="mt-1 block font-mono text-xs text-zinc-500">{avatar.id}</span>
                    </span>
                  </button>;
                })}
              </div>
            </div>}
            <label className="sm:col-span-2 text-sm">形象图片 HTTPS 链接<input type="url" maxLength={2048} className={input} value={config.imageUrl} placeholder="未填形象 ID 时使用" onChange={e => update('imageUrl', e.target.value)} /></label>
            {!component && <><div className="flex items-end gap-2">
              <label className="min-w-0 flex-1 text-sm">VIDU 音色名<input maxLength={128} className={input} list="assistant-avatar-voices" value={config.voice} onChange={e => update('voice', e.target.value)} /></label>
              <button className={`${button} shrink-0`} type="button" disabled={!config.configured} onClick={() => void perform(async () => {
              const data = await request('/voices');
              setVoices(data.voices);
              const clones = data.voices.filter((voice: VoiceOption) => voice.provider === provider && !voice.shared).length;
              const shared = data.voices.filter((voice: VoiceOption) => voice.provider === provider && voice.shared).length;
              setStatus(clones + shared ? `当前服务可用 ${clones + shared} 个音色（克隆 ${clones} 个，公共 ${shared} 个），可在音色名中选择。` : '当前 VIDU 音色服务没有列出可用音色。');
            })}>读取已有音色</button>
            </div>
            {nativeMode && config.model === 'vidu-s2' && <label className="text-sm">原音色所属服务<select className={input} value={config.voiceProvider} onChange={e => setConfig({ ...config, voiceProvider: e.target.value as Config['voiceProvider'], voice: '' })}><option value="qwen_omni">Qwen Omni（默认）</option><option value="doubao">豆包</option></select></label>}
            <datalist id="assistant-avatar-voices">{compatibleVoices.map(voice => <option key={voice.voice} value={voice.voice} label={`${voice.shared ? '公共' : '克隆'} · ${voice.provider}`} />)}</datalist></>}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={config.captions} onChange={e => update('captions', e.target.checked)} />通话时显示双方字幕</label>
            {!component && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={config.idleAction} onChange={e => update('idleAction', e.target.checked)} />待机时播放自然动作</label>}
          </div>
        </details>
        {!component && <details className={group}>
          <summary className={title}>音色克隆</summary>
          <div className={fields}>
            <p className="sm:col-span-2 text-sm text-zinc-400">使用有授权的参考音频。已有音色可直接选择，无需重复克隆。</p>
            <label className="sm:col-span-2 text-sm">上传本地参考音频<input className={input} type="file" accept="audio/*,.wav,.mp3,.m4a" onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              setAudioUrl('');
              void perform(async () => {
                if (!file.size) throw new Error('参考音频为空，请重新选择。');
                let uploadedUrl = '';
                const uploaded = await uploadFile(file, url => { uploadedUrl = url; });
                if (!uploaded || !uploadedUrl) throw new Error('参考音频上传失败，请查看上传提示后重试。');
                const address = new URL(uploadedUrl, window.location.origin);
                if (address.protocol !== 'https:') throw new Error('文件已上传，请在下方填写 VIDU 可访问的公网 HTTPS 链接。');
                setAudioUrl(address.href);
                setStatus('上传已完成。请核对下方 HTTPS 链接后克隆音色。');
              });
            }} /></label>
            <label className="text-sm">参考音频 HTTPS 链接<input className={input} value={audioUrl} onChange={e => setAudioUrl(e.target.value)} placeholder="推荐 10–20 秒清晰人声" /></label>
            <label className="text-sm">新音色名<input className={input} maxLength={64} value={voiceName} onChange={e => setVoiceName(e.target.value)} placeholder="字母、数字、下划线" /></label>
            <label className="sm:col-span-2 text-sm">参考音频原文（可选）<textarea className={input} rows={2} maxLength={4096} value={transcript} onChange={e => setTranscript(e.target.value)} /></label>
            <div><button className={button} type="button" disabled={!config.configured || !audioUrl.trim() || !voiceName.trim()} onClick={() => void perform(async () => {
              const provider = config.model === 'vidu-s1' ? 'qwen_omni' : config.voiceProvider;
              const result = await request('/voices', json('POST', { audioUrl: audioUrl.trim(), name: voiceName.trim(), transcript, voiceProvider: provider }));
              setVoices(previous => [...previous.filter(voice => voice.voice !== result.voice), { voice: result.voice, provider, shared: false }]); update('voice', result.voice);
              setAudioUrl(''); setVoiceName(''); setTranscript(''); setStatus('音色已克隆并选中，请保存通话设置。');
            })}>克隆音色（可能消耗额度）</button></div>
          </div>
        </details>}
        {dirty && <div className="flex justify-end"><button className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white" type="submit">{busy ? '处理中…' : '保存配置'}</button></div>}
      </fieldset>
    </form>}
  </section>;
}
