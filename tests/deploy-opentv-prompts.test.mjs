import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopArchive, launchEnvironment, checkHealth } from '../scripts/opentv-desktop-paths.mjs';
import { patchProvider, providers } from '../scripts/opentv-diagnostics-build.mjs';
import { compilePrompt, install, patchBundle } from '../scripts/deploy-opentv-prompts.mjs';

test('compile literal prompts without evaluating expressions', () => {
  const compile = text => compilePrompt('sensitiveGuidance', 'export const sensitiveGuidance = ' + text + ';');
  assert.equal(JSON.parse(compile("['line 1', 'line 2'].join('\\n')").value), 'line 1\nline 2');
  assert.throws(() => compile("['text', runtime()].join(' ')"), /plain string/);
  assert.throws(() => compile("''"), /Empty/);
  assert.throws(() => compile("'unfinished"), /Invalid/);
});

test('a repeated deploy updates both prompts, including inline optimizer code, and rejects other changes', () => {
  const g = { name: 'sensitiveGuidance', original: "['old'].join(' ')", output: JSON.stringify("a\n'\"$&") };
  const f = { name: 'sensitiveFraming', original: "'old'", output: JSON.stringify('new') };
  for (const [file, source] of [
    ['chunk.mjs', 'const sensitiveGuidance = ' + g.original + '; const sensitiveFraming = ' + f.original + ';'],
    ['server/index.mjs', 'let guidance=input2.sensitive?(' + g.original + '):null;'],
  ]) {
    const fingerprint = createHash('sha256').update(source).digest('hex');
    const patch = (input, writer = g) => patchBundle(input, file, [writer, f], fingerprint);
    const next = patch(source);
    assert.ok(next.includes(g.output));
    if (file === 'chunk.mjs') assert.ok(next.includes(f.output));
    assert.equal(patch(next), next);
    assert.ok(patch(next, { ...g, output: '"later"' }).includes('"later"'));
    assert.throws(() => patch(next + ' unexpected'), /Unrecognized/);
  }
});

test('failure during replacement restores earlier files and preserves an external edit', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const changes = ['a', 'b'].map(file => ({ file, before: 'original', after: 'current' }));
  writeFileSync(join(dir, 'a'), 'original');
  writeFileSync(join(dir, 'b'), 'external');
  assert.throws(() => install(dir, changes), /Deployment failed/);
  assert.equal(readFileSync(join(dir, 'a'), 'utf8'), 'original');
  assert.equal(readFileSync(join(dir, 'b'), 'utf8'), 'external');
  writeFileSync(join(dir, 'b'), 'original');
  install(dir, changes);
  for (const { file } of changes) assert.equal(readFileSync(join(dir, file), 'utf8'), 'current');
});

test('stale launchers and a healthy desktop on the wrong drive cannot hide a split library', () => {
  const env = launchEnvironment({ opentv_projects_dir: 'C:/old', Path: 'keep' }, 'E:/OpenTV-Projects');
  assert.equal(env.Path, 'keep');
  assert.equal(env.opentv_projects_dir, undefined);
  assert.equal(env.OPENTV_PROJECTS_DIR, 'E:/OpenTV-Projects');
  assert.throws(() => launchEnvironment({}, 'C:/old'));
  const health = { ok: true, version: '0.1.13', pid: 123, projectsDir: 'E:/OpenTV-Projects' };
  checkHealth(health, 123);
  assert.throws(() => checkHealth(health, 124));
  assert.throws(() => checkHealth({ ...health, projectsDir: 'C:/old' }, 123));
  assert.throws(() => checkHealth({ ...health, projectsDir: undefined }, 123));
});

test('unknown desktop packages and provider changes are rejected before installation', () => {
  assert.throws(() => desktopArchive(Buffer.from('unknown')), /Unrecognized/);
  for (const spec of Object.values(providers)) {
    assert.throws(() => patchProvider('external edit', spec), /Unrecognized/);
  }
});

test('install preserves archive bytes, creates new modules exclusively and rolls back binary changes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = { file: 'app.asar', before: Buffer.of(0, 255), after: Buffer.of(200, 0, 127) };
  const helper = { file: 'writer.mjs', before: null, after: 'export {};' };
  writeFileSync(join(dir, archive.file), archive.before);
  install(dir, [helper, archive]);
  assert.deepEqual(readFileSync(join(dir, archive.file)), archive.after);
  assert.throws(() => install(dir, [{ file: archive.file, before: archive.after, after: archive.before }, helper]));
  assert.deepEqual(readFileSync(join(dir, archive.file)), archive.after);
  assert.equal(readFileSync(join(dir, helper.file), 'utf8'), helper.after);
});
