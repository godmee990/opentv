import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, readdirSync, statSync } from 'node:fs';
import { checkBudgets } from '../desktop/scripts/budgets.cjs';
import { join, resolve } from 'node:path';
import { labRevision, dockRevision, modeRevision, centerRevision as desktopRevision, directorRevision, ref2vaRevision, integrationBase as templatesRevision, bindingRevision, tagsRevision } from './production-bundles.mjs';
import { compilePrompt } from './deploy-opentv-prompts.mjs';

const root = resolve(import.meta.dirname, '..');
const release = '20bbb2d7fe05c221f48f1fe781e0d7351ec35486';
const integrationBase = '5566017cfa58759e741994790ec89c6860fd36a3';
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, windowsHide: true, stdio: 'inherit' });
const read = path => readFileSync(path, 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const write = (path, text) => writeFileSync(path, text);

function prepare(dir) {
  const tree = git('merge-tree', '--write-tree', '-Xtheirs', integrationBase, release);
  if (tree !== '4ad6dc41f8e6699aedd40bd897188d837c383bcc') throw Error('Unexpected desktop source tree');
  if (existsSync(join(dir, 'server'))) throw Error('Use a fresh build directory');
  mkdirSync(dir, { recursive: true });
  const archive = join(dir, 'source.tar');
  run(root, 'git', 'archive', '-o', archive, tree);
  run(dir, 'tar', '-xf', archive);
  run(dir, 'git', 'apply', '--no-index', join(root, 'scripts/opentv-0.1.13.patch'));
  const tools = join(dir, 'server/desktop-tools.ts');
  write(tools, "import { existsSync } from 'node:fs';\nimport { configureDesktopPaths } from '../scripts/opentv-desktop-paths.mjs';\n" +
    read(tools).replace('  const desktop = env.', '  configureDesktopPaths(env, existsSync);\n  const desktop = env.'));
  for (const [name, file] of [['sensitiveGuidance', 'server/creative-decision.ts'], ['sensitiveFraming', 'shared/storyboard-plan.ts']]) {
    const path = join(dir, file);
    const source = read(path);
    const { raw } = compilePrompt(name, source);
    const prefix = 'OPENTV_' + name + '_';
    write(path, source.replace(raw, () => 'String("' + prefix + '").slice(' + prefix.length + ')'));
  }
  run(dir, 'git', 'apply', '--no-index', join(root, 'scripts/opentv-h3-0.1.13.patch'));
  const lab = join(dir, 'model-lab.patch');
  run(root, 'git', 'diff', '--output=' + lab, '9c487082e28d2d104f62a6189786be910071e19e', labRevision,
    '--', 'server', 'shared', 'web/src');
  run(dir, 'git', 'apply', '--no-index', lab);
  run(dir, 'git', 'apply', '--no-index', join(root, 'scripts/opentv-opening-0.1.13.patch'));
  const storyboard = join(dir, 'storyboard.patch');
  const executor = join(dir, 'server/workflows/executor.ts');
  const baseline = '3c15ac3e8a7a3f189ca4fb873bc707c8c6b8fb3f';
  const old = read(executor).replaceAll('\r\n', '\n');
  const start = old.indexOf("      } else if (effectiveNode.type === 'script') {\n        if (manualScript)");
  const end = old.indexOf("      } else if (effectiveNode.type === 'image')", start);
  if (start < 0 || end < 0) throw Error('Desktop writer changed');
  const upstream = git('show', baseline + ':server/workflows/executor.ts');
  const writer = upstream.match(/      \} else if \(effectiveNode.type === 'script'\) \{\n        if \(effectiveNode.data.scriptShots[\s\S]*?(?=      \} else if \(effectiveNode.type === 'image'\))/)?.[0];
  if (!writer) throw Error('Missing storyboard writer');
  write(executor, (old.slice(0, start) + writer + old.slice(end)).replaceAll('\n', '\r\n'));
  run(root, 'git', 'diff', '-U1', '--output=' + storyboard, baseline, 'c57c27025ab6f2fb24d55af39e5546176f9d6a14', '--', 'server', 'shared', 'web/src');
  write(storyboard, read(storyboard).replace('{copy.fast}', '{treatment.fast}')
    .replace('{copy.runIndependent}</Button> : !hasVideo', '{treatment.runIndependent}</Button> : !hasVideo'));
  run(dir, 'git', 'apply', '--no-index', storyboard);
  const adapted = read(executor).replaceAll('\r\n', '\n')
    .replace("effectiveNode.type === 'script' && effectiveNode.data.scriptShots?.length && modeLower === 'manual'", 'manualScript')
    .replace('upstream.referenceImagePaths.length, signal, effectiveNode.data.prompt', 'inputs!.upstream.referenceImagePaths.length, signal, effectiveNode.data.prompt')
    .replace('res.text, shotName,', 'res.text, (await this.store.creationNames(options.locale)).shot,')
    .replace(/parsed.shots,(\s+upstreamRefImageNodeIds)/, 'parsed.shots, await this.store.creationNames(options.locale),$1');
  write(executor, adapted);
  const drafts = '72feb038c566acf94d8d209109412c706719a060';
  const lora = join(dir, 'lora.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + lora, 'cfc9d2f86feb89030744c0f005922d942964d4e3', drafts,
    '--', 'server', 'shared', 'web/src', ':!server/index.ts', ':!server/workflows/executor.ts', ':!server/workflows/editor-shots.ts',
    ':!web/src/components/canvas/NodeParamDock.tsx', ':!web/src/store/workflowActions.ts');
  run(dir, 'git', 'apply', '--no-index', lora);
  run(dir, 'git', 'apply', '--no-index', join(root, 'scripts/opentv-lora-0.1.13.patch'));
  const fl = join(dir, 'fl-lora.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + fl, drafts, dockRevision,
    '--', 'server', 'shared', 'web/src', ':!server/providers/local-video.ts', ':!server/providers/store.ts', ':!server/workflows/executor.ts');
  run(dir, 'git', 'apply', '--no-index', fl);
  run(dir, 'git', 'apply', '--no-index', join(root, 'scripts/opentv-fl-lora-0.1.13.patch'));
  const modes = join(dir, 'h3-mode.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + modes, dockRevision, modeRevision,
    '--', 'server/workflows/executor.ts', 'shared', 'web/src');
  write(modes, read(modes).replace(" import { getOrderedIncomingEntries } from '../../shared/media-refs.ts';\n", '')
    .replace(" \n+    get().pushHistorySnapshot();\n+    trackUiClick('canvas_create', 'connect_nodes'",
      "     nodesWorking = reconnectScriptShots(nodesWorking, srcNode, tgtNode);\n+    get().pushHistorySnapshot();\n+    trackUiClick('canvas_create', 'connect_nodes'"));
  run(dir, 'git', 'apply', '--no-index', '--recount', modes);
  const mentions = join(dir, 'h3-mentions.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + mentions, modeRevision, tagsRevision,
    '--', 'server', 'shared', 'web/src');
  write(mentions, read(mentions).replace(" import { getOrderedIncomingEntries } from '../../shared/media-refs.ts';\n", '')
    .replace('           const res = await this.providers.generateVideo({',
      '           const draft = { id: orderId, jobId, canvasId: canvas.id, nodeId, inputKey, imageInputs, completionDigest: guarded ? receipt.completionDigest : undefined };'));
  run(dir, 'git', 'apply', '--no-index', '--recount', mentions);
  const quick = join(dir, 'quick.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + quick, tagsRevision, desktopRevision,
    '--', 'server', 'shared', 'web/src', 'web/vite.config.ts', ':!web/src/api/client.ts');
  write(quick, read(quick).replace('selections: {} }, undefined, () => set(', 'selections: {} }, undefined, undefined, undefined, () => set('));
  run(dir, 'git', 'apply', '--no-index', quick);
  const director = join(dir, 'director.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + director, desktopRevision, directorRevision,
    '--', 'server', 'shared', 'web/src', ':!server/index.ts', ':!server/workflows/execution-guard.ts',
    ':!server/workflows/executor.ts', ':!server/workflows/run-review.ts');
  run(dir, 'git', 'apply', '--no-index', director, join(root, 'scripts/opentv-director-0.1.13.patch'));
  const binding = join(dir, 'lora-binding.patch');
  run(root, 'git', 'diff', '--output=' + binding, directorRevision, bindingRevision,
    '--', 'server', 'shared', 'web/src');
  run(dir, 'git', 'apply', '--no-index', binding);
  const ref2va = join(dir, 'ref2va.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + ref2va, bindingRevision, ref2vaRevision,
    '--', 'server', 'shared', 'web/src');
  write(ref2va, read(ref2va)
    .replace(' import { workflowEditOrders }', ' import { isVideoEditOrder, workflowEditOrders }')
    .replace("   | 'video_ref_missing_image'\n", "   | 'video_ref_missing_image' | 'video_ref_single_image'\n"));
  run(dir, 'git', 'apply', '--no-index', ref2va);
  const templates = join(dir, 'director-templates.patch');
  run(root, 'git', 'diff', '-U1', '--output=' + templates, ref2vaRevision, templatesRevision,
    '--', 'server', 'shared', 'web/src');
  run(dir, 'git', 'apply', '--no-index', templates);
  const client = join(dir, 'web/src/api/client.ts');
  write(client, read(client)
    .replace("mediaChoice?: import('@shared/media-retry').MediaChoice,", "mediaChoice?: import('@shared/media-retry').MediaChoice, onSubmitted?: (job: WorkflowJob) => void,")
    .replace(/(confirmation, confirmedVideoOrderId, locale, mediaChoice }\),\s+})\);/, '$1, onSubmitted);'));
}

function build(dir) {
  const desktop = join(dir, 'desktop');
  const script = read(join(desktop, 'scripts/build.mjs'));
  const section = (start, end) => {
    const from = script.indexOf(start), to = script.indexOf(end, from);
    if (from < 0 || to <= from) throw Error('Desktop build changed');
    return script.slice(from, to);
  };
  const sidecar = [
    "import { build } from 'esbuild';",
    "import { resourceDeliveryOrigin } from '@powerformer/prism-client/contract';",
    "import { testEndpointDefine } from '../../shared/test-endpoints.ts';",
    "import { dirname, join } from 'node:path';",
    "import { copyFile, readFile, writeFile } from 'node:fs/promises';",
    "import roots from '../config/runtime-config-roots.json' with { type: 'json' };",
    "const environment = { define: { __OPENTV_DESKTOP_ENV__: JSON.stringify({environment:'prod',testChannel:false}) } };",
    "const desktopDefines = {__OPENTV_UPDATE_CHANNEL__: JSON.stringify('stable')};",
    "const channel = 'stable', rootSpki = roots.stable;",
    section('const common =', 'const desktopDefines =').replace("sourcemap: 'external'", 'sourcemap: false'),
    section('const { metafile }', "await stageSkills('.stage')"),
    section("await writeFile('.stage/startup-files.json'", 'const mainEntries ='),
    section('const config = Object.keys(metafile.inputs)', '// Desktop does not support pi'),
  ].join('\n');
  write(join(desktop, 'scripts/production-sidecar.mjs'), sidecar);
  run(dir, process.execPath, 'node_modules/vite/bin/vite.js', 'build', '--config', 'web/vite.config.ts');
  run(desktop, process.execPath, 'scripts/production-sidecar.mjs');
  const output = join(desktop, '.stage');
  cpSync(join(dir, 'web/dist'), join(output, 'web/dist'), { recursive: true });
  const total = files => files.reduce((sum, file) => sum + statSync(join(output, file)).size, 0);
  const assets = Array.from(read(join(output, 'web/dist/index.html')).matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g),
    match => 'web/dist/' + match[1]);
  checkBudgets('production-desktop', {
    entryJs: total(assets.filter(file => file.endsWith('.js'))),
    entryCss: total(assets.filter(file => file.endsWith('.css'))),
    serverEntry: total(['server/index.mjs']),
    serverStartup: total(JSON.parse(read(join(output, 'startup-files.json')))),
    serverChunks: total(readdirSync(join(output, 'chunks')).filter(f => f.endsWith('.mjs')).map(f => 'chunks/' + f)),
  });
  for (const file of readdirSync(output, { recursive: true })) {
    if (file.endsWith('.mjs') || file.endsWith('.js')) {
      const path = join(output, file);
      if (read(path).includes('OPENTV_sensitive')) console.log('Prompt module', file);
    }
  }
}

if (import.meta.main) {
  const dir = resolve(process.argv[2]);
  if (process.argv[3] === 'prepare') prepare(dir);
  else if (process.argv[3] === 'build') build(dir);
  else throw Error('Choose prepare or build');
}
