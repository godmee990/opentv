import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

export const diagnosticBaseline = 'eb323614acbde6562c64845a3dc7bd31b169cc7f';
export const executorFile = 'chunks/chunk-BU3VDR2B.mjs';
export const diagnosticFile = 'chunks/storyboard-diagnostic.mjs';
const hash = data => createHash('sha256').update(data).digest('hex');

function compile(name) {
  const file = new URL('../server/' + name + '.ts', import.meta.url);
  const source = readFileSync(file, 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true },
  }).outputText.replaceAll('\r\n', '\n');
}

export function diagnosticModule() {
  return compile('storyboard-diagnostic');
}

function inline(name) {
  return compile(name).replace(/^import .*$/gm, '').replaceAll('export ', '').trim();
}

function replace(source, from, to) {
  if (!from || source.split(from).length !== 2) throw Error('Missing or ambiguous anchor: ' + from.slice(0, 60));
  return source.replace(from, () => to);
}

function upgradeExecutor(source) {
  let output = replace(source, 'constructor(store,providers,retention={},tracker,onFailure){',
    'constructor(store,providers,retention={},tracker,onFailure,diagnosticDirectory=storyboardDirectory(store.projectsRoot)){this.diagnosticDirectory=diagnosticDirectory;');
  for (const [start, end, name] of [
    ['async function storyboardWriting(', 'import {requireDecision}', 'storyboard'],
    ['function extractJsonObject(', 'var CancelledNodeRun', 'storyboard-parser'],
  ]) {
    output = replace(output, output.slice(output.indexOf(start), output.indexOf(end)), inline(name) + '\n');
  }
  const parts = output.split('await storyboardWriting(');
  if (parts.length !== 3) throw Error('Unexpected writer count');
  for (const index of [1, 2]) {
    const part = parts[index];
    const start = part.indexOf('let res=await this.providers.generateText(');
    const end = part.indexOf('writing.route==="sensitive")', part.indexOf('parsed=parseShotsFromLlm(')) +
      'writing.route==="sensitive")'.length;
    const body = part.slice(start, end);
    let run = replace(body, 'generateText({', 'generateText(storyboardRequest({');
    run = replace(run, 'signal:controller.signal});', 'signal:controller.signal}));');
    run = replace(run, index === 1 ? 'let parsed=parseShotsFromLlm(' : ',parsed=parseShotsFromLlm(',
      ';return parseShotsFromLlm(');
    parts[index] = replace(part, body, 'let parsed=await diagnoseStoryboard(this.diagnosticDirectory,' +
      '{jobId,projectId:project.id,canvasId:canvas.id,nodeId,treatment,route:writing.route},async()=>{' + run + '})');
  }
  return 'import {diagnoseStoryboard,storyboardDirectory,storyboardRequest,storyboardCause,storyboardFailure} from "./storyboard-diagnostic.mjs";\n' +
    parts.join('await storyboardWriting(');
}

export function patchExecutor(normalized, output, originalHash) {
  const expected = 'b04aed51a79843c25abee95e7828183fd2df3974f58f7c73abe00c47086f68a6';
  if (hash(normalized) === expected) return output;
  if (hash(normalized) !== originalHash) throw Error('Unrecognized executor');
  const next = hash(upgradeExecutor(normalized));
  if (next !== expected) throw Error('Unexpected compiled executor: ' + next);
  return upgradeExecutor(output);
}

export const providers = {
  'chunks/chunk-N2FGQYIE.mjs': {
    before: '673e5e565076ebc47bb46a1c51221f9e998e1863dd10a7ee906da6f6436ea694',
    after: '5971f9f167ba151acf6ade1984db6973c3be441d6632f0214a77447d2fe8eac4',
    imports: 'storyboardResolved',
    edits: [['checkProviderSupport(provider,"text"),req.authorizeText',
      'storyboardResolved(model.id,provider.id),checkProviderSupport(provider,"text"),req.authorizeText']],
  },
  'chunks/chunk-V7FPSIHL.mjs': {
    before: '739fd08126c00f89f3e344987abe7806fde2575cb8f395894a2647bf5650c2d0',
    after: '34974f196327653ba5c833c971ba4794476c2c926c81e2b0f7e1612c2a07a4fb',
    imports: 'storyboardResponse,storyboardCause',
    edits: [
      ['response=await request(url,{method:"POST",headers,body:JSON.stringify({model:opts.model,messages:',
        'response=(storyboardCause("network"),await request(url,{method:"POST",headers,body:JSON.stringify({model:opts.model,messages:'],
      ['});if(currentGeneration()?.textResponse(response.status),!response.ok)',
        '}));storyboardCause(response.ok?"invalid_json":"http_error");if(currentGeneration()?.textResponse(response.status),!response.ok)'],
      ['let json=await response.json();if(json?.error!=null&&opts.httpError)',
        'let json=await response.json();storyboardCause(json?.error!=null?"provider_error":"local_validation");storyboardResponse(json);if(json?.error!=null&&opts.httpError)'],
    ],
  },
};

export function patchProvider(source, spec) {
  if (hash(source) === spec.after) return source;
  if (hash(source) !== spec.before) throw Error('Unrecognized provider bundle');
  const patched = spec.edits.reduce((text, [from, to]) => replace(text, from, to), source);
  const output = 'import {' + spec.imports + '} from "./storyboard-diagnostic.mjs";\n' + patched;
  if (hash(output) !== spec.after) throw Error('Unexpected provider output: ' + hash(output));
  return output;
}
