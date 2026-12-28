import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { plan } from '../../scripts/deploy-opentv-prompts.mjs';
const dir = pathToFileURL('E:/Apps/OpenTV/resources/app-server/chunks/').href;
const changes = process.argv.includes('--staged') ? plan() : [];
const overlay = new Map(changes.filter(c=>c.file.endsWith('.mjs')).map(c=>[dir+c.file.split('/').pop(),c.after]));
const routes = {
  '../server/projects/store.ts':'chunk-RBTCM2M6.mjs',
  '../server/workflows/executor.ts':'chunk-BU3VDR2B.mjs',
  '../server/providers/compatible.ts':'chunk-V7FPSIHL.mjs',
  '../server/storyboard-diagnostic.ts':'storyboard-diagnostic.mjs',
};
registerHooks({
 resolve(s,ctx,next){if(routes[s])return {url:dir+routes[s],shortCircuit:true};
 if(s==='./storyboard-diagnostic.ts'||s==='./storyboard-diagnostic.mjs' && overlay.has(dir+'storyboard-diagnostic.mjs'))return {url:dir+'storyboard-diagnostic.mjs',shortCircuit:true};
 return next(s,ctx)},
 load(url,ctx,next){if(overlay.has(url))return {format:'module',source:overlay.get(url),shortCircuit:true};return next(url,ctx)}
});
await import('../../tests/storyboard-diagnostic.test.ts');
