import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
