import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { executorFile } from './opentv-diagnostics-build.mjs';

const dock = 'web/dist/assets/NodeParamDock-BnOFZF_P.js';

function compileFunctions(path, names) {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const parts = file.statements.filter(s => ts.isFunctionDeclaration(s) && names.includes(s.name?.text));
  if (parts.length !== names.length) throw Error('Writer helper missing: ' + path);
  return ts.transpileModule(parts.map(s => s.getText().replace(/^export /, '')).join('\n'), {
    fileName: path, compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'v.createElement' },
  }).outputText.replaceAll('\r\n', '\n');
}

const resolver = compileFunctions('shared/treatment.ts', ['resolveSensitiveWriter']);
const picker = compileFunctions('web/src/components/canvas/VideoTreatmentSelect.tsx', ['writerPresentation', 'WriterHint'])
  .replace('WriterHint({ node, models })', 'WriterHint({ node, models, copy })')
  .replace('const copy = useI18n().videoTreatment;', '')
  .replace('useAppStore(s => s.updateNode)', 'N(s => s.updateNode)')
  .replace('isModelAvailable(m)', 'Ot(m)');

function labels(locale, old = false) {
  const file = 'web/src/i18n/' + locale + '.ts';
  const source = old ? execFileSync('git', ['show', '4ac91887a6708710497c5ba108fe03802e7f7535:' + file],
    { cwd: import.meta.dirname, encoding: 'utf8' }) : readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const match = source.match(/videoTreatment: .*?writer: '([^']+)', assistant: '([^']+)'/);
  if (!match) throw Error('Missing writer translations in ' + file);
  return { writer: JSON.stringify(match[1]), assistant: JSON.stringify(match[2]) };
}
const oldZh = labels('zh', true), oldEn = labels('en', true);
const zh = labels('zh'), en = labels('en');

const edits = {
  [executorFile]: [
    ['writing.route==="sensitive"?sensitiveWriter:', 'writing.route==="sensitive"?resolveSensitiveWriter(effectiveNode.data.sensitiveWriter):', 2],
  ],
  'server/index.mjs': [
    ['sensitive:body.sensitive===true,', 'sensitive:body.sensitive===true,sensitiveWriter:body.sensitiveWriter,', 2],
    ['?sensitiveWriter:{}', '?resolveSensitiveWriter(input2.sensitiveWriter):{}', 2],
  ],
  [dock]: [
    ['modelTab:we,onModelTabChange:a=>', 'modelTab:we,onModelTabChange:flashWriter?void 0:a=>'],
    ['label:T.text.audio}].map(D=>', 'label:T.text.audio}].filter(D=>i||D.id===o).map(D=>'],
    ['onClick:()=>i(D.id)', 'onClick:()=>i?.(D.id)'],
    ['"dock-models-btn",disabled:flashWriter,onClick:', '"dock-models-btn",onClick:'],
    ['manualTreatment:treatmentState.treatment', 'sensitiveWriter:t.data.sensitiveWriter,manualTreatment:treatmentState.treatment'],
    ['translatePrompt({prompt:a,sensitive:', 'translatePrompt({prompt:a,sensitiveWriter:t.data.sensitiveWriter,sensitive:'],
    ['be=Yr(Ke,t.data.model,rn)', 'activeWriter=flashWriter?resolveSensitiveWriter(t.data.sensitiveWriter):void 0,{selectedWriter,writerLabel}=writerPresentation(activeWriter,[...Do,...P]),be=Yr(Ke,t.data.model,rn)'],
    ['flashWriter?sensitiveWriter.model:', 'flashWriter?activeWriter.model:'],
    ['flashWriter?sensitiveWriter.providerId:', 'flashWriter?activeWriter.providerId:'],
    ['flashWriter?"Gemini 3 Flash Preview":vn', 'flashWriter?writerLabel:vn'],
    ['localAgentModels:hn,currentModel:re,', 'localAgentModels:hn,currentModel:flashWriter?selectedWriter:re,'],
    ['Go(a,h),R&&je(R,"info")', 'Go(a,flashWriter?{sensitiveWriter:{model:a.id,providerId:a.providerId}}:h),R&&je(R,"info")'],
    ['e.jsx("div",{className:"otv-subtle","data-testid":"dock-writer",style:{padding:"0 var(--od-space-12)",fontSize:"var(--od-text-sm)"},children:flashWriter?(p?' + oldZh.writer + ':' + oldEn.writer + '):(p?' + oldZh.assistant + ':' + oldEn.assistant + ')})',
     'e.jsx(WriterHint,{node:t,models:Do,copy:{writer:p?' + zh.writer + ':' + en.writer + ',assistant:p?' + zh.assistant + ':' + en.assistant + '}})'],
  ],
};

export function writerPicker(source, file, restore) {
  if (!edits[file] || !source.includes('const sensitiveWriter =')) return source;
  const prefix = resolver + (file === dock ? picker : '');
  if (restore !== source.startsWith(prefix)) return source;
  let output = restore ? source.slice(prefix.length) : source;
  for (const [previous, next, count = 1] of edits[file]) {
    const from = restore ? next : previous;
    if (output.split(from).length - 1 !== count) throw Error('Unexpected writer binding in ' + file + ': ' + from.slice(0, 55));
    output = output.replaceAll(from, () => restore ? previous : next);
  }
  return restore ? output : prefix + output;
}
