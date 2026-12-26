import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createApi, approvedWeight } from './ref2va.mjs';

const configPath = process.argv[3] || join(homedir(), '.opentv', 'config.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const provider = config.providers.find(p => p.id === 'local-minimax-h3' && p.enabled);
assert.ok(provider, 'Enable MiniMax H3 in OpenTV first');
const base = provider.baseUrl.replace(/\/+$/, '');
assert.match(base, /^https:\/\/[a-z0-9]+-8188\.proxy\.runpod\.net$/);
const workflowPath = process.argv[2] || join(import.meta.dirname, '..', 'ref2va', 'workflow-original-int8.json');
const workflow = JSON.parse(readFileSync(workflowPath, 'utf8'));
assert.equal(workflow.nodes.find(n => n.id === 127).widgets_values[0], 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors');
createApi({
  base, workflow, output: import.meta.dirname,
  allowed: slot => approvedWeight(configPath, base, slot),
}).listen(8199, '127.0.0.1');
