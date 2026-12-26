import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import type { TestContext } from 'node:test';
import { flTurbo } from '../../shared/lora.ts';

function node(class_type: string, inputs: Record<string, unknown>) {
  return { class_type, inputs };
}

export const workflow = JSON.stringify({
  base: node('UNETLoader', { unet_name: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors' }),
  turbo: node('LoraLoaderModelOnly', { model: ['base', 0], lora_name: flTurbo, strength_model: 1 }),
  shift: node('MiniMaxH3SigmaShift', { model: ['turbo', 0] }),
  guider: node('BasicGuider', { model: ['shift', 0], conditioning: ['video', 0] }),
  scheduler: node('BasicScheduler', { model: ['shift', 0] }),
  video: node('MiniMaxH3ImageToVideo', { prompt: '{{PROMPT}}' }),
  noise: node('RandomNoise', { noise_seed: '{{SEED}}' }),
  sampler: node('SamplerCustomAdvanced', { guider: ['guider', 0], sigmas: ['scheduler', 0], noise: ['noise', 0], latent_image: ['video', 1] }),
  decoder: node('VAEDecode', { samples: ['sampler', 0] }),
  output: node('VHS_VideoCombine', { images: ['decoder', 0] }),
}).replace('"{{SEED}}"', '{{SEED}}');

export function mockPod(t: TestContext, names: string[]) {
  const original = childProcess.spawn;
  const mock = t.mock.method(childProcess, 'spawn', (file: string, args: string[], opts: childProcess.SpawnOptions) => {
    if (file !== 'ssh.exe') return original(file, args, opts);
    const child = Object.assign(new childProcess.ChildProcess(), { stdin: new PassThrough(), stdout: new PassThrough() });
    child.stdin.on('data', data => {
      const script = Buffer.from(String(data).split(' ')[1], 'base64').toString();
      assert.ok(!script.includes('https://'));
      const name = names.find(n => script.includes("name='" + n + "'"));
      assert.ok(name);
      child.stdout.write(name + '\n' + script.split('echo ').at(-1) + '\n');
      child.emit('close', 0);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const graphs: Record<string, { class_type: string; inputs: Record<string, unknown> }>[] = [];
  let uploads = 0;
  const local = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:')) return local(url, init);
    if (String(url).endsWith('/object_info/LoraLoaderModelOnly')) {
      return Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [names] } } } });
    }
    assert.equal(init?.redirect, 'error');
    if (String(url).endsWith('/upload/image')) return Response.json({ name: ++uploads + '.png' });
    if (String(url).endsWith('/prompt')) graphs.push(JSON.parse(String(init?.body)).prompt);
    return new Response('mock stop', { status: 400 });
  });
  return graphs;
}
