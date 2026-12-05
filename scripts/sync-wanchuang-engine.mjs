// Explicit source synchronization; never depends on a desktop checkout at runtime.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const source = path.resolve(process.argv[2] || '../WanChuangCore/main.js');
const input = fs.readFileSync(source, 'utf8').replace(/\r\n/g,'\n');
const ast = ts.createSourceFile(source, input, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const replacements = {
  normalizeCookieInput: `function normalizeCookieInput(raw, forcedPlatform = '') { return require('./platform-cookies.cjs').normalizeCookieInput(raw, forcedPlatform); }`,
  defaultOutput: `function defaultOutput() { return path.join(root, 'outputs'); }`,
  decryptCookieHeader: `function decryptCookieHeader(platform = 'douyin') { const raw = readConfig().secrets[platform + 'Cookie']; if(!raw)return ''; try{return normalizeCookieInput(raw, platform).header;}catch{throw new Error(platformConfig(platform).label+' Cookie 格式无法识别，请管理员在后台检查该平台配置');} }`,
  decryptSpeechCredentials: `function decryptSpeechCredentials() { const c = readConfig(); return c.iflytekAppId && c.secrets.iflytekApiKey && c.secrets.iflytekApiSecret ? { appId:c.iflytekAppId, apiKey:c.secrets.iflytekApiKey, apiSecret:c.secrets.iflytekApiSecret } : null; }`,
  decryptMinimaxCredentials: `function decryptMinimaxCredentials() { const apiKey = readConfig().secrets.minimaxApiKey; return apiKey ? {apiKey} : null; }`,
  persistSettings: `function persistSettings() { fs.mkdirSync(root,{recursive:true}); fs.writeFileSync(configPath(), JSON.stringify({minimaxVoiceModels:settings.minimaxVoiceModels,minimaxVoiceFavorites:settings.minimaxVoiceFavorites,minimaxHiddenVoices:settings.minimaxHiddenVoices})); }`,
  ytDlpPath: `function ytDlpPath() { return binaries.ytDlp; }`,
  ffmpegPath: `function ffmpegPath() { return binaries.ffmpeg; }`,
  browserPath: `function browserPath() { return binaries.browser; }`,
  streamDownload: `async function streamDownload(url, destination, job, headers = {}) {
    const controller = new AbortController();
    running.set(job.id, {cancel:()=>controller.abort()});
    const temp = destination + '.part';
    fs.mkdirSync(path.dirname(destination), {recursive:true});
    try {
      const response = await fetch(url, {headers, signal:AbortSignal.any([controller.signal,AbortSignal.timeout(300000)])});
      if(!response.ok || !response.body) throw new Error('下载失败：HTTP ' + response.status);
      const total = Number(response.headers.get('content-length') || 0);
      if(total > 300*1024*1024) throw new Error('单个文件超过 300MB');
      let received = 0;
      const {Readable,Transform} = require('node:stream');
      const meter = new Transform({transform(chunk,encoding,done) {
        received += chunk.length;
        if(received > 300*1024*1024) {done(new Error('单个文件超过 300MB'));return;}
        if(total) updateJob(job,{progress:Math.min(99,Math.round(received/total*100))});
        done(null,chunk);
      }});
      await require('node:stream/promises').pipeline(Readable.fromWeb(response.body),meter,fs.createWriteStream(temp),{signal:controller.signal});
      fs.renameSync(temp,destination);return destination;
    } catch(error) {controller.abort();fs.rmSync(temp,{force:true});throw error;}
  }`,
};
const excluded = new Set(['createWindow','authorizeCookiesInBrowser','captureAuthorizedCookies']);
const channels = new Set(['state:get','minimax:refresh','minimax:favorites','minimax:visibility','minimax:generate','minimax:clone','voice-history:audio','media:parse','jobs:add','jobs:cancel','jobs:retry','jobs:clear-finished','history:remove']);
const parts = [];
for (const node of ast.statements) {
  const code = node.getText(ast);
  if (ts.isFunctionDeclaration(node)) {
    const name = node.name.text;
    if (!excluded.has(name)) parts.push(replacements[name] || code);
  } else if (ts.isVariableStatement(node)) {
    if (!code.includes("require('electron')") && !code.includes("require('playwright-core')") && !code.includes("require('child_process')")) parts.push(code);
  } else if (code.startsWith('ipcMain.handle(')) {
    const channel = node.expression.arguments[0].text;
    if (channels.has(channel)) parts.push(code);
  }
}
let body = parts.join('\n\n').replace('let mainWindow;', 'let mainWindow = {webContents:{send:(name,data)=>onEvent?.(name,data)}};');
body=body.replace('    configured,\n    models,','    configured,\n    cloneEnabled: readConfig().voiceCloneEnabled !== false,\n    models,');
// Keep the source's continuous recognition call.  The portable engine below
// replaces its endpoint/signature with the realtime-transcription LLM protocol.
body = body.replace('if (job.cancelRequested) cancelPipeline();','cancelPipeline();')
  .replaceAll("status: '连续流式识别'", "status: '语音识别中'");
// The desktop source targets the legacy standard realtime service. The web
// runtime uses the realtime-transcription LLM endpoint so its existing three
// credentials work once that product is enabled in the console.
body = body.replace(/function iflytekRealtimeWebSocketUrl\(credentials\) \{[\s\S]*?\n\}/, `function iflytekRealtimeWebSocketUrl(credentials) {
  const shanghaiNow = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const utc = shanghaiNow.toISOString().replace(/\\.\\d{3}Z$/, '+0800');
  const request = {accessKeyId:credentials.apiKey,appId:credentials.appId,audio_encode:'pcm_s16le',lang:'autodialect',samplerate:'16000',utc,uuid:crypto.randomUUID().replace(/-/g,'')};
  const query = Object.keys(request).sort().map((key) => \`\${encodeURIComponent(key)}=\${encodeURIComponent(request[key])}\`).join('&');
  const base = query;
  const signature = crypto.createHmac('sha1', credentials.apiSecret).update(base).digest('base64');
  return \`wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1?\${query}&signature=\${encodeURIComponent(signature)}\`;
}`);
body = body
  .replace('let started = false;\n    let sentEnd = false;', "let started = false;\n    let sessionId = '';\n    let sentEnd = false;")
  .replace("    const task = { cancel: () => socket.close() };", "    startedPromise.catch(() => {});\n    const task = { cancel: () => socket.close() };")
  .replace("new Error('无法连接讯飞实时语音转写服务')", "new Error('无法连接实时语音转写服务')")
  .replace("new Error('讯飞实时语音转写连接提前关闭')", "new Error('实时语音转写连接提前关闭')")
  .replace("if (payload.action === 'error' || String(payload.code) !== '0') {\n        const suffix = String(payload.code) === '10110'\n          ? '；请在讯飞控制台开通“实时语音转写”并确认授权路数'\n          : '';\n        return fail(new Error(`讯飞实时转写失败：${payload.desc || payload.code}${suffix}`));\n      }", "const code = payload.code ?? payload.data?.code;\n      if (payload.action === 'error' || (code !== undefined && String(code) !== '0')) {\n        return fail(new Error(`实时语音转写失败：${payload.desc || payload.message || payload.data?.desc || code}`));\n      }")
  .replace("if (payload.action === 'started') {\n        started = true;", "if (payload.action === 'started' || (payload.msg_type === 'action' && payload.data?.sessionId) || payload.msg_type === 'started' || payload.res_type === 'started') {\n        started = true;\n        sessionId = String(payload.sid || payload.sessionId || payload.data?.sessionId || '');")
  .replace("if (payload.action !== 'result' || !payload.data) return;", "if (payload.action !== 'result' && payload.msg_type !== 'result' && payload.res_type !== 'asr') return;\n      if (!payload.data) return;")
  .replace("const result = JSON.parse(payload.data);", "const result = typeof payload.data === 'string' ? JSON.parse(payload.data) : payload.data;")
  .replace("socket.send(Buffer.from('{\"end\": true}'));", "socket.send(JSON.stringify(sessionId ? { end: true, sessionId } : { end: true }));")
  .replace("new Error('讯飞实时语音转写连接超时')", "new Error('实时语音转写连接超时')");
body = body.replace("socket.onerror = () => fail(new Error('无法连接实时语音转写服务'));", "socket.onerror = (error) => fail(new Error(`无法连接实时语音转写服务：${error?.message || '网络或服务授权异常'}`));\n    socket.on('unexpected-response', (_request, response) => { const status = response?.statusCode ? `HTTP ${response.statusCode}` : 'HTTP 握手被拒绝'; response?.resume?.(); fail(new Error(`实时语音转写服务拒绝连接：${status}。请确认已开通实时转写大模型服务，并使用该服务绑定的凭据。`)); });");
body = body
  .replace("const cleanup = () => unregisterTask?.();", "let connectTimer, finishTimer;\n    const cleanup = () => { clearTimeout(connectTimer); clearTimeout(finishTimer); unregisterTask?.(); };")
  .replace('      cleanup();\n      startedReject(error);', '      cleanup();\n      pcmStream.destroy?.();\n      startedReject(error);')
  .replace('      cleanup();\n      resolve(orderedSegments());', '      cleanup();\n      try { socket.close(); } catch {}\n      resolve(orderedSegments());')
  .replace("if (!st?.rt || String(st.type) !== '0') return;", "if (!st?.rt || String(st.type) !== '0') { if (result.ls === true && sentEnd) succeed(); return; }")
  .replace('        options.onResult?.(orderedSegments());', '        options.onResult?.(orderedSegments());\n        if (result.ls === true && sentEnd) succeed();')
  .replace('        if (!text) return;', '        if (!text) { if (result.ls === true && sentEnd) succeed(); return; }')
  .replace('        let sent = 0;\n        for await', '        let sent = 0;\n        let audioStartedAt = 0;\n        for await')
  .replace('          while (carry.length >= 1280) {', '          while (carry.length >= 1280) {\n            if (settled) return;\n            if (!audioStartedAt) audioStartedAt = Date.now();\n            await sleep(Math.max(0, audioStartedAt + sent / SPEECH_BYTES_PER_SECOND * 1000 - Date.now()));')
  .replace('            await sleep(40);\n          }', '          }')
  .replace('        if (carry.length) {', '        if (carry.length) {\n          if (settled) return;')
  .replace('        setTimeout(() => {\n          if (!settled) succeed();\n          try { socket.close(); } catch {}\n        }, 15000);', "        finishTimer = setTimeout(() => fail(new Error('音频已发送，但服务未确认最终结果，请重试；已识别文稿已保留')), 30000);")
  .replace('    setTimeout(() => {\n      if (!settled && !started)', '    connectTimer = setTimeout(() => {\n      if (!settled && !started)')
  .replace("liveSegments.map((segment) => segment.text).join('\\n')", "require('./transcript-format.cjs').formatTranscript(liveSegments)")
  .replace("segments.map((segment) => segment.text).join('\\n')", "require('./transcript-format.cjs').formatTranscript(segments)");
body = body.replace("path.join(os.tmpdir(), `clipharbor-${id}.cookies.txt`)", "path.join(root, `clipharbor-${id}.cookies.txt`)")
  .replace("fs.writeFileSync(cookieFile, lines.join(os.EOL));", "fs.writeFileSync(cookieFile, lines.join(os.EOL), {mode:0o600});")
  .replace("const settled = await Promise.allSettled(urls.map(probeMedia));", "const settled = []; for (const url of urls) { try { settled.push({status:'fulfilled',value:await probeMedia(url)}); } catch(reason) { settled.push({status:'rejected',reason}); } }")
  .replace("async function executeJob(job) {\n  try {", "async function executeJob(job) {\n  const release = await acquire();\n  const deadline = setTimeout(() => { job.cancelRequested = true; running.get(job.id)?.cancel(); }, 15 * 60_000);\n  try {\n    if (job.cancelRequested) throw new Error('任务已取消');")
  .replace("active -= 1;", "clearTimeout(deadline); release(); active -= 1;")
  .replace("settings.concurrency = Math.max(1, Math.min(5, Number(next.concurrency) || 2));", "settings.concurrency = 1;")
  .replace("const args = ['--newline',", "const args = ['--print', 'after_move:filepath', '--ffmpeg-location', ffmpegPath(), '--newline',")
  .replace("resolve([settings.outputDir])", "resolve(fs.readdirSync(settings.outputDir).filter(name=>name.startsWith(job.id+'-') && !/\\.(part|ytdl)$/.test(name)).map(name=>path.join(settings.outputDir,name)))")
  .replaceAll("child.on('error', reject);", "child.on('error', error=>{if(cookieFile)fs.rmSync(cookieFile,{force:true});reject(error);});")
  .replace("const videoUrl = data.media.find", "const videoUrl = data.platformKey === 'bilibili' ? '' : data.media.find")
  .replace("'-o', path.join(settings.outputDir, '%(title).100s [%(id)s].%(ext)s')", "'-o', path.join(settings.outputDir, job.id + '-%(title).100s [%(id)s].%(ext)s')")
  .replace("const base = text.replace", "const base = crypto.randomUUID() + '-' + text.replace")
  .replace("const controller = new AbortController();\n  running.set", "const controller = new AbortController();\n  running.set")
  .replace("output.write(chunk);\n    received += chunk.length;", "received += chunk.length;\n    if (received > 300 * 1024 * 1024) { controller.abort(); output.destroy(); throw new Error('单个文件超过 300MB'); }\n    if (!output.write(chunk)) await require('node:events').once(output, 'drain');")
  .replace("if (videoUrl) {\n      const referer", "if (videoUrl) {\n      await validateRemote(videoUrl);\n      ffmpegArgs.push('-protocol_whitelist', 'https,http,tcp,tls,crypto');\n      const referer");
const header = `// Generated from WanChuangCore 0.1.33 (MIT). Regenerate with scripts/sync-wanchuang-engine.mjs.\nmodule.exports = function createEngine({root, readConfig, binaries, chromium, fetch, spawn, acquire, validateRemote}) {\nconst {spawnSync} = require('node:child_process');\nconst WebSocket = require('ws');\nconst app = {getPath:()=>root,isPackaged:false};\nconst safeStorage = {isEncryptionAvailable:()=>true};\nconst handlers = new Map();\nconst ipcMain = {handle:(name,handler)=>handlers.set(name,handler)};\n`;
body = body.replace('}, 15 * 60_000);', "}, job.type === 'speech' ? (8 * 60 + 5) * 60_000 : 15 * 60_000);");
body = body.replace('await recognizeContinuousPcmWithIflytek(ffmpegProcess.stdout, credentials, {', "await require('./speech-parallel.cjs').recognizeSilenceParallel(ffmpegProcess.stdout, credentials, recognizeContinuousPcmWithIflytek, {\n      onChunkState: (speechChunks) => updateJob(job, { speechChunks }),");
body = body.replace("      type: payload.type || 'download',", "      type: payload.type || 'download',\n      fullRecognition: item.fullRecognition === true,")
  .replace('  let ffmpegProcess;\n', '  let ffmpegProcess;\n  const speechLimitSeconds = job.fullRecognition === true ? 0 : 300;\n  let audioLimitReached = false;\n  updateJob(job, { speechLimitSeconds });\n')
  .replace('    ffmpegArgs.push(\n', "    if (speechLimitSeconds) ffmpegArgs.push('-t', String(speechLimitSeconds));\n    ffmpegArgs.push(\n")
  .replace('    let pipelineError;', '    let pipelineError;\n    let sourceFailure;')
  .replace('      }).catch((error) => { pipelineError ||= error; });', '      }).catch((error) => { sourceFailure = error; });')
  .replace("sourceProcess.on('close', (code) => code === 0", "sourceProcess.on('close', (code) => code === 0 || audioLimitReached")
  .replace('    let lastProgressPublished = 0;', '    let lastProgressPublished = 0;\n    let processedBytes = 0;')
  .replace('      onProgress: (sentBytes) => {', '      onProgress: (sentBytes) => {\n        processedBytes = sentBytes;')
  .replace('    await Promise.all([ffmpegDone, sourceDone]);', '    audioLimitReached = !!speechLimitSeconds && processedBytes >= speechLimitSeconds * SPEECH_BYTES_PER_SECOND;\n    if(audioLimitReached) terminateProcessTree(sourceProcess);\n    await Promise.all([ffmpegDone, sourceDone]);\n    if(sourceFailure && !audioLimitReached) throw sourceFailure;')
  .replace('    const totalBytes = data.duration ? Number(data.duration) * SPEECH_BYTES_PER_SECOND : 0;', '    const duration = Number(data.duration) || 0;\n    const totalBytes = (speechLimitSeconds ? Math.min(duration || speechLimitSeconds, speechLimitSeconds) : duration) * SPEECH_BYTES_PER_SECOND;');
const footer = `
fs.mkdirSync(root,{recursive:true});
settings = loadSettings(); settings.outputDir = defaultOutput(); settings.concurrency = 1;
loadHistory();
function syncConfig() {
  const c = readConfig();
  for (const platform of ['douyin','bilibili','xiaohongshu']) {
    const config = platformConfig(platform), raw = c.secrets[platform+'Cookie'];
    settings[config.encryptedKey] = raw ? 'server-managed' : '';
    settings[config.metaKey] = null;
    if(raw) {
      try {
        settings[config.metaKey] = {names:normalizeCookieInput(raw,platform).names};
        if(cookieHealth[platform].status === '格式有误') cookieHealth[platform] = {status:'未检查',checkedAt:null,message:''};
      }
      catch { cookieHealth[platform] = {status:'格式有误',checkedAt:null,message:config.label+' Cookie 格式无法识别，请管理员检查'}; }
    }
  }
  const account = c.secrets.minimaxApiKey ? crypto.createHash('sha256').update(c.secrets.minimaxApiKey).digest('hex') : '';
  settings.minimaxVoiceModels = c.voiceModelsAccount === account ? (c.voiceModels || []) : [];
  settings.minimaxHiddenVoices = c.hiddenVoices || [];
  settings.iflytekCredentialsEncrypted = decryptSpeechCredentials() ? 'server-managed' : '';
  settings.minimaxCredentialsEncrypted = decryptMinimaxCredentials() ? 'server-managed' : '';
}
return {
  async call(name, payload) { syncConfig(); if(name==='minimax:clone' && readConfig().voiceCloneEnabled===false) throw new Error('管理员已关闭音色克隆'); if(!handlers.has(name)) throw new Error('不支持的操作'); return handlers.get(name)(null,payload); },
  snapshot() { syncConfig(); return publicState(); },
  clearHistory(kind) { if(kind==='voice') voiceHistory=voiceHistory.filter(x=>x.status==='生成中'); else jobs=jobs.filter(x=>(x.type||'download')!==kind || !['已完成','失败','已取消'].includes(x.status)); persistHistory(); return {jobs,voiceHistory}; },
  busy() { return active > 0 || voiceHistory.some(x=>x.status==='生成中'); }
};
};
`;
const realtimeStart = body.indexOf('function iflytekRealtimeWebSocketUrl(');
const realtimeEnd = body.indexOf('function recognizePcmWithIflytek(', realtimeStart);
if (realtimeStart < 0 || realtimeEnd < 0) throw new Error('Continuous recognition boundaries changed');
body = body.slice(0, realtimeStart) + "const { recognizeContinuousPcmWithIflytek } = require('./iflytek-realtime.cjs');\n\n" + body.slice(realtimeEnd);
fs.writeFileSync('server/wanchuang-engine.cjs', header.replace('acquire, validateRemote})','acquire, validateRemote, onEvent})') + body + footer);
console.log('Synced portable server engine (no Electron dependency).');
