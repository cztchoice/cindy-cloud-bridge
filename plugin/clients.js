/* 设置和面板共用。本机点击后才取密钥，状态刷新不传密钥。 */
function renderClients(status) {
  const box = document.getElementById('clients');
  const signature = JSON.stringify([status.clients,status.config.enableWrite]);
  if (box.dataset.signature === signature) return;
  box.dataset.signature = signature;
  box.replaceChildren();
  for (const client of status.clients) {
    const row = document.createElement('section');
    row.className='card client';
    row.innerHTML='<div class="row"><strong></strong><span class="grow"></span><span class="muted"></span></div>'+
      '<div class="row"><code></code><button class="btn small ghost id-copy">复制 ID</button></div>'+
      '<div class="row client-controls"><select class="input"></select><button class="btn secret">复制密钥</button>'+
      '<button class="btn ghost small rotate">重置密钥</button><button class="btn ghost small revoke">撤销</button></div>'+
      '<div class="hint" role="status"></div><input class="input key" readonly hidden aria-label="客户端密钥">';
    const find = sel=>row.querySelector(sel);
    const note = text=>{find('.hint').textContent=text;};
    find('strong').textContent=client.name;
    find('.muted').textContent=client.mode==='off'?'已停用':client.active?'已授权':client.paired?'已配对':'未配对';
    find('code').textContent=client.id;
    const select=find('select');
    select.setAttribute('aria-label',client.name+' 权限');
    const modes={off:'停用并撤销',chat:'仅读对话',discuss:'参与讨论',execute:'协同执行',write:'执行及直接写入'};
    for (const [mode,title] of Object.entries(modes)) select.add(new Option(title,mode));
    select.value=client.mode;
    if (client.mode==='write' && !status.config.enableWrite) note('全局文件写入已关闭');
    const request=(action,mode)=>ask('bridge/client',{request:{id:client.id,action,mode}},15000);
    find('.id-copy').onclick=async()=>{
      try { await navigator.clipboard.writeText(client.id);note('已复制客户端 ID'); }
      catch {note('请选中上方 ID 复制');}
    };
    find('.secret').disabled=client.mode==='off';
    find('.secret').onclick=async()=>{
      const key=find('.key');
      const hide=()=>{key.hidden=true;key.value='';};
      if (!key.hidden) { hide(); note('已隐藏'); return; }
      try {
        const {secret}=await request('secret');
        try { await navigator.clipboard.writeText(secret);note('已复制，请直接粘贴到 '+client.name); }
        catch {
          key.value=secret;key.hidden=false;key.focus();key.select();
          note('请手动复制，30 秒后隐藏');setTimeout(hide,30000);
        }
      } catch(e) {note(e.message);}
    };
    const update=async(action,mode)=>{
      try {
        const result=await request(action,mode);
        box.dataset.signature='';
        renderClients({...status,clients:result.clients});
      } catch(e) {select.value=client.mode;note(e.message);}
    };
    let armed='';
    function confirmChange(action) {
      if (armed===action) return update(action);
      armed=action;
      note(action==='rotate'?'重置后需重新配对，再点重置密钥确认。':'将停用并更换密钥，再点撤销确认。');
      setTimeout(()=>{if(armed===action){armed='';note('');}},6000);
    }
    select.onchange=()=>{
      if (select.value==='off') {select.value=client.mode;confirmChange('revoke');return;}
      update('mode',select.value);
    };
    for (const action of ['rotate','revoke']) {
      const button=find('.'+action);
      button.disabled=client.mode==='off';
      button.onclick=()=>confirmChange(action);
    }
    box.append(row);
  }
}
