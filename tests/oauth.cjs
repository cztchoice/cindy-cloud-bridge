if (process.platform === 'win32') throw Error('Run this isolated test on macOS or Linux.');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const net=require('node:net');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-oauth-test-')),data=path.join(temp,'cloud-bridge');
fs.mkdirSync(data);
const old=crypto.randomBytes(24).toString('hex'), key=crypto.randomBytes(24).toString('hex');
fs.writeFileSync(path.join(data,'token.txt'),old);
fs.writeFileSync(path.join(data,'gemini-v2.key'),key);
fs.writeFileSync(path.join(data,'oauth.json'),JSON.stringify({access:[[old,{expiresAt:Date.now()+10000}]]}));
let child,base,port,seq=0;
const gem='cloud-bridge', gpt='cloud-bridge-chatgpt';
const callbacks={[gem]:'https://oauth-redirect.googleusercontent.com/r/demo',[gpt]:'https://chatgpt.com/connector_platform_oauth_redirect'};
const second=crypto.randomBytes(32).toString('base64url');
fs.writeFileSync(path.join(data,'clients-v3.json'),JSON.stringify([[gem,{secret:key,mode:'execute'}],[gpt,{secret:second,mode:'discuss'}]]),{mode:0o600});
fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({maxDiffChars:42789,taskPermissionMode:'auto'}),{mode:0o600});
async function start(){
 child=spawn(process.execPath,['node/worker.cjs'],{cwd:'plugin',env:{PATH:temp,HOME:temp,TMPDIR:temp,CLOUD_BRIDGE_PORT:String(port)},stdio:['pipe','pipe','inherit']});
 const s=await rpc('probe/status');
 assert.equal(s.version,require('../plugin/ghost.json').version);assert(!JSON.stringify(s).includes(key));
}
function rpc(method,params={}) {
 return new Promise((resolve,reject)=>{
  child.stdout.once('data',d=>{
    const v=JSON.parse(d.toString());
    if(v.error) reject(Error(v.error.message)); else resolve(v.result);
  });
  child.stdin.write(JSON.stringify({id:++seq,jsonrpc:'2.0',method,params})+'\n');
 });
}
const admin=(id,action,mode)=>rpc('clients/manage',{id,action,mode});
const req=(url,options={})=>fetch(base+url,{...options,redirect:'manual',signal:AbortSignal.timeout(3000)});
async function mcp(token,name,args={}){
 const r=await req('/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({id:1,jsonrpc:'2.0',method:name?'tools/call':'tools/list',params:{name,arguments:args}})});
 if(r.status!==200)return r.status;
 return (await r.json()).result;
}
function token(id,secret,form){
 const headers={};
 if(id===gpt) headers.Authorization='Basic '+Buffer.from(id+':'+secret).toString('base64');
 else Object.assign(form,{client_id:id,client_secret:secret});
 return req('/token',{method:'POST',headers,body:new URLSearchParams(form)});
}
async function auth(id,secret) {
 const verifier=crypto.randomBytes(36).toString('base64url');
 const params=new URLSearchParams({response_type:'code',client_id:id,redirect_uri:callbacks[id],state:'test',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',resource:base+'/mcp',scope:'mcp offline_access'});
 const page=await req('/authorize?'+params);assert.equal(page.status,200);
 const nonce=(await page.text()).match(/name="nonce" value="([^"]+)"/)[1];
 const cookie=page.headers.get('set-cookie').split(';')[0];
 const body=new URLSearchParams({decision:'allow',nonce});
 assert.equal((await req('/authorize',{method:'POST',body})).status,400);
 const consent=await req('/authorize',{method:'POST',body,headers:{cookie}});
 assert.equal(consent.status,302);
 const url=new URL(consent.headers.get('location'));
 assert.equal(url.searchParams.get('iss'),base);
 const form={grant_type:'authorization_code',code_verifier:verifier,redirect_uri:callbacks[id],code:url.searchParams.get('code')};
 const r=await token(id,secret,form);assert.equal(r.status,200);
 assert.equal((await token(id,secret,form)).status,400);
 return r.json();
}
async function stop() {
 const done=new Promise(resolve=>child.once('exit',resolve));child.kill();await done;child=null;
}
(async()=>{
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));
 port=listener.address().port;listener.close();base='http://127.0.0.1:'+port;
 await start();
 assert.equal((await req('/register',{method:'POST',body:'{}'})).status,404);
 assert(!(await (await req('/.well-known/oauth-authorization-server')).json()).registration_endpoint);
 const gkey=(await admin(gpt,'secret')).secret;
 assert.equal(gkey,second);
 assert.equal((await rpc('config/get')).maxDiffChars,42789);
 assert.equal(fs.statSync(path.join(temp,'.cloud-bridge')).mode&511,448);
 assert.equal(fs.statSync(path.join(temp,'.cloud-bridge','clients-v3.json')).mode&511,384);
 fs.rmSync(data,{recursive:true});
 assert(gkey!==key && (await admin(gem,'secret')).secret===key);
 for(const x of [key,old,gkey])assert.equal(await mcp(x),401);
 const a=await auth(gem,key), b=await auth(gpt,gkey);
 const names=async x=>(await mcp(x)).tools.map(t=>t.name);
 assert((await names(a.access_token)).includes('dispatch_task'));
 assert(!(await names(b.access_token)).includes('dispatch_task'));
 assert((await mcp(b.access_token,'dispatch_task',{prompt:'test'})).isError);
 assert.equal((await token(gpt,gkey,{grant_type:'refresh_token',refresh_token:a.refresh_token})).status,400);
 console.log('legacy denied, static registration, PKCE, Basic/Post, distinct rights passed');
 await stop();await start();
 assert((await names(a.access_token)).includes('list_sessions'));
 const refresh={grant_type:'refresh_token',refresh_token:b.refresh_token};
 const rr=await token(gpt,gkey,refresh);assert.equal(rr.status,200);
 const fresh=await rr.json();
 assert.equal((await token(gpt,gkey,refresh)).status,400);
 await admin(gpt,'mode','chat');
 assert.equal((await names(fresh.access_token)).length,3);
 await admin(gem,'rotate');
 assert.equal(await mcp(a.access_token),401);
 assert.equal((await token(gem,key,{grant_type:'refresh_token',refresh_token:a.refresh_token})).status,401);
 assert.equal((await names(fresh.access_token)).length,3);
 await admin(gpt,'revoke');
 assert.equal(await mcp(fresh.access_token),401);
 assert.equal((await token(gpt,gkey,{grant_type:'refresh_token',refresh_token:fresh.refresh_token})).status,401);
 console.log('restart, refresh, scope reduction, independent rotation and revocation passed');
})().catch(e=>{console.error(e.message,e.stack.split('\n').slice(-2));process.exitCode=1;}).finally(async()=>{if(child && child.exitCode===null)await stop();fs.rmSync(temp,{recursive:true,force:true});});
