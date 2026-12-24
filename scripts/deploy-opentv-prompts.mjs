import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const desktop = 'E:/Apps/OpenTV';
const installed = join(desktop, 'resources/app-server');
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
const hash = text => createHash('sha256').update(text).digest('hex');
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

function compileSources() {
  const other = git('diff', '--name-only', baseline, '--', 'server', 'shared', 'web/src')
    .split(/\r?\n/).filter(f => f && !Object.values(sources).includes(f));
  if (other.length) throw Error('Other source changes require a separate build: ' + other.join(', '));
  return Object.entries(sources).map(([name, file]) => {
    const original = compilePrompt(name, git('show', baseline + ':' + file));
    const current = compilePrompt(name, read(join(root, file)).replaceAll('\r\n', '\n'));
    if (current.rest !== original.rest) throw Error('Changes outside ' + name + ' need a separate build.');
    return { name, original: original.raw, output: current.value };
  });
}

export function patchBundle(input, file, prompts, fingerprint) {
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
  if (!count || hash(normalized) !== fingerprint) throw Error('Unrecognized desktop bundle: ' + file);
  return output;
}

function plan() {
  const prompts = compileSources();
  return Object.entries(bundles).map(([file, fingerprint]) => {
    const before = read(join(installed, file));
    const after = patchBundle(before, file, prompts, fingerprint);
    if (patchBundle(after, file, prompts, fingerprint) !== after) throw Error('Unstable output: ' + file);
    return { file, before, after };
  }).filter(change => change.before !== change.after);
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

function desktopRunning() {
  const status = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; if ((Get-Item 'E:/Apps/OpenTV/OpenTV.exe').VersionInfo.ProductVersion -ne '0.1.13.0') {throw 'Unexpected OpenTV version'}; " +
    "if ((Get-Process OpenTV -ErrorAction SilentlyContinue) -or (Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object {$_.CommandLine -match 'OpenTV[\\\\/]resources[\\\\/]app-server[\\\\/]server[\\\\/]index.mjs'})) {'running'} else {'closed'}",
  ], { encoding: 'utf8', windowsHide: true }).trim();
  if (!['closed', 'running'].includes(status)) throw Error('Unknown desktop state');
  return status === 'running';
}

function checkStartup() {
  const probe = String.raw`
    $deadline = (Get-Date).AddSeconds(45)
    do {
      $app = Get-Process OpenTV -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq 'E:\Apps\OpenTV\OpenTV.exe' }
      $ports = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue
      foreach ($port in $ports | Where-Object { $_.OwningProcess -in $app.Id }) {
        try {
          $reply = Invoke-RestMethod -TimeoutSec 2 -Uri ("http://127.0.0.1:" + $port.LocalPort + "/api/health?media=0")
          if ($reply.ok -and $reply.pid -eq $port.OwningProcess -and $reply.version -eq '0.1.13') { exit 0 }
        } catch { $reason = $_.Exception.Message }
      }
      Start-Sleep -Seconds 1
    } while ((Get-Date) -lt $deadline)
    throw "OpenTV startup not confirmed. Files on disk already verified. $reason"
  `;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
    windowsHide: true, stdio: 'inherit', timeout: 60000,
  });
  console.log('OpenTV 0.1.13 desktop API is healthy.');
}

async function deploy() {
  const changes = plan();
  console.log('Checked 7 desktop bundles. Files to update:', changes.length);
  if (process.argv.includes('--check')) return;
  if (changes.length) {
    const dir = join(backups, new Date().toISOString().replaceAll(':', '-'));
    console.log('Backup:', dir);
    for (const { file, before, after } of changes) {
      save(join(dir, 'before', file), before);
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
    const child = spawn(join(desktop, 'OpenTV.exe'), [], { cwd: desktop, detached: true, stdio: 'ignore' });
    child.unref();
  }
  checkStartup();
}

if (import.meta.main) await deploy();
