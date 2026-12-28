import { desktopBaseline, diagnosticFile, diagnosticModule, executorFile, patchExecutor, patchProvider, providers } from './opentv-diagnostics-build.mjs';
import { writerPicker } from './opentv-writer-picker.mjs';
import { sensitiveWriter } from '../shared/treatment.ts';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { launchEnvironment, startupAnchor, startupPatch, checkHealth, exportsDir } from './opentv-desktop-paths.mjs';
import { existsSync, statSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';
import { ref2vaServer, ref2vaWeb, ref2vaModules, bindingServer, bindingWeb, bindingModules, centerV3Server, centerV3Web, centerV3Modules, centerV2Server, centerV2Web, centerV2Modules, centerV1Server, centerV1Web, centerV1Modules, combinedServer, combinedWeb, combinedModules, detailServer, detailWeb, detailModules, envelopeServer, envelopeWeb, envelopeModules, diagnosticsServer, diagnosticsWeb, diagnosticsModules, recheckServer, recheckWeb, recheckModules, authServer, authWeb, authModules, pickerServer, pickerWeb, pickerModules, previewServer, previewWeb, previewModules, leadsServer, leadsWeb, leadsModules, quickServer, quickWeb, quickModules, tagsServer, tagsWeb, tagsModules, modeModules, modeServer, modeWeb, dockModules, dockServer, dockWeb, flLoraModules, flLoraWeb } from './production-bundles.mjs';
import { draftModules, draftServer, draftWeb, loraModules, loraServer, loraWeb, independentModules, independentServer, independentWeb, freeformServer, freeformWeb, freeformModules, timedServer, timedWeb, timedModules, recoveryServer, recoveryWeb, recoveryModules, historyServer, historyWeb, historyModules, openingServer, openingWeb, openingModules, labModules, labServer, labWeb, integrationBase, h3Server, h3Web, previousServer, previousModules, productionServer, productionWeb, promptChanges, promptModules, storyboardServer, storyboardWeb, storyboardModules } from './production-bundles.mjs';

const root = resolve(import.meta.dirname, '..');
const desktop = 'E:/Apps/OpenTV';
const installed = join(desktop, 'resources');
const backups = 'E:/OpenTV-Exports/desktop-deploy';
const baseline = 'd009654a69d3fd478a411d7b1dffd69ec2b7511d';
const sources = {
  sensitiveGuidance: 'server/creative-decision.ts',
  sensitiveFraming: 'shared/storyboard-plan.ts',
};

// Fingerprints of the customized 0.1.13 bundles with the baseline prompts restored.
// Never replace this desktop's server or renderer with the older fork's full build.
const bundles = {
  'chunks/chunk-BU3VDR2B.mjs': '155c83af26960192adfc67061b207bb6d08cd0f08254976259c7c0ac3c56c8ed',
  'chunks/chunk-RBTCM2M6.mjs': '4fda2652864fd50e33c1cd028adcbc9a80a424a925d40aeb3dce1f74eb708e3d',
  'chunks/creative-decision.mjs': '046a6c663f6751cb955f974cfcd6af2c9fc59c92e44e78b9eb7ab9b14dda4215',
  'server/index.mjs': 'a8e134a9f04b583a391b85e6423a1c52973241b746d4651aa0bc6a810be6d28d',
  'web/dist/assets/NodeParamDock-BnOFZF_P.js': '828c6056acf0e082ba77f64aac32f50950159da6da13e74712cc65528f162d03',
  'web/dist/assets/timelinePreflight-DzH7Kyuj.js': 'e2c1b29b846e29552fac0366d10c705d111d5bbccc5176c07af9d0912c04defe',
  'web/dist/assets/video-order-inputs-CFOLJwoB.js': '9a9133a292999ac05064f2c07031f200cb7781b9a3c26edc19a0879ce0d82470',
};
const hash = text => text === null ? null : createHash('sha256').update(text).digest('hex');
const read = file => readFileSync(file, 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

export function compilePrompt(name, source) {
  const file = ts.createSourceFile(sources[name], source, ts.ScriptTarget.Latest, true);
  const expr = file.statements.find(s => ts.isVariableStatement(s) &&
    s.declarationList.declarations[0]?.name.getText() === name)?.declarationList.declarations[0].initializer;
  if (!expr || file.parseDiagnostics.length) throw Error('Invalid TypeScript or missing ' + name);
  const literal = node => {
    if (!ts.isStringLiteralLike(node)) throw Error(name + ' must use plain string literals');
    return node.text;
  };
  let value;
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.name.text === 'join' && ts.isArrayLiteralExpression(expr.expression.expression) &&
      expr.arguments.length === 1) {
    value = expr.expression.expression.elements.map(literal).join(literal(expr.arguments[0]));
  } else {
    value = literal(expr);
  }
  if (!value.trim()) throw Error('Empty prompt: ' + name);
  return { raw: expr.getText(), value: JSON.stringify(value), rest: source.slice(0, expr.getStart()) + source.slice(expr.end) };
}

export function compileSources(base = desktopBaseline) {
  const other = git('diff', '--name-only', base, '--', 'server', 'shared', 'web/src')
    .split(/\r?\n/).filter(f => f && !Object.values(sources).includes(f));
  if (other.length) throw Error('Other source changes require a separate build: ' + other.join(', '));
  return Object.entries(sources).map(([name, file]) => {
    const original = compilePrompt(name, git('show', (base === integrationBase ? base : baseline) + ':' + file));
    const current = compilePrompt(name, read(join(root, file)).replaceAll('\r\n', '\n'));
    if (current.rest !== original.rest) throw Error('Changes outside ' + name + ' need a separate build.');
    return { name, original: original.raw, output: current.value };
  });
}

function writerVersion(source, original) {
  const declaration = model => "const sensitiveWriter = { providerId: 'openrouter', model: '" + model + "' }";
  const oldWriter = declaration('google/gemini-3.5-flash');
  const newWriter = declaration(sensitiveWriter.model);
  const from = original ? newWriter : oldWriter;
  if (!source.includes(from)) return source;
  const previous = original ? 'Gemini 3 Flash Preview' : 'Gemini 3.5 Flash';
  const current = original ? 'Gemini 3.5 Flash' : 'Gemini 3 Flash Preview';
  return source.replace(from, original ? oldWriter : newWriter)
    .replaceAll('OpenRouter ' + previous, 'OpenRouter ' + current)
    .replace('flashWriter?"' + previous + '"', 'flashWriter?"' + current + '"');
}

export function patchBundle(input, file, prompts, fingerprint) {
  input = writerVersion(writerPicker(input, file, true), true);
  const sidecar = file === 'server/index.mjs' && input.includes(startupAnchor);
  if (sidecar) input = input.replace(startupPatch, startupAnchor);
  let normalized = input;
  let output = input;
  let count = 0;
  for (const { name, original, output: value } of prompts) {
    const prefix = file === 'server/index.mjs' && name === 'sensitiveGuidance'
      ? 'let guidance=input2.sensitive?(' : 'const ' + name + ' = ';
    const index = input.indexOf(prefix);
    if (index < 0) continue;
    const start = index + prefix.length;
    let previous = original;
    if (!input.startsWith(original, start)) {
      const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, input, undefined, start);
      if (scanner.scan() !== ts.SyntaxKind.StringLiteral) throw Error('Unknown prompt format in ' + file);
      previous = scanner.getTokenText();
      JSON.parse(previous);
    }
    const replace = (source, text) => source.replace(prefix + previous, () => prefix + text);
    normalized = replace(normalized, original);
    output = replace(output, value);
    count++;
  }
  const finish = source => writerPicker(writerVersion(source, false), file, false);
  if (file === executorFile && count) return finish(patchExecutor(normalized, output, fingerprint));
  if (!count || hash(normalized) !== fingerprint) throw Error('Unrecognized desktop bundle: ' + file);
  return finish(sidecar ? output.replace(startupAnchor, () => startupPatch) : output);
}

export function plan() {
  const sidecar = join(installed, 'app-server');
  const server = hash(readFileSync(join(sidecar, 'server/index.mjs')));
  const webHash = hash(readFileSync(join(sidecar, 'web/dist/index.html')));
  const bundle = new Map([
    [draftServer, [draftWeb, draftModules]],
    [modeServer, [modeWeb, modeModules]],
    [combinedServer, [combinedWeb, combinedModules]],
    [centerV1Server, [centerV1Web, centerV1Modules]],
    [centerV2Server, [centerV2Web, centerV2Modules]],
    [centerV3Server, [centerV3Web, centerV3Modules]],
    [bindingServer, [bindingWeb, bindingModules]],
    [ref2vaServer, [ref2vaWeb, ref2vaModules]],
    [detailServer, [detailWeb, detailModules]],
    [envelopeServer, [envelopeWeb, envelopeModules]],
    [diagnosticsServer, [diagnosticsWeb, diagnosticsModules]],
    [recheckServer, [recheckWeb, recheckModules]],
    [authServer, [authWeb, authModules]],
    [pickerServer, [pickerWeb, pickerModules]],
    [previewServer, [previewWeb, previewModules]],
    [leadsServer, [leadsWeb, leadsModules]],
    [quickServer, [quickWeb, quickModules]],
    [tagsServer, [tagsWeb, tagsModules]],
    [productionServer, [productionWeb, promptModules]],
    [dockServer, webHash === flLoraWeb ? [flLoraWeb, flLoraModules] : [dockWeb, dockModules]],
    [loraServer, [loraWeb, loraModules]],
    [independentServer, [independentWeb, independentModules]],
    [freeformServer, [freeformWeb, freeformModules]],
    [timedServer, [timedWeb, timedModules]],
    [recoveryServer, [recoveryWeb, recoveryModules]],
    [historyServer, [historyWeb, historyModules]],
    [storyboardServer, [storyboardWeb, storyboardModules]],
    [openingServer, [openingWeb, openingModules]],
    [labServer, [labWeb, labModules]],
    [h3Server, [h3Web, labModules]],
    [previousServer, ['876821c0e9c3757a62896b68c95034ec7b016b723757f648b56129c6dcb1f857', previousModules]],
  ]).get(server);
  if (bundle) {
    const [web, modules] = bundle;
    if (hash(readFileSync(join(installed, 'app.asar'))) !== '1949f4a539534b1035388cea65baa66bd04ba9a3d350e1b746a02bfd7f5c3155' ||
        webHash !== web) {
      throw Error('Unrecognized production desktop');
    }
    return promptChanges(sidecar, compileSources(integrationBase), modules).filter(c => c.before !== c.after);
  }
  const prompts = compileSources(integrationBase);
  const changes = Object.entries(bundles).map(([file, fingerprint]) => {
    const before = read(join(installed, 'app-server', file));
    const after = patchBundle(before, file, prompts, fingerprint);
    if (patchBundle(after, file, prompts, fingerprint) !== after) throw Error('Unstable output: ' + file);
    return { file: 'app-server/' + file, before, after };
  });
  for (const [file, spec] of Object.entries(providers)) {
    const before = read(join(installed, 'app-server', file));
    changes.push({ file: 'app-server/' + file, before, after: patchProvider(before, spec) });
  }
  const moduleFile = 'app-server/' + diagnosticFile;
  const path = join(installed, moduleFile);
  const compiled = diagnosticModule();
  if (existsSync(path) && read(path) !== compiled) throw Error('Unrecognized diagnostic module');
  if (!existsSync(path)) changes.unshift({ file: moduleFile, before: null, after: compiled });
  if (hash(readFileSync(join(installed, 'app.asar'))) !== '1949f4a539534b1035388cea65baa66bd04ba9a3d350e1b746a02bfd7f5c3155') {
    throw Error('Unrecognized OpenTV app.asar');
  }
  return changes.filter(change => change.before !== change.after);
}

function save(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data, { flag: 'wx' });
  if (read(file) !== data) throw Error('Write verification failed: ' + file);
}

export function install(directory, changes) {
  const written = [];
  try {
    for (const change of changes) {
      const target = join(directory, change.file);
      if (change.before === null) {
        save(target, change.after);
        continue;
      }
      if (read(target) !== change.before) throw Error('File changed during deployment: ' + target);
      const temp = target + '.' + randomUUID() + '.tmp';
      save(temp, change.after);
      renameSync(temp, target);
      written.push(change);
      if (read(target) !== change.after) throw Error('Read-back failed: ' + target);
    }
  } catch (error) {
    const failures = [error];
    for (const { file, before } of written.reverse()) {
      try {
        const target = join(directory, file);
        writeFileSync(target, before);
        if (read(target) !== before) throw Error('Restore failed: ' + target);
      } catch (restoreError) {
        failures.push(restoreError);
      }
    }
    throw new AggregateError(failures, 'Deployment failed. Check the backup before retrying.');
  }
}

export function desktopRunning() {
  const status = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; if ((Get-Item 'E:/Apps/OpenTV/OpenTV.exe').VersionInfo.ProductVersion -ne '0.1.13.0') {throw 'Unexpected OpenTV version'}; " +
    "if ((Get-Process OpenTV -ErrorAction SilentlyContinue) -or (Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object {$_.CommandLine -match 'OpenTV[\\\\/]resources[\\\\/]app-server[\\\\/]server[\\\\/]index.mjs'})) {'running'} else {'closed'}",
  ], { encoding: 'utf8', windowsHide: true }).trim();
  if (!['closed', 'running'].includes(status)) throw Error('Unknown desktop state');
  return status === 'running';
}

function launchSettings() {
  const configured = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Environment]::GetEnvironmentVariable('OPENTV_PROJECTS_DIR','User')",
  ], { encoding: 'utf8', windowsHide: true }).trim();
  const env = launchEnvironment({}, configured);
  for (const dir of [env.OPENTV_PROJECTS_DIR, exportsDir]) {
    if (!statSync(dir).isDirectory()) throw Error('Unavailable directory: ' + dir);
  }
  return env;
}

function checkStartup() {
  const probe = String.raw`
    $ErrorActionPreference = 'Stop'
    $deadline = (Get-Date).AddSeconds(45)
    do {
      try {
        $rt = Get-Content -Raw -Encoding utf8 "$HOME/.opentv/runtime.json" | ConvertFrom-Json
        $owner = (Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort $rt.port).OwningProcess
        if ($owner -eq $rt.pid -and (Get-Process -Id $owner).Path -eq 'E:\Apps\OpenTV\OpenTV.exe') {
          $reply = Invoke-RestMethod -TimeoutSec 2 -MaximumRedirection 0 -Headers @{'X-OpenTV-Token'=$rt.apiToken} -Uri ("http://127.0.0.1:" + $rt.port + "/api/health?media=0")
          $reply | Select-Object ok,pid,projectsDir,version,@{n='owner';e={$owner}} | ConvertTo-Json -Compress
          exit 0
        }
      } catch { $reason = $_.Exception.Message }
      Start-Sleep -Seconds 1
    } while ((Get-Date) -lt $deadline)
    throw "OpenTV startup not confirmed. $reason"
  `;
  const reply = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
    encoding: 'utf8', windowsHide: true, timeout: 60000,
  }));
  checkHealth(reply, reply.owner);
  console.log('OpenTV', reply.version, 'PID', reply.pid, reply.projectsDir);
}

async function deploy() {
  const env = launchSettings();
  const changes = plan();
  console.log('Checked desktop files. Files to update:', changes.length);
  if (process.argv.includes('--check')) return;
  if (changes.length) {
    const dir = join(backups, new Date().toISOString().replaceAll(':', '-'));
    console.log('Backup:', dir);
    for (const { file, before, after } of changes) {
      if (before !== null) save(join(dir, 'before', file), before);
      const stage = join(dir, 'stage', file);
      save(stage, after);
      execFileSync(process.execPath, ['--check', stage]);
    }
    save(join(dir, 'manifest.json'), JSON.stringify(changes.map(({ file, before, after }) =>
      ({ file, before: hash(before), after: hash(after) })), null, 2));
    if (desktopRunning()) {
      console.log('Save your work and quit OpenTV. Waiting up to 5 minutes. No tasks will be interrupted.');
      const deadline = Date.now() + 300000;
      while (desktopRunning()) {
        if (Date.now() > deadline) throw Error('OpenTV is still running. No files changed.');
        await delay(1500);
      }
    }
    const latest = plan();
    if (changes.length !== latest.length || changes.some(({ file, before, after }, i) =>
      file !== latest[i].file || before !== latest[i].before || after !== latest[i].after)) {
      throw Error('Source or installation changed. Run again.');
    }
    install(installed, changes);
    console.log('Installed and verified', changes.length, 'files.');
  }
  if (!desktopRunning()) {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $env:OPENTV_PROJECTS_DIR='" + env.OPENTV_PROJECTS_DIR +
      "'; $env:OPENTV_EXPORTS_DIR='" + exportsDir + "'; Start-Process -FilePath 'E:/Apps/OpenTV/OpenTV.exe' -WorkingDirectory 'E:/Apps/OpenTV'",
    ], { windowsHide: true });
  }
  checkStartup();
}

if (import.meta.main) await deploy();
