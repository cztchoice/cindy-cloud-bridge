const {chromium}=require('playwright-core'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
 try{
 for (const width of [320,480])for(const colorScheme of ['light','dark']){
 const p=await browser.newPage({viewport:{width,height:820},colorScheme});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>{
   const name=new URL(r.request().url()).pathname.slice(1);
   if(!['panel.html','panel.js','clients.js','settings.html','settings.js','panel.css'].includes(name))return r.abort();
   return r.fulfill({path:'plugin/'+name});
 });
 await p.addInitScript(version=>{
 window.pluginVersion=version;
 window.fetch=async()=>({ok:true});
 const status={version:window.pluginVersion,clients:[{name:'Gemini',mode:'execute',id:'cloud-bridge'},{name:'ChatGPT',id:'cloud-bridge-chatgpt',mode:'discuss'}],config:{tunnel:{mode:'named',hostname:'test.example.org'},allowedRoots:[]},tunnel:{status:'retrying',retryAt:Date.now()+2000,retryCount:2}};
 window.BroadcastChannel=class{postMessage(m){this.onmessage({data:{type:'bridge/reply',ok:true,reqId:m.reqId,data:{status,sessions:[],pending:[],projects:[]}}})}}
 },require('../plugin/ghost.json').version);
 for(const view of ['settings','panel']){
 await p.goto('https://ui.invalid/'+view+'.html');
 await p.waitForSelector('.client',{timeout:3000});
 if(view==='settings'){
  for(const mode of ['named','quick','external']){
   await p.selectOption('#tunnelMode',mode);
   assert.equal(await p.isVisible('#hostname'),mode!=='quick');assert.equal(await p.isVisible('#tunnelToken'),mode==='named');
  }
 }else{
 assert.equal(await p.textContent('#tunnelState'),'自动重连中');assert(await p.isDisabled('#copy'));assert(await p.isEnabled('#tunnelStop'));
 }
 assert.deepEqual(errors,[]);
 const w=await p.evaluate(()=>document.documentElement.scrollWidth);assert.equal(w,width,view+' '+w);
 }
 console.log(width,colorScheme,'settings + panel passed');await p.close();
 }
 }finally{await browser.close()}
})()
