import { useEffect, useState } from 'react';

type Call = { id: string; started: number; ended?: number; bytes: number; complete?: boolean;
  lines: { at: number; role: string; text: string }[] };

export function VisitorCalls({ visitor, refresh }: { visitor: string; refresh: number }) {
  const [calls, setCalls] = useState<Call[]>([]);
  const [error, setError] = useState('');
  const base = '/api/admin/analytics/visitors/' + encodeURIComponent(visitor) + '/calls';
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetch(base, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const list = await response.json();
      if (!controller.signal.aborted) setCalls(list);
    }).catch(() => { if (!controller.signal.aborted) setError('通话记录读取失败'); });
    return () => controller.abort();
  }, [base, refresh]);
  return <section aria-label="数字人通话记录" className="space-y-2 text-xs text-zinc-300">
    {error && <p role="alert">{error}</p>}
    {calls.map(call => <details key={call.id} className="rounded border border-zinc-800 p-3">
      <summary className="cursor-pointer">数字人通话 · {new Date(call.started).toLocaleString()} · {call.ended ? Math.round((call.ended - call.started) / 1000) + ' 秒' : '结束时间未记录'}</summary>
      {call.bytes > 0 && <video className="my-3 max-h-72 w-full" controls preload="none" src={base + '/' + call.id + '/video'} />}
      {!call.complete && <p>录像尚未完整保存</p>}
      {call.lines.map((line, i) => <p key={i} className="my-1"><b>{line.role === 'user' ? '访客' : '数字人'}</b>　{line.text}</p>)}
      {!call.lines.length && <p>没有收到对话文字</p>}
    </details>)}
  </section>;
}
