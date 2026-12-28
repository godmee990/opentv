import fs from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const source = join(homedir(),'OpenTVProjects'), target='E:/OpenTV-Projects';
const hash = f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function inventory(root, path='', out={}){
 const p=join(root,path);
 const info=fs.lstatSync(p);
 assert.ok(!info.isSymbolicLink());
 if(info.isDirectory()){
   out[path]='directory';
   for(const child of fs.readdirSync(p).sort())inventory(root,join(path,child),out);
 } else {
   assert.ok(info.isFile());
   out[path]=hash(p);
 }
 return out;
}
const old=inventory(target), incoming=inventory(source), entries=fs.readdirSync(source);
for(const child of entries){
 assert.match(child,/^proj-[a-zA-Z0-9_-]+$/);
 if(fs.existsSync(join(target,child)))assert.deepEqual(inventory(join(target,child)),inventory(join(source,child)));
}
function inspect(root){
 let files=0, refs=0,absolute=0;
 const missing=new Set();
 for(const child of entries){
  const project=join(root,child);
  for(const f of fs.readdirSync(join(project,'canvases'))){
   if(!f.endsWith('.json'))continue;
   const text=fs.readFileSync(join(project,'canvases',f),'utf8');
   files++;
   if(/OpenTVProjects/i.test(text))absolute++;
   JSON.parse(text,(_,val)=>{
    if(val && typeof val==='object' && typeof val.relativePath==='string'){
      refs++;
      if(!fs.existsSync(join(root,val.sourceProjectId??val.projectId??child,val.relativePath)))missing.add(val.relativePath);
    }
    return val;
   });
  }
 }
 return {files,refs,absolute,missing:missing.size};
}
console.log('Preflight',entries.length,'projects',Object.values(incoming).filter(v=>v!=='directory').length,'files',inspect(source));
if(process.argv.includes('--copy')){
 execFileSync('powershell.exe',['-NoProfile','-Command', "if ((Get-Process OpenTV -ErrorAction SilentlyContinue) -or (Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object {$_.CommandLine -match 'OpenTV[\\\\/]resources[\\\\/]app-server[\\\\/]server[\\\\/]index.mjs'})) { exit 1 }"]);
 for(const child of entries){
  if(!fs.existsSync(join(target,child))){
    fs.cpSync(join(source,child),join(target,child),{recursive:true,force:false,errorOnExist:true,preserveTimestamps:true});
  }
 }
 assert.deepEqual(inventory(source),incoming);
 assert.deepEqual(inventory(target),{...old,...incoming});
 console.log('All SHA-256 checks passed, including',Object.values(old).filter(v=>v!=='directory').length,'existing files',inspect(target));
}
