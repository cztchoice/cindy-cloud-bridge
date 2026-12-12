/* 云桥 · 面板逻辑：经 BroadcastChannel 请电子脑取状态，电子脑再向 Node worker 要数据。 */

const GHOST_ID = 'cloud-bridge';
const CHANNEL = 'cloud-bridge';
const $ = (id) => document.getElementById(id);

const channel = new BroadcastChannel(CHANNEL);
const pending = new Map();
let seq = 0;
let lastState = null;

channel.onmessage = (event) => {
  const data = event && event.data;
  if (!data || data.type !== 'bridge/reply') return;
  const entry = pending.get(data.reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(data.reqId);
  if (data.ok) entry.resolve(data.data);
  else entry.reject(new Error(data.error || 'bridge error'));
};

async function wake() {
  try {
    await fetch('cindy-ghost://' + GHOST_ID + '/wake');
  } catch {
    /* 已在运行或宿主不支持时忽略 */
  }
}

function ask(type, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const reqId = 'r' + (seq += 1) + '-' + Date.now();
    const timer = setTimeout(() => {
      pending.delete(reqId);
      reject(new Error('电子脑没有响应，稍后重试'));
    }, timeoutMs || 20000);
    pending.set(reqId, { resolve, reject, timer });
    channel.postMessage(Object.assign({ type, reqId }, payload || {}));
  });
}

async function loadStatus() {
  await wake();
  const data = await ask('bridge/status', {}, 20000);
  lastState = data.status;
  render(data.status);
}

function render(status) {
  const tunnel = status.tunnel || {};
  const running = tunnel.status === 'running';
  const healthy = running && tunnel.verified;
  const retrying = tunnel.status === 'retrying';
  const failed = tunnel.status === 'error' || (running && tunnel.lastError);
  const label = healthy ? '已连接' : retrying ? '自动重连中' : failed ? '连接失败' :
    running ? '验证中' : tunnel.status === 'starting' ? '连接中' : '未启动';
  $('dot').className = 'dot ' + (healthy ? 'ok' : failed ? 'bad' : 'warn');
  $('ver').textContent = 'v' + (status.version || '');
  $('publicUrl').textContent = retrying ? '第 ' + tunnel.retryCount + ' 次重试 · ' + new Date(tunnel.retryAt).toLocaleTimeString()
    : tunnel.publicUrl || tunnel.lastError || (tunnel.status === 'starting' ? '正在建立通道…' : '通道已关闭');
  $('tunnelState').textContent = label;
  $('tunnelState').className = 'tag ' + (healthy ? 'ok' : failed ? 'bad' : '');
  $('copy').disabled = !healthy;
  $('tunnelStart').disabled = healthy || (tunnel.status === 'starting' && !tunnel.lastError);
  $('tunnelStart').textContent = retrying ? '立即重试' : running ? '重新验证' : '启动通道';
  $('tunnelStop').disabled = tunnel.status === 'stopped';

  $('listen').textContent = status.listening ? '127.0.0.1:' + status.port : '未监听';
  $('counters').textContent = (status.requests || 0) + ' / ' + (status.authFailures || 0);
  const cfg = status.config || {};
  $('policy').textContent = (cfg.allowedRoots || []).length + ' 个目录 · ' + (cfg.enableWrite ? '可写' : '只读');
  renderClients(status);

  const audit = $('audit');
  audit.innerHTML = '';
  const lines = status.audit || [];
  if (!lines.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有调用记录';
    audit.appendChild(empty);
    return;
  }
  for (const line of lines) {
    const row = document.createElement('div');
    row.className = 'line';
    const time = document.createElement('span');
    time.textContent = new Date(line.at).toLocaleTimeString();
    const tool = document.createElement('span');
    tool.textContent = (line.source || 'Cindy') + ' · ' + line.tool;
    const result = document.createElement('span');
    result.className = line.ok ? 'ok' : 'err';
    result.textContent = line.ok ? line.ms + 'ms' : ((line.error || 'ERROR') + ' ' + line.ms + 'ms');
    row.append(time, tool, result);
    audit.appendChild(row);
  }
}

$('refresh').onclick = () => loadStatus().catch((error) => {
  $('publicUrl').textContent = error.message;
});

$('copy').onclick = async () => {
  const tunnel = (lastState && lastState.tunnel) || {};
  if (tunnel.status !== 'running') {
    $('publicUrl').textContent = '先启动通道再复制';
    return;
  }
  const text = tunnel.publicUrl.replace(/\/$/, '') + '/mcp';
  try {
    await navigator.clipboard.writeText(text);
    $('copy').textContent = '已复制';
    setTimeout(() => { $('copy').textContent = '复制 MCP 地址'; }, 1500);
  } catch {
    $('publicUrl').textContent = text.replace(/\n/g, ' · ');
  }
};

$('tunnelStart').onclick = async () => {
  $('tunnelState').textContent = '连接中…';
  try {
    const action = lastState?.tunnel?.status === 'running' ? 'verify' : 'start';
    await ask('bridge/tunnel', { action }, 95000);
  } catch (error) {
    $('publicUrl').textContent = error.message;
  }
  await loadStatus();
};

$('tunnelStop').onclick = async () => {
  try {
    await ask('bridge/tunnel', { action: 'stop' }, 25000);
    await loadStatus();
  } catch (error) { $('publicUrl').textContent = error.message; }
};

loadStatus().catch((error) => {
  $('publicUrl').textContent = error.message;
});
setInterval(() => loadStatus().catch(() => {}), 15000);
