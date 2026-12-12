const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-recover-'));
let now=100000, checks=0, deferred;
const timers=new Map(), children=[], killed=[];
const sandbox={
  Date:class extends Date {static now(){return now}},
  setTimeout(fn,delay){timers.set(fn,delay);return fn}, clearTimeout(fn){timers.delete(fn)},
  Buffer, console,
  process:{...process,kill:(pid)=>killed.push(pid),stderr:{write(){}},env:{HOME:home}},
  require(id){
    if(id==='node:os')return {...os,homedir:()=>home,tmpdir:()=>home};
    if(id==='node:http')return {createServer:()=>({on(name,cb){if(name==='listening')this.cb=cb},listen(){this.cb()}})};
    if(id==='node:child_process')return {
      execFileSync(){return '50 cloudflared --config '+home+'/.cloud-bridge/cloudflared-named.yml tunnel run\n51 cloudflared --config '+home+'/.cloud-bridge-other/cloudflared-named.yml tunnel run\n52 cloudflared tunnel run'},
      spawn(name,args,options){
       const child=Object.assign(new EventEmitter(),{pid:100+children.length,args,options,kill(sig){this.emit("exit",null,sig)},stdout:new PassThrough(),stderr:new PassThrough()});
       children.push(child);return child;
      }
    };
    return require(id);
  },check(){checks++;return deferred||Promise.resolve({ok:true})}
};
const code=fs.readFileSync('plugin/node/worker.cjs','utf8').split('function reply(message)')[0];
vm.runInNewContext(code+'\nverifyPublicUrl=check;this.api={state,methods};',sandbox);
const {methods,state}=sandbox.api,call=(n,p={})=>methods['tunnel/'+n](p);
const current=()=>children.at(-1), turn=()=>new Promise(r=>setImmediate(r));
function tick(ms){
 assert.equal(timers.size,1);
 const [fn,wait]=[...timers][0]; assert.equal(wait,ms);
 timers.delete(fn);now+=ms;fn();
}
(async()=>{
 assert.deepEqual(killed,[50]);
 await call('configure',{mode:'named',hostname:'bridge.example.org',token:'fake-token',autoStart:true});
 await call('configure',{bootstrap:true,token:'fake-token'});
 assert.equal(children.length,1);assert(!current().args.includes('fake-token'));assert.equal(current().options.env.TUNNEL_TOKEN,'fake-token');
 await call('start');assert.equal(children.length,1);
 for(const delay of [2000,4000,8000,16000,32000,60000,60000]){
   const c=current();c.emit('exit',1);c.emit('error',new Error('late'));
   assert.equal(state.tunnel.status,'retrying');assert.equal(state.tunnel.retryAt,now+delay);
   tick(delay);assert.notEqual(c,current());
 }
 current().stderr.write('Registered tunnel ');current().stderr.write('connection\n');await turn();
 assert(state.tunnel.verified);assert.equal(checks,1);
 now+=61000;current().emit('exit',0);tick(2000);
 current().emit('exit',null,'SIGKILL');assert.equal(state.tunnel.status,'retrying');
 const pending=[...timers.keys()][0];await call('stop');assert.equal(timers.size,0);
 const total=children.length;
 pending();await call('configure',{bootstrap:true});assert.equal(children.length,total);assert(!state.config.tunnel.autoStart);
 console.log('backoff, stable reset, duplicate start, token handling, manual stop, scoped orphan cleanup passed');
 const q=call('start',{mode:'quick'}),old=current();
 let done;deferred=new Promise(r=>done=r);
 old.stdout.write('https://demo.trycloudflare.com\n');await turn();
 assert.equal(state.tunnel.status,'running');
 await call('configure',{mode:'external',publicUrl:'https://test.example',hostname:''});
 assert.equal((await q).ok,false);assert(killed.includes(-old.pid));
 old.emit('exit',1);old.emit('error',new Error());old.stdout.write('https://later.trycloudflare.com\n');
 done({ok:true});deferred=null;await turn();assert.equal(state.tunnel.verified,false);assert.equal(timers.size,0);
 assert((await call('start')).ok);assert.equal(current(),old);
 await call('stop');
 const hung=call('start',{mode:'quick'});tick(30000);assert.equal((await hung).tunnel.status,'retrying');await call('stop');
 const err=call('start',{mode:'quick'});current().pid=undefined;current().emit('error',{code:'ENOENT'});
 assert.equal((await err).ok,false);assert.equal(timers.size,0);
 const quick=call('start',{mode:'quick'});current().emit('exit',1);await quick;tick(2000);
 current().stdout.write('https://next.trycloudflare.com\n');await turn();assert.equal(state.tunnel.publicUrl,'https://next.trycloudflare.com');
 await call('stop');
 assert.equal(timers.size,0);console.log('quick recovery, cancellation, stale events, external mode and missing binary passed');
 let handle,calls=0;
 vm.runInNewContext(fs.readFileSync('plugin/main.js','utf8'),{...sandbox,BroadcastChannel:class{},cindy:{
  node:{request:async({method,params})=>{assert.equal(method,'tunnel/configure');assert(params.bootstrap);calls++;return {ok:true}}},
  onHostMessage:fn=>handle=fn
 }});
 await turn();assert.equal(calls,1);
 for(const status of ['running','stopped','starting']) await handle({type:'event',name:'node-status',state:status});
 assert.equal(timers.size,0);
 for(const wait of [2000,4000,8000]){
  for(let i=0;i<2;i++)await handle({type:'event',name:'node-status',state:'crashed'});
  tick(wait);await turn();
 }
 assert.equal(calls,4);console.log('worker crash and duplicate event backoff passed');
})().finally(()=>fs.rmSync(home,{recursive:true,force:true}));
