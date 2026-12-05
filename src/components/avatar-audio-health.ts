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
) {
  let complete = false;
  const dispose = () => { clearTimeout(timer); signal.removeEventListener('abort', dispose); };
  const timer = setTimeout(() => {
    complete = true;
    dispose();
    if (!signal.aborted) fail('麦克风声音未能上传，通话已停止。请检查网络是否允许音视频连接后重试。');
  }, timeoutMs);
  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) dispose();
  return (reports: unknown) => {
    if (complete || signal.aborted || !hasOutboundAudio(reports)) return;
    complete = true;
    dispose();
    ready();
  };
}
