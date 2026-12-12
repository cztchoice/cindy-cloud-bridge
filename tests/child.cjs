if (process.platform === 'win32') throw Error('Run this isolated test on macOS or Linux.');
const {spawn}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),net=require('node:net');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-child-'));
const exe=path.join(home,'cloudflared');
fs.writeFileSync(exe,'#!'+process.execPath+'\n'+`
const fs=require('fs'),p=process.env.HOME+'/runs';
fs.appendFileSync(p,process.pid+'\\n');
if(fs.readFileSync(p,'utf8').trim().split('\\n').length===1)process.exit(3);
setInterval(()=>{},1000);`,{mode:0o700});
let worker,id=0;
function rpc(name,params={}){return new Promise((resolve,reject)=>{
  worker.stdout.once('data',d=>{const r=JSON.parse(d);if(r.error)reject(Error(r.error.message));else resolve(r.result)});
  worker.stdin.write(JSON.stringify({id:++id,method:'tunnel/'+name,params})+'\n')
})}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;listener.close();
 worker=spawn(process.execPath,['plugin/node/worker.cjs'],{env:{PATH:home,HOME:home,TMPDIR:home,CLOUD_BRIDGE_PORT:String(port)},stdio:['pipe','pipe','inherit']});
 const first=await rpc('start',{mode:'quick'});assert.equal(first.tunnel.status,'retrying');
 let second;
 for(let i=0;i<80;i++){
   await pause(100);second=await rpc('status');
   if(second.pid && fs.readFileSync(path.join(home,'runs'),'utf8').trim().split('\n').length===2)break;
 }
 assert(second.pid);assert.equal(second.status,'starting');
 const pids=fs.readFileSync(path.join(home,'runs'),'utf8').trim().split('\n').map(Number);
 assert.equal(pids.length,2);assert.equal(second.pid,pids[1]);assert.notEqual(pids[0],pids[1]);
 await rpc('stop');await pause(2250);
 assert.throws(()=>process.kill(second.pid,0),{code:'ESRCH'});
 assert.equal((await rpc('status')).status,'stopped');
 assert.equal(fs.readFileSync(path.join(home,'runs'),'utf8').trim().split('\n').length,2);
 console.log('real subprocess test: exited 3, relaunched with new pid, stopped without restart');
})().finally(async()=>{if(worker){const done=new Promise(r=>worker.once('exit',r));worker.stdin.end();await done}fs.rmSync(home,{recursive:true,force:true})});
