/**
 * cloud-bridge — 电子脑（浏览器沙箱）
 *
 * 两条职责：
 *   1) 把插件自测工具调用转给 Node worker
 *   2) 承接 worker 的宿主能力请求（cindy.tasks 只在这里可用）
 */

function sendToolFail(msg, errorCode, message) {
  return cindy.send({
    type: 'tool-result',
    callId: msg.callId,
    ok: false,
    errorCode: errorCode || 'BRIDGE_FAILED',
    message: String(message || ''),
  });
}

function sendToolOk(msg, result) {
  return cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
}

async function callWorker(method, params, timeoutMs) {
  const response = await cindy.node.request({
    method,
    params: params || {},
    timeoutMs: Math.min(Math.max(Number(timeoutMs) || 30000, 1000), 120000),
  });
  if (!response || !response.ok) {
    const error = new Error((response && response.message) || 'node request failed');
    error.code = (response && response.code) || 'NODE_REQUEST_FAILED';
    throw error;
  }
  return response.result;
}

/* ------------------------------------------------------ 宿主能力：任务派活 */

function textOf(content) {
  if (typeof content === 'string') return content;
  if (content && typeof content.text === 'string') return content.text;
  try {
    return JSON.stringify(content || '');
  } catch {
    return '';
  }
}

async function dispatchTask(params) {
  const requestKey = 'cloud-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  let taskId = params.taskId;
  if (!taskId) {
    const caps = await cindy.tasks.capabilities();
    if (!caps.createPermissionMode) throw new Error('无法指定新任务权限，请更新 Cindy。');
    const created = await cindy.tasks.create({
      requestKey: requestKey + '-create',
      title: (params.title || params.prompt.trim()).slice(0, 90),
      permissionMode: params.permissionMode,
      isolatedWorkspace: true,
      ...(params.route ? { route: params.route } : {}),
    }).catch(error => {
      if (/exceeds plugin dispatch policy/i.test(error.message)) {
        throw Object.assign(new Error('Cindy 未允许云桥使用 ' + params.permissionMode +
          '。请在云桥「模型与任务」中核对权限上限。未创建任务，请勿自动重试。'),
          {code:'E_PERMISSION_LIMIT'});
      }
      throw error;
    });
    taskId = created.taskId;
  }
  const task = await cindy.tasks.get({ taskId });
  const result = {
    task_id: taskId, workdir: task.workingDir, title: task.title,
    permission_mode: task.permissionMode || 'unknown', plan_mode: !!task.planModeEnabled,
    session_url: 'cindy://session/' + taskId,
    hint: '用 get_task 获取结果，后续修改用 continue_task 并带上 task_id。',
  };
  if (!params.taskId && task.permissionMode !== params.permissionMode) {
    return { ...result, sent: false, requested: params.permissionMode, hint: '实际权限与设置不符，未发送。请在 Cindy 核对后续发。' };
  }
  try {
    const sent = await cindy.tasks.send({ taskId, expectedRevision: task.revision, requestKey, text: params.prompt });
    return { ...result, sent: true, run_id: sent.runId };
  } catch (e) {
    return { ...result, sent: false, error: e.message, hint: '先检查该任务状态，不要重复创建。' };
  }
}

async function taskStatus(params) {
  const taskId = params.taskId;
  const task = await cindy.tasks.get({ taskId });
  let run = null;
  if (params.runId) {
    try {
      run = await cindy.tasks.getRun({ runId: params.runId });
      if (run.taskId !== taskId) throw new Error('运行记录与任务不匹配');
    } catch (error) {
      run = { status: 'unknown', error: String((error && error.message) || error) };
    }
  }
  let lastError = null;
  if (run && run.status === 'failed') {
    try {
      const history = await cindy.host.call('cindy_helper', 'get_chat_history', {
        session_ids: [taskId],
        roles: ['error'],
        limit: 1,
      });
      const text = history && history.content && history.content[0] && history.content[0].text;
      if (text) {
        const parsed = JSON.parse(text);
        const message = (parsed.messages || [])[0];
        if (message && message.content) {
          lastError = typeof message.content === 'string' ? message.content : (message.content.message || null);
        }
      }
    } catch {
      lastError = null;
    }
  }
  const limit = params.limit || 10;
  const page = await cindy.tasks.readMessages({ taskId, limit });
  let raw = page && page.messages ? page.messages : [];
  let hasMore = Boolean(page && page.hasMore);
  let nextCursor = (page && page.nextCursor) || null;

  // readMessages 在部分宿主上只回本插件可见的增量；为空时退回宿主历史读取。
  if (raw.length === 0) {
    try {
      const history = await cindy.host.call('cindy_helper', 'get_chat_history', {
        session_ids: [taskId],
        limit,
        order: 'desc',
      });
      const text = history && history.content && history.content[0] && history.content[0].text;
      if (text) {
        const parsed = JSON.parse(text);
        raw = (parsed.messages || []).slice().reverse();
        hasMore = Boolean(parsed.hasMore);
        nextCursor = parsed.nextCursor || null;
      }
    } catch {
      /* 保持为空 */
    }
  }

  const messages = raw.map((message) => ({
    role: message.role,
    at: message.createdAt || null,
    text: textOf(message.content).slice(0, 4000),
  }));
  return {
    task_id: taskId,
    permission_mode: task.permissionMode, plan_mode: !!task.planModeEnabled,
    run: run
      ? {
        run_id: params.runId || null,
        status: run.status || null,
        output_message_id: run.outputMessageId || null,
        preview: run.preview && run.preview.text ? String(run.preview.text).slice(0, 2000) : null,
        accepted_config: run.acceptedConfig || null,
        error: run.error || null,
        last_error: lastError,
      }
      : null,
    count: messages.length,
    has_more: hasMore,
    next_cursor: nextCursor,
    messages,
  };
}

async function cancelTask(params) {
  if (typeof cindy.tasks?.cancel !== 'function') {
    throw Object.assign(new Error('当前宿主不支持取消插件任务。'), { code: 'E_NO_CANCEL' });
  }
  if (params.runId) {
    const run = await cindy.tasks.getRun({runId:params.runId});
    if (run.taskId !== params.taskId) throw new Error('运行记录与任务不匹配');
  }
  const payload = { taskId: params.taskId };
  if (params.runId) payload.runId = params.runId;
  const result = await cindy.tasks.cancel(payload);
  return { cancelled: true, task_id: params.taskId, run_id: params.runId || null, result: result || null };
}

async function sendToSession(params) {
  if (typeof cindy.host?.call !== 'function') {
    throw Object.assign(new Error('当前宿主不支持宿主工具调用。'), { code: 'E_NO_HOST' });
  }
  const result = await cindy.host.call('cindy_helper', 'send_to_session', {
    target_session_id: params.sessionId,
    message: params.message,
  });
  const text = result && result.content && result.content[0] && result.content[0].text;
  let parsed = null;
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = { text }; }
  }
  return { delivered: !(parsed && parsed.ok === false), result: parsed, raw: text ? String(text).slice(0, 800) : null };
}

async function handleHostRequest(method, params) {
  switch (method) {
    case 'agent/send_to_session':
      return sendToSession(params || {});
    case 'tasks/dispatch':
      return dispatchTask(params || {});
    case 'tasks/archive':
      return cindy.tasks.archive({ taskId: params.taskId });
    case 'tasks/status':
      return taskStatus(params || {});
    case 'tasks/cancel':
      return cancelTask(params || {});
    case 'tasks/capabilities':
      return cindy.tasks.capabilities();
    default:
      throw Object.assign(new Error('未知宿主方法：' + method), { code: 'E_UNKNOWN_METHOD' });
  }
}


/* --------------------------------------------------- 面板 / 设置页通道 */

const bridgeChannel = new BroadcastChannel('cloud-bridge');

async function bridgeStatus() {
  return {status:await callWorker('probe/status', {}, 15000)};
}

async function bridgeSessions(limit) {
  return callWorker('sharing/list', { limit }, 60000);
}

async function shareCurrent(args) {
  const context = args.session_context;
  const sessionId = args.cindy_ui?.sessionId || context?.session_id;
  if (!sessionId) throw new Error('请从要共享的会话中操作。');
  const target = { sessionId, remote: context?.workdir_is_local === false };
  const current = await callWorker('sharing/status', target);
  let choice = args;
  if (args.cindy_ui) {
    const options = [
      {value:'chat', label:'仅共享对话'}, {value:'discuss', label:'参与讨论'},
      {value:'execute', label:'协同执行'}, {value:'off', label:'取消共享'},
    ];
    const form = await cindy.form({
      title: '共享给云端',
      description: (current.title || sessionId).slice(0,90) + ' · 讨论可读代码，执行可追加指令。项目按相同目录匹配，单独设置优先。文件白名单独立生效。',
      fields: [
        {key:'scope', type:'choice', label:'范围', options:[
          {value:'session',label:'当前对话'}, {value:'project',label:'整个项目'}]},
        {key:'mode', type:'choice', label:'权限', options},
        {key:'future', type:'switch', label:'项目包含未来新对话'},
        {key:'duration', type:'choice', label:'有效期', options:[
          {value:'forever',label:'持续'}, {value:'1',label:'1 小时'}, {value:'24',label:'24 小时'}]},
      ],
      values:{scope:'session', mode:current.mode === 'off' ? 'discuss' : current.mode, future:false, duration:'forever'},
    });
    if (!form.ok) throw new Error(form.message || form.errorCode);
    if (form.outcome !== 'submit') return { cancelled:true };
    choice = { ...form.values, hours: Number(form.values.duration) || undefined };
  }
  if (!choice.mode || choice.mode === 'status') return current;
  return callWorker('sharing/set', { ...target, scope:choice.scope, mode:choice.mode, future:choice.future, hours:choice.hours });
}

bridgeChannel.onmessage = async (event) => {
  const data = event && event.data;
  if (!data || !data.type || !data.reqId) return;
  try {
    if (data.type === 'bridge/status') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await bridgeStatus() });
      return;
    }
    if (data.type === 'bridge/sessions') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await bridgeSessions(data.limit) });
      return;
    }
    if (data.type === 'bridge/share') {
      const result = await callWorker('sharing/set', data.choice, 60000);
      bridgeChannel.postMessage({ type:'bridge/reply', reqId:data.reqId, ok:true, data:result });
      return;
    }
    if (data.type === 'bridge/config') {
      const applied = await callWorker('config/apply', data.patch || {}, 15000);
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: applied });
      return;
    }
    if (data.type === 'bridge/tunnel/configure') {
      const result = await callWorker('tunnel/configure', {
        mode: data.mode,
        hostname: data.hostname,
        replaceCredentials: data.replaceCredentials,
        publicUrl: data.publicUrl,
        tunnelId: data.tunnelId,
        credentialsFile: data.credentialsFile,
        autoStart: data.autoStart,
      }, 20000);
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: result });
      return;
    }
    if (data.type === 'bridge/tunnel') {
      const action = data.action || 'status';
      const method = action === 'start' ? 'tunnel/start' : action === 'stop' ? 'tunnel/stop' : action === 'verify' ? 'tunnel/verify' : 'tunnel/status';
      const result = await callWorker(method, { mode: data.mode }, action === 'start' || action === 'verify' ? 90000 : 20000);
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: result });
      return;
    }
    if (data.type === 'bridge/roots') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await callWorker('roots/pending', {}, 15000) });
      return;
    }
    if (data.type === 'bridge/roots/approve') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await callWorker('roots/approve', { id: data.id }, 15000) });
      return;
    }
    if (data.type === 'bridge/roots/dismiss') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await callWorker('roots/dismiss', { id: data.id }, 15000) });
      return;
    }
    if (data.type === 'bridge/roots/revoke') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await callWorker('roots/revoke', { path: data.path }, 15000) });
      return;
    }
    if (data.type === 'bridge/projects') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await callWorker('projects/list', {}, 30000) });
      return;
    }
    if (data.type === 'bridge/projects/allow') {
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: await callWorker('projects/allow', { path: data.path }, 15000) });
      return;
    }
    if (data.type === 'bridge/client') {
      const result = await callWorker('clients/manage', data.request, 15000);
      bridgeChannel.postMessage({ type: 'bridge/reply', reqId: data.reqId, ok: true, data: result });
      return;
    }
  } catch (error) {
    bridgeChannel.postMessage({
      type: 'bridge/reply',
      reqId: data.reqId,
      ok: false,
      error: String((error && error.message) || error),
    });
  }
};

/* --------------------------------------------------- 启动时同步通道配置 */

let recoveryTimer, lastRecovery = 0, recoveryDelay = 2000;
function scheduleRecovery() {
  if (recoveryTimer) return;
  if (Date.now() - lastRecovery >= 60000) recoveryDelay = 2000;
  recoveryTimer = setTimeout(() => {
    recoveryTimer = null;
    lastRecovery = Date.now();
    recoveryDelay = Math.min(60000, recoveryDelay * 2);
    bootstrapTunnel();
  }, recoveryDelay);
}

async function bootstrapTunnel() {
  try {
    // 宿主仅向 configure 注入隧道密钥，由 worker 按当前保存的启动选项决定是否连接。
    await callWorker('tunnel/configure', {bootstrap:true}, 15000);
  } catch {
    scheduleRecovery();
  }
}

/* ------------------------------------------------------------- 消息分发 */

cindy.onHostMessage(async function (msg) {
  if (!msg) return;
  if (msg.type === 'event' && msg.name === 'node-status' && !msg.entry && msg.state === 'crashed') {
    scheduleRecovery();
    return;
  }

  if (msg.type === 'event' && msg.name === 'node-notification' && msg.method === 'cindy/host-request') {
    const payload = msg.params || {};
    let response;
    try {
      const result = await handleHostRequest(payload.method, payload.params);
      response = { requestId: payload.requestId, ok: true, result };
    } catch (error) {
      response = {
        requestId: payload.requestId,
        ok: false,
        error: { code: (error && error.code) || 'HOST_FAILED', message: String((error && error.message) || error) },
      };
    }
    try {
      await cindy.node.request({ method: 'cindy/host-response', params: response, timeoutMs: 15000 });
    } catch {
      /* worker 可能已不在，忽略 */
    }
    return;
  }

  if (msg.type !== 'tool-call') return;
  const args = msg.args || {};

  try {
    if (msg.tool === 'bridge_share') return await sendToolOk(msg, await shareCurrent(args));
    if (msg.tool === 'bridge_probe') {
      await sendToolOk(msg, await callWorker('probe/status', {}, 15000));
      return;
    }

    if (msg.tool === 'bridge_config') {
      const action = args.action ? String(args.action) : 'status';
      if (action === 'status') {
        await sendToolOk(msg, { status:await callWorker('probe/status', {}, 15000) });
        return;
      }
      if (action === 'set') {
        const patch = {};
        if (Array.isArray(args.roots)) patch.allowedRoots = args.roots.map(String);
        if (typeof args.enableWrite === 'boolean') patch.enableWrite = args.enableWrite;
        if (Number.isFinite(Number(args.maxDiffChars))) patch.maxDiffChars = Number(args.maxDiffChars);
        if (Array.isArray(args.sessions)) patch.sessionWhitelist = args.sessions.map(String);
        if (Array.isArray(args.writableSessions)) patch.writableSessions = args.writableSessions.map(String);
        if (['ask', 'auto', 'bypassPermissions'].includes(args.taskPermissionMode)) {
          patch.taskPermissionMode = args.taskPermissionMode;
        }
        if (args.modelRoute === null) patch.modelRoute = null;
        else if (args.modelRoute && typeof args.modelRoute === 'object') patch.modelRoute = args.modelRoute;
        await sendToolOk(msg, { applied: await callWorker('config/apply', patch, 15000) });
        return;
      }
      if (action === 'rotate_token') {
        await sendToolOk(msg, await callWorker('clients/manage', {id:args.client_id || 'cloud-bridge', action:'rotate'}, 15000));
        return;
      }
    }

    if (msg.tool === 'bridge_host_probe') {
      const hostStatus = await callWorker('host/status', {}, 10000);
      let sessions = null;
      let error = null;
      try {
        sessions = await callWorker('tools/call', {
          name: 'list_sessions',
          arguments: { limit: Number(args.limit) || 3 },
        }, 40000);
      } catch (err) {
        error = String((err && err.message) || err);
      }
      await sendToolOk(msg, { hostStatus, sessions, error });
      return;
    }

    if (msg.tool === 'bridge_roots') {
      const action = args.action ? String(args.action) : 'list';
      if (action === 'approve') {
        await sendToolOk(msg, await callWorker('roots/approve', { id: String(args.id || '') }, 20000));
        return;
      }
      if (action === 'dismiss') {
        await sendToolOk(msg, await callWorker('roots/dismiss', { id: String(args.id || '') }, 20000));
        return;
      }
      if (action === 'revoke') {
        await sendToolOk(msg, await callWorker('roots/revoke', { path: String(args.path || '') }, 20000));
        return;
      }
      if (action === 'projects') {
        await sendToolOk(msg, await callWorker('projects/list', {}, 30000));
        return;
      }
      if (action === 'allow_project' || action === 'allow') {
        await sendToolOk(msg, await callWorker('projects/allow', { path: String(args.path || '') }, 20000));
        return;
      }
      const [pending, status] = await Promise.all([
        callWorker('roots/pending', {}, 15000),
        callWorker('probe/status', {}, 15000),
      ]);
      await sendToolOk(msg, {
        allowed_roots: pending.allowedRoots,
        session_roots: status.sessionRoots,
        pending: pending.pending,
      });
      return;
    }

    if (msg.tool === 'bridge_session') {
      const action = args.action ? String(args.action) : 'list';
      if (action === 'allow') {
        const status = await callWorker('probe/status', {}, 15000);
        const current = (status && status.config && status.config.sessionWhitelist) || [];
        const next = Array.from(new Set(current.concat([String(args.session_id || '')]))).filter(Boolean);
        await sendToolOk(msg, { applied: await callWorker('config/apply', { sessionWhitelist: next }, 15000) });
        return;
      }
      if (action === 'allow_write') {
        const status = await callWorker('probe/status', {}, 15000);
        const current = (status && status.config && status.config.writableSessions) || [];
        const next = Array.from(new Set(current.concat([String(args.session_id || '')]))).filter(Boolean);
        await sendToolOk(msg, { applied: await callWorker('config/apply', { writableSessions: next }, 15000) });
        return;
      }
      if (action === 'context') {
        await sendToolOk(msg, await callWorker('tools/call', {
          name: 'get_context',
          arguments: {
            session_id: String(args.session_id || ''),
            limit: Number(args.limit) || 20,
            order: args.order === 'asc' ? 'asc' : 'desc',
          },
        }, 60000));
        return;
      }
      await sendToolOk(msg, await callWorker('tools/call', {
        name: 'list_sessions',
        arguments: { limit: Number(args.limit) || 20 },
      }, 60000));
      return;
    }

    if (msg.tool === 'bridge_task') {
      const action = args.action ? String(args.action) : 'status';
      if (action === 'dispatch') {
        await sendToolOk(msg, await callWorker('tools/call', {
          name: 'dispatch_task',
          arguments: {
            prompt: String(args.prompt || ''), task_id: args.task_id,
            title: args.title ? String(args.title) : undefined,
            permission_mode: args.permission_mode,
          },
        }, 120000));
        return;
      }
      if (action === 'send_to_session') {
        await sendToolOk(msg, await callWorker('tools/call', {
          name: 'send_to_session',
          arguments: { session_id: String(args.session_id || ''), message: String(args.message || '') },
        }, 120000));
        return;
      }
      if (action === 'cancel') {
        await sendToolOk(msg, await callWorker('tools/call', {
          name: 'cancel_task',
          arguments: { task_id: String(args.task_id || ''), run_id: args.run_id ? String(args.run_id) : undefined },
        }, 60000));
        return;
      }
      await sendToolOk(msg, await callWorker('tools/call', {
        name: 'get_task',
        arguments: {
          task_id: String(args.task_id || ''),
          run_id: args.run_id ? String(args.run_id) : undefined,
          limit: Number(args.limit) || 10,
        },
      }, 60000));
      return;
    }

    if (msg.tool === 'bridge_tunnel') {
      const action = args.action ? String(args.action) : 'status';
      if (action === 'configure') {
        await sendToolOk(msg, await callWorker('tunnel/configure', {
          mode: args.mode ? String(args.mode) : undefined,
          hostname: args.hostname ? String(args.hostname) : undefined,
          publicUrl: args.publicUrl ? String(args.publicUrl) : undefined,
          tunnelId: args.tunnelId ? String(args.tunnelId) : undefined,
          credentialsFile: args.credentialsFile ? String(args.credentialsFile) : undefined,
          autoStart: typeof args.autoStart === 'boolean' ? args.autoStart : undefined,
        }, 25000));
        return;
      }
      if (action === 'start') {
        await sendToolOk(msg, await callWorker('tunnel/start', {
          mode: args.mode,
          hostname: args.hostname ? String(args.hostname) : undefined,
        }, 90000));
        return;
      }
      if (action === 'stop') {
        await sendToolOk(msg, await callWorker('tunnel/stop', {}, 15000));
        return;
      }
      if (action === 'verify') {
        await sendToolOk(msg, await callWorker('tunnel/verify', {}, 45000));
        return;
      }
      await sendToolOk(msg, await callWorker('tunnel/status', {}, 15000));
      return;
    }

    if (msg.tool === 'bridge_mcp_call') {
      const name = String(args.name || '');
      const payload = args.arguments && typeof args.arguments === 'object' ? args.arguments : {};
      await sendToolOk(msg, await callWorker('tools/call', { name, arguments: payload }, 120000));
      return;
    }
  } catch (error) {
    await sendToolFail(msg, (error && error.code) || 'BRIDGE_FAILED', error && error.message);
  }
});

bootstrapTunnel();
