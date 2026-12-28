import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import {api,r} from 'file:///E:/OpenTV-Exports/storyboard7/api.mjs';
import {plan} from '../../scripts/deploy-opentv-prompts.mjs';
const overlay = process.argv.includes('--staged') ? plan().find(c=>c.file.includes('NodeParamDock'))?.after : null;
const id='proj-7c0ace6a', path='/projects/'+id+'/canvases/canvas-1', root = r.origin;
const initial=await api(path);
const doc=await api('/projects/'+id);
doc.activeCanvas=initial.canvas;doc.canvases=[initial.canvas];
const original=initial.canvas.nodes.find(n=>n.id==='writer');
original.data.scriptTreatment='sensitive';
delete original.data.sensitiveWriter;
const video=initial.canvas.nodes.find(n=>n.type==='video');
video.data.videoTreatment='sensitive';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--lang=zh-CN','--disable-background-networking','--disable-extensions']});
try{
const p=await b.newPage();await p.setViewport({width:1800,height:1100});await p.setRequestInterception(true);p.on('pageerror',e=>console.log('pageerror',e.message.slice(0,90)));
p.on('request',q=>{let u=new URL(q.url());if(['blob:','data:'].includes(u.protocol))return q.continue();
 if(u.origin!==root)return q.abort();
 if(overlay &&u.pathname.includes('NodeParamDock-'))return q.respond({contentType:'application/javascript',body:overlay});
 if(u.pathname.split('/').slice(2).join('/')==='projects/'+id)return q.respond({contentType:'application/json',body:JSON.stringify(doc)});
 if(u.pathname.split('/')[1]!=='api')return q.continue();
 if(u.pathname.split('/').slice(2).join('/')===path.slice(1)){
 if(q.method()==='PUT'){const data=JSON.parse(q.postData());initial.canvas.nodes=data.nodes??initial.canvas.nodes;initial.canvas.revision++;console.log('saved override',initial.canvas.nodes.find(n=>n.id==='writer').data.sensitiveWriter)}
 return q.respond({contentType:'application/json',body:JSON.stringify(initial)})}
 if(q.method()!=='GET')return q.respond({contentType:'application/json',body:'{}'});
 return q.continue({headers:{...q.headers(),'x-opentv-token':r.apiToken}})});
await p.goto(root+'/projects/'+id+'/canvas/canvas-1',{waitUntil:'domcontentloaded'});
const show=async id=>{let node='.react-flow__node[data-id="'+id+'"]';await p.waitForSelector(node,{timeout:7000});await wait(700);await p.evaluate(s=>document.querySelector(s)?.dispatchEvent(new MouseEvent('click',{bubbles:true})),node);await wait(350);if(!await p.$('[data-testid="dock-writer"]'))await p.click(node,{offset:{x:22,y:22}});await wait(420)};
const model='[data-testid="dock-models-btn"]', hint='[data-testid="dock-writer"]';
const state=()=>p.evaluate((m,h)=>[document.querySelector(m)?.textContent,document.querySelector(m)?.disabled,document.querySelector(h)?.textContent?.slice(0,100)],model,hint);
await show('writer');console.log('initial',await state());assert.match((await state())[0],/Flash Preview/);assert.equal((await state())[1],false);
await p.click(model);await wait(500);const list='[data-testid="dock-models-popover"]';
assert.equal((await p.$$(list+' .otv-seg-tab')).length,1);const changed=await p.$$eval(list+' button',els=>{const target=els.find(el=>!el.disabled&&el.innerText.includes('google/gemini-3.5-flash')&&!el.innerText.includes('lite'));if(!target)return false;target.click();return true});
assert.ok(changed);await wait(1300);console.log('after',await state());assert.match((await state())[2],/gemini-3.5-flash/);
await p.select('[data-testid="dock-script-treatment"]','normal');await wait(650);console.log('normal',await state());assert.equal((await state())[2],null);
await p.select('[data-testid="dock-script-treatment"]','sensitive');await wait(950);assert.match((await state())[2],/gemini-3.5-flash/);
await p.reload({waitUntil:'domcontentloaded'});await show('writer');console.log('reopened',await state());assert.match((await state())[2],/gemini-3.5-flash/);
await show(video.id);await p.select('[data-testid="dock-video-treatment"]','sensitive');await wait(420);console.log('video',await state());const select='[data-testid="dock-assistant-model"]';const option=await p.$eval(select,el=>[...el.options].find(o=>o.value!=='-1'&&!o.disabled)?.value);assert.ok(option);await p.select(select,option);await wait(600);assert.equal(await p.$eval(select,el=>el.value),option);assert.match((await state())[0],/H3/);console.log('video assistant changed, H3 retained');
}finally{await b.close()}
