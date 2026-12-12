if (process.platform === 'win32') throw Error('Run this isolated test on macOS or Linux.');
const assert = require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'bridge-test-'));
process.env.TMPDIR=dir;
process.env.HOME=dir;
assert.equal(require('node:os').homedir(),dir);
const root=path.join(fs.realpathSync(dir),'sample');
fs.mkdirSync(root);
const sessions=[{id:'one',workingDir:root},{id:'private',workingDir:root},{id:'other',workingDir:dir}];
let lastSearch;
const sandbox={root,Buffer,require,console,process,setTimeout,clearTimeout,cindy:{host:{call:async(_,tool,p)=>{
 if(tool==='list_sessions')return {sessions:sessions.filter(s=>!p.workdir||p.workdir===s.workingDir)};
 if(tool==='get_chat_history')return {messages:[{content:p.cursor||'page1'}],nextCursor:'page2'};
 if(tool==='search_chat_history'){lastSearch=p.session_ids;return {hits:[{sessionId:'one'},{sessionId:'private'}]}}
 throw Error(tool)
}}}};
const code=fs.readFileSync('plugin/node/worker.cjs','utf8').split('const server = createServer();')[0];
vm.runInNewContext(code+'\nthis.api={setSharing,callTool,saveConfig,state,loadConfig}; requestHost=async(name,p)=>({task_id:p.taskId||"new",workdir:root});',sandbox);
const {setSharing,callTool,saveConfig,state,loadConfig}=sandbox.api;
let checks=0;
async function call(n,a={},err){
 const result=await callTool(n,a);
 const parsed=JSON.parse(result.content[0].text);
 assert.equal(parsed.error,err,JSON.stringify(parsed).slice(0,200));
 checks++; return parsed
}
(async()=>{
 saveConfig({enableWrite:true});
 assert.equal((await call('list_sessions')).count,0);
 await setSharing({sessionId:'one',scope:'project',mode:'discuss'});
 sessions.push({id:'later',workingDir:root});
 assert.equal((await call('list_sessions')).count,2);
 await setSharing({sessionId:'private',mode:'off'});
 await setSharing({sessionId:'one',scope:'project',mode:'discuss',future:true});
 assert.equal((await call('list_sessions')).count,2);
 assert.equal((await call('get_project_context',{workdir:root})).recent.length,2);
 assert.equal((await call('search_context',{query:'x'})).hits.length,1);
 assert.equal(lastSearch.join(','),'later,one');
 await call('get_context',{session_id:'private'},'E_NOT_AUTHORIZED');
 assert.equal((await call('get_context',{session_id:'later',cursor:'page2'})).messages[0].text,'page2');
 await call('send_to_session',{session_id:'one',message:'test'},'E_NOT_AUTHORIZED');
 const write={workdir:root,path:'x',content:'x'};
 await call('write_file',write,'E_READ_ONLY');
 await setSharing({sessionId:'one',scope:'project',mode:'off'});
 await call('list_dir',{workdir:root},'E_NO_ROOTS');
 await setSharing({sessionId:'one',mode:'chat'});
 await call('list_dir',{workdir:root},'E_NO_ROOTS');
 await setSharing({sessionId:'one',mode:'execute',hours:1});
 await call('list_dir',{workdir:root});
 state.config.shares.find(s=>s.id==='one').until=1;
 await call('list_dir',{workdir:root},'E_NO_ROOTS');
 await call('get_context',{session_id:'one'},'E_NOT_AUTHORIZED');
 await call('dispatch_task',{prompt:'x',permission_mode:'bypassPermissions'},'E_PERMISSION');
 await call('dispatch_task',{prompt:'x'});
 sessions.push({id:'new',workingDir:root});
 state.config=loadConfig();
 assert.equal((await call('list_projects')).tasks.length,1);
 assert.equal((await call('continue_task',{task_id:'new',prompt:'x'})).task_id,'new');
 await call('archive_task',{task_id:'new'});
 await call('get_task',{task_id:'new'},'E_NOT_AUTHORIZED');
 saveConfig({allowedRoots:[root]});
 fs.symlinkSync(dir,path.join(root,'out'));
 await call('write_file',{...write,path:'out/new/x'},'E_PERM');
 await call('write_file',write);
 for(const x of ['cloud-bridge','.cloud-bridge']){
   const stateDir=path.join(dir,x);
   fs.mkdirSync(stateDir,{recursive:true});
   saveConfig({allowedRoots:[stateDir]});
   await call('list_dir',{workdir:stateDir},'E_PERM');
 }
 console.log('passed',checks)
})().finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
