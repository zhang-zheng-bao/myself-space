import { useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';

type Model = { id: string; name: string; enabled: boolean; edits: boolean };
type Provider = { id: string; name: string; baseUrl: string; hasKey: boolean; enabled: boolean; models: Model[]; apiKey?: string };
const endpoint = '/api/admin/tools/wanchuang/images';
const input = 'w-full min-w-0 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100';
const button = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-emerald-600 disabled:opacity-50';
const check = 'flex items-center gap-2 text-xs text-zinc-200 accent-emerald-500';
const note = 'text-xs leading-5 text-zinc-400';
const modelId = /^[a-zA-Z0-9_@+:./-]{1,200}$/;

async function request<T>(suffix: string, options: RequestInit): Promise<T> {
  const response = await fetch(endpoint + suffix, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...options });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || '请求失败，请检查登录状态和服务配置');
  return result;
}

function base(value: string) { return value.trim().replace(/\/+$/, ''); }
function hasSavedKey(p: Provider, saved?: Provider) { return saved?.hasKey && base(saved.baseUrl) === base(p.baseUrl); }

function ProviderEditor({ provider: p, saved, update }: {
  provider: Provider; saved?: Provider; update: (next: Provider) => void;
}) {
  const [catalog, setCatalog] = useState<string[]>();
  const [query, setQuery] = useState('');
  const [manual, setManual] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const keySaved = hasSavedKey(p, saved);
  const assigned = new Set(p.models.map(m => m.id));
  const matching = catalog?.filter(id => id.toLowerCase().includes(query.trim().toLowerCase()));
  function patch(changes: Partial<Provider>) {
    if ('baseUrl' in changes || 'apiKey' in changes) { setCatalog(undefined); setError(''); }
    update({ ...p, ...changes });
  }
  function add(id: string) {
    if (!modelId.test(id)) return setError('模型 ID 只能包含字母、数字和 _ @ + : . / -，最多 200 个字符。');
    if (assigned.has(id)) return setError('此模型已在配置中。');
    if (assigned.size >= 200) return setError('每家供应商最多配置 200 个模型。');
    patch({ models: [...p.models, { id, name: id, enabled: false, edits: false }] });
    setError('');
    setManual('');
  }
  function changeModel(id: string, changes: Partial<Model>) {
    patch({ models: p.models.map(m => m.id === id ? { ...m, ...changes } : m) });
  }
  async function discover() {
    setCatalog(undefined); setLoading(true); setError(''); setQuery('');
    try {
      const body = { id: p.id, baseUrl: base(p.baseUrl), apiKey: p.apiKey?.trim() || undefined };
      const result = await request<{ models: string[] }>('/models', { method: 'POST', body: JSON.stringify(body) });
      setCatalog([...new Set(result.models)]);
    } catch (e) { setError(e instanceof Error ? e.message : '获取模型失败'); }
    finally { setLoading(false); }
  }
  return <fieldset disabled={loading} className="min-w-0 space-y-4 rounded-xl border border-zinc-800 p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-sm font-medium">供应商配置</strong>
      <label className={check}><input type="checkbox" checked={p.enabled} onChange={e => patch({ enabled: e.target.checked })} />启用供应商</label>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="space-y-1.5 text-sm"><span className="block">供应商名称</span>
        <input className={input} maxLength={100} value={p.name} placeholder="前台显示名称" onChange={e => patch({ name: e.target.value })} />
      </label>
      <label className="space-y-1.5 text-sm"><span className="block">OpenAI 兼容地址（Base URL）</span>
        <input className={input} type="url" maxLength={2048} autoComplete="off" spellCheck={false} value={p.baseUrl} placeholder="https://api.openai.com/v1" onChange={e => patch({ baseUrl: e.target.value, apiKey: '' })} />
      </label>
    </div>
    <p className={note}>填写公网 HTTPS 基础地址，通常以 /v1 结尾，不要附加 /models 或生成接口。更换地址后需重新填写密钥。</p>
    <div>
      <label className="space-y-1.5 text-sm"><span className="block">API Key · {keySaved ? '已配置' : '未配置'}</span>
        <input className={input} type="password" maxLength={8192} autoComplete="new-password" value={p.apiKey || ''} placeholder={keySaved ? '留空保留原密钥' : '输入供应商密钥'} onChange={e => patch({ apiKey: e.target.value })} />
      </label>
    </div>
    <div className="space-y-3 border-t border-zinc-800 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm font-medium">生图模型 · {assigned.size}</strong>
        <button type="button" className={button} disabled={!p.baseUrl.trim() || (!keySaved && !p.apiKey?.trim())} onClick={discover}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />{loading ? '获取中…' : '获取模型'}
        </button>
      </div>
      {matching && <div className="space-y-2 rounded-lg bg-zinc-950/60 p-3">
        <p className={note}>获取到 {catalog.length} 个模型，可能包含非生图模型。请仅添加支持图片生成的模型。</p>
        <input className={input} aria-label="筛选供应商模型" placeholder="按模型 ID 筛选" value={query} onChange={e => setQuery(e.target.value)} />
        <div className="max-h-52 overflow-y-auto">
          {!matching.length && <p className={note}>无匹配模型，可在下方手动添加。</p>}
          {matching.map(id => <div key={id} className="flex items-center justify-between gap-2 py-1 text-xs"><span className="break-all">{id}</span>
            <button type="button" className={`${button} shrink-0`} disabled={assigned.has(id)} onClick={() => add(id)}>{assigned.has(id) ? '已添加' : '添加'}</button>
          </div>)}
        </div>
      </div>}
      <div className="flex gap-2">
        <input className={input} aria-label="手动添加模型 ID" maxLength={200} placeholder="模型 ID，如 gpt-image-2" value={manual} onChange={e => setManual(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add(manual.trim()); } }} />
        <button type="button" className={`${button} shrink-0`} disabled={!manual.trim()} onClick={() => add(manual.trim())}>手动添加</button>
      </div>
      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
      <p className={note}>仅在模型支持 /images/edits 时开启参考图。新添加的模型默认不对前台开放。</p>
      <div className="max-h-96 space-y-2 overflow-auto">
        {p.models.map(m => <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 p-3" key={m.id}>
          <label className="min-w-0 flex-[1_1_12rem] space-y-1.5"><span className="block break-all text-xs text-zinc-400">{m.id}</span>
            <input className={input} maxLength={200} aria-label={`${m.id} 前台名称`} value={m.name} placeholder="前台名称" onChange={e => changeModel(m.id, { name: e.target.value })} />
          </label>
          <label className={check}><input type="checkbox" checked={m.enabled} onChange={e => changeModel(m.id, { enabled: e.target.checked })} />启用模型</label>
          <label className={check}><input type="checkbox" checked={m.edits} onChange={e => changeModel(m.id, { edits: e.target.checked })} />参考图</label>
          <button type="button" className={button} aria-label={`移除模型 ${m.id}`} onClick={() => patch({ models: p.models.filter(model => model.id !== m.id) })}><Trash2 size={14} /></button>
        </div>)}
      </div>
    </div>
  </fieldset>;
}

export default function WanchuangImagesAdmin() {
  const [saved, setSaved] = useState<Provider[]>();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [revision, setRevision] = useState(0);
  const [editorRevision, setEditorRevision] = useState(0);
  const current = providers.find(p => p.id === selected);
  const dirty = saved && JSON.stringify(providers) !== JSON.stringify(saved);
  useEffect(() => {
    const controller = new AbortController();
    setMessage('正在读取生图配置…'); setBusy(true);
    request<{ providers: Provider[] }>('', { signal: controller.signal }).then(({ providers }) => {
      if (controller.signal.aborted) return;
      setSaved(providers); setProviders(providers); setSelected(providers[0]?.id || ''); setMessage('');
    }).catch(e => { if (!controller.signal.aborted) setMessage(e.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [revision]);
  function change(next: Provider[]) { setProviders(next); setMessage(''); }
  function addProvider() {
    const id = crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    change([...providers, { id, name: '', baseUrl: '', hasKey: false, enabled: false, models: [] }]);
    setSelected(id);
  }
  function removeProvider() {
    if (!window.confirm('删除此供应商及其全部模型？保存生图配置后生效。')) return;
    const next = providers.filter(p => p.id !== selected);
    change(next); setSelected(next[0]?.id || '');
  }
  async function save() {
    const payload: Omit<Provider, 'hasKey'>[] = [];
    for (const p of providers) {
      const previous = saved.find(item => item.id === p.id);
      const key = p.apiKey?.trim();
      let error = '';
      if (!p.name.trim()) error = '请填写供应商名称。';
      else if (!/^https:\/\//i.test(p.baseUrl.trim())) error = '请填写 HTTPS 基础地址。';
      else if (!key && !hasSavedKey(p, previous) && (p.enabled || previous?.hasKey)) error = '启用供应商或更换地址时，请填写 API Key。';
      else if (p.models.some(m => !m.name.trim())) error = '请填写模型的前台名称。';
      if (error) { setSelected(p.id); setMessage(error); return; }
      payload.push({ id: p.id, name: p.name.trim(), baseUrl: base(p.baseUrl), enabled: p.enabled, apiKey: key || undefined, models: p.models.map(m => ({ ...m, name: m.name.trim() })) });
    }
    const active = payload.reduce((sum, p) => sum + (p.enabled ? p.models.filter(m => m.enabled).length : 0), 0);
    if (active && !window.confirm(`保存后将有 ${active} 个模型向前台开放，访客生成图片会使用供应商账户额度。确认保存？`)) return;
    setBusy(true); setMessage('正在保存…');
    try {
      const result = await request<{ providers: Provider[] }>('', { method: 'PUT', body: JSON.stringify({ providers: payload }) });
      setProviders(result.providers); setSaved(result.providers); setEditorRevision(n => n + 1); setMessage(`已保存，前台可用模型 ${active} 个。`);
    } catch (e) { setMessage(e instanceof Error ? e.message : '保存失败'); }
    finally { setBusy(false); }
  }
  return <div className="space-y-3 border-t border-zinc-800 p-4">
    {saved && <fieldset disabled={busy} className="min-w-0 space-y-3">
      <p className={note}>同时启用供应商和模型并保存后，访客即可使用该账户额度生成图片。请在供应商处设置消费上限。</p>
      <div className="flex flex-wrap gap-2">
        {current && <select className={`${input} flex-[1_1_12rem]`} aria-label="选择生图供应商" value={selected} onChange={e => setSelected(e.target.value)}>
          {providers.map((p, index) => <option key={p.id} value={p.id}>{p.name || `新供应商 ${index + 1}`} · {p.enabled ? '已启用' : '已停用'}</option>)}
        </select>}
        <button className={button} type="button" disabled={providers.length >= 20} onClick={addProvider}><Plus size={14} />添加供应商</button>
        {current && <button className={button} type="button" onClick={removeProvider}><Trash2 size={14} />删除供应商</button>}
      </div>
      {current && <div key={`${selected}:${editorRevision}`}><ProviderEditor provider={current} saved={saved.find(p => p.id === selected)} update={next => change(providers.map(p => p.id === selected ? next : p))} /></div>}
      {dirty && <div className="flex flex-wrap items-center justify-end gap-3">
        <span className={note}>有未保存的更改</span>
        <button type="button" className={button} onClick={() => { change(saved); setSelected(saved[0]?.id || ''); setEditorRevision(n => n + 1); }}>撤销全部更改</button>
        <button type="button" className="adm-save-button" onClick={save}>保存生图配置</button>
      </div>}
    </fieldset>}
    {message && <p className="text-sm text-zinc-200" role="status">{message}</p>}
    {!busy && !saved && <button type="button" className={button} onClick={() => setRevision(n => n + 1)}>重新读取</button>}
  </div>;
}
