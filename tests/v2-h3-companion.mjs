import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const { validate, buildGraph } = await import(pathToFileURL(process.argv[2]).href);
const workflow = JSON.parse(readFileSync(process.argv[3], 'utf8'));

test('text-only Ref2VA bypasses the reference pack and retains the LoRA gate', () => {
  const body = new FormData();
  body.set('prompt', 'Rain');
  body.set('references_json', '{"references":[]}');
  body.set('loras', '[]');
  const { prompt, references, loras } = validate(body, []);
  const graph = buildGraph(workflow, prompt, references, loras, 'test');
  assert.equal(graph[184].inputs.prompt, 'Rain');
  assert.ok(!graph[185] && !graph[186]);
  assert.ok(!JSON.stringify(graph).includes('["185",'));
  body.set('mode', 'fl2va');
  assert.throws(() => validate(body, []), /requires one/);
  body.set('mode', 'ref2va');
  body.set('loras', '[{"name":"unapproved","strength":1}]');
  assert.throws(() => validate(body, () => false), /Invalid LoRA/);
});
