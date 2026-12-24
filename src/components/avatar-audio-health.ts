// Local capture volume is not proof that RTP audio reached the network.
export function hasOutboundAudio(reports: unknown): boolean {
  return Array.isArray(reports) && reports.some(report =>
    Number.isFinite(report?.stats?.bytesSent) && report.stats.bytesSent > 0);
}

export function watchAudioUpload(
  signal: AbortSignal,
  fail: (message: string) => void,
  ready: () => void,
  timeoutMs = 15_000,
  monitoring?: { onHealth(healthy: boolean): void; isPaused?(): boolean },
) {
  let complete = false;
  let connected = false;
  let healthy = false;
  let previousBytes = 0;
  const health = (value: boolean) => {
    if (healthy === value) return;
    healthy = value;
    monitoring?.onHealth(value);
  };
  const dispose = () => { clearTimeout(timer); signal.removeEventListener('abort', dispose); };
  const expire = () => {
    if (signal.aborted) return;
    if (connected && monitoring) {
      if (monitoring.isPaused?.()) { timer = setTimeout(expire, timeoutMs); return; }
      health(false);
      return;
    }
    complete = true;
    dispose();
    if (!signal.aborted) fail('麦克风声音未能上传，通话已停止。请检查网络是否允许音视频连接后重试。');
  };
  let timer = setTimeout(expire, timeoutMs);
  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) dispose();
  return (reports: unknown) => {
    if (complete || signal.aborted || !hasOutboundAudio(reports)) return;
    const bytes = (reports as any[]).reduce((total: number, report: any) =>
      total + (Number.isFinite(report?.stats?.bytesSent) && report.stats.bytesSent > 0 ? report.stats.bytesSent : 0), 0);
    // A repeated nonzero counter is stale. A lower counter can mean the SDK
    // replaced its sender after a microphone change or an unmute.
    if (connected && bytes === previousBytes) return;
    previousBytes = bytes;
    clearTimeout(timer);
    if (!connected) { connected = true; ready(); }
    if (monitoring) {
      health(true);
      timer = setTimeout(expire, timeoutMs);
    } else { complete = true; dispose(); }
  };
}
