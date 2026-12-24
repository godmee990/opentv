import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateRef2va } from '../server/providers/local-ref2va.ts';

const { createApi, validate } = await import(new URL('../scripts/local-h3/ref2va.mjs', import.meta.url).href);
const allowed = ['a.safetensors', 'b.safetensors'];
test('desktop Ref2VA preserves ordered material and idempotency and checks its upstream before dispatch', async () => {
  const urls: string[] = [];
  const opts = {
    baseUrl: 'https://comfy.example.test', model: 'local/minimax-h3-ref2va', prompt: 'scene',
    referenceImages: [Buffer.from('scene'), Buffer.from('actor')], aspectRatio: '9:16', idempotencyKey: 'original',
  };
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/ref2va')) return Response.json({ origin: opts.baseUrl });
    if (url.endsWith('.mp4')) return new Response('mp4', { headers: { 'Content-Type': 'video/mp4' } });
    urls.push(url);
    const form = init?.body as FormData;
    assert.equal(form.get('prompt'), opts.prompt);
    assert.deepEqual(JSON.parse(String(form.get('settings'))), { width: 736, height: 1280, duration: 5 });
    assert.equal(await (form.get('ref-0.png') as File).text(), 'scene');
    assert.equal(await (form.get('ref-1.png') as File).text(), 'actor');
    return Response.json({ id: url.split('/').at(-1), prompt_id: 'remote-id' });
  };
  assert.equal((await generateRef2va(opts, request)).predictionId, 'remote-id');
  await generateRef2va(opts, request);
  await generateRef2va({ ...opts, idempotencyKey: 'new-take' }, request);
  assert.equal(urls[0], urls[1]);
  assert.notEqual(urls[0], urls[2]);
  await assert.rejects(generateRef2va({ ...opts, baseUrl: 'https://other.example.test' }, request), /mismatch/);
  assert.equal(urls.length, 3);
});
const prompt = '  <Video 1> and <Picture 1>  ';
const references = [
  { kind: 'video', file: 'one.mp4', trim: [0, 1] },
  { kind: 'image', file: 'two.png' },
  { kind: 'audio', file: 'three.wav' },
  { kind: 'video', file: 'four.mov', use_soundtrack: false },
];

function shot() {
  const form = new FormData();
  form.set('prompt', prompt);
  form.set('references_json', JSON.stringify({ references }));
  for (const ref of references) form.set(ref.file, new Blob([ref.file]), ref.file);
  return form;
}

test('Ref2VA accepts no LoRA, rejects unapproved models and missing media', () => {
  const form = shot();
  assert.deepEqual(validate(form, allowed).loras, []);
  form.set('loras', '[{"name":"unknown","strength":1}]');
  assert.throws(() => validate(form, allowed), /LoRA/);
  form.delete('loras');
  form.delete('one.mp4');
  assert.throws(() => validate(form, allowed), /attachment/);
});

test('Ref2VA preserves the graph and reconciles a lost response without requeueing', async t => {
  const output = await mkdtemp(join(tmpdir(), 'ref2va-'));
  const workflow = {
    nodes: [
      { id: 132, type: 'PrimitiveFloat', widgets_values: [3] },
      { id: 185, type: 'MiniMaxH3ReferencePack', widgets_values: [] },
      { id: 137, type: 'Power Lora Loader (rgthree)' },
      { id: 158, type: 'LoraLoaderModelOnly', inputs: [{ name: 'model', link: 1 }],
        widgets_values: ['pika_h3_flex_turbo_8step_hd_ref2va.safetensors', 1] },
      { id: 184, type: 'MiniMaxH3ReferenceToVideo', widgets_values: [],
        inputs: [{ name: 'prompt', link: 2 }, { name: 'ref_video_audios.ref_video_audio_0', link: 3 }] },
    ],
    links: [[1, 137, 0], [2, 185, 18], [3, 185, 12]],
  };
  let submissions = 0;
  let client = '';
  let uploads = 0;
  async function request(path: string, options: RequestInit) {
    if (path.startsWith('/object_info')) {
      return Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [allowed] } } } });
    }
    if (path === '/upload/image') return Response.json({ name: String(++uploads) });
    if (path === '/prompt') {
      submissions++;
      const { prompt: graph, client_id } = JSON.parse(String(options.body));
      assert.equal(graph[185].inputs.direction, prompt);
      assert.equal(graph[132].inputs.value, 2);
      assert.equal(graph[184].inputs.width, 736);
      assert.equal(graph[184].inputs.height, 1280);
      assert.equal(graph[185].inputs.prompt_provider, 'none');
      assert.deepEqual(JSON.parse(graph[185].inputs.references_json).references,
        references.map((r, i) => ({ ...r, file: String(i + 1), ...(i === 0 ? { use_soundtrack: true } : {}) })));
      assert.deepEqual(graph[184].inputs['ref_video_audios.ref_video_audio_0'], ['185', 12]);
      assert.deepEqual(graph[137].inputs.lora_1, { on: true, lora: allowed[1], strength: 0.25, strengthTwo: 0 });
      assert.equal(graph[137].inputs.lora_2.lora, allowed[0]);
      assert.equal(graph[158].inputs.strength_model, 1);
      client = client_id;
      throw new Error('lost response');
    }
    if (path === '/queue') return Response.json({ queue_running: [[1, 'job', {}, { client_id: client }]], queue_pending: [] });
    if (path.startsWith('/history')) return Response.json({});
    throw new Error(path);
  }
  const server = createApi({ base: '', workflow, output, allowed, request });
  t.after(async () => {
    server.close();
    await rm(output, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/ref2va/test';
  const body = shot();
  body.set('settings', JSON.stringify({ width: 736, height: 1280, duration: 2 }));
  body.set('loras', JSON.stringify([...allowed].reverse().map(name => ({ name, strength: 0.25 }))));
  const post = () => fetch(url, { method: 'POST', body });
  assert.deepEqual(await (await post()).json(), { error: 'lost response' });
  assert.deepEqual(await (await post()).json(), { id: 'test', prompt_id: 'job' });
  body.set('prompt', 'different');
  assert.equal((await post()).status, 409);
  assert.equal(submissions, 1);
  assert.equal(uploads, 4);
});

test('silent desktop requests keep video and audio inputs and bind their bytes and soundtrack choice to replay', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ref2va-mixed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const video = join(dir, 'clip.mp4');
  const audio = join(dir, 'track.wav');
  await writeFile(video, 'video bytes');
  await writeFile(audio, 'audio bytes');
  const refs = { videos: [video], audio: [audio], links: [], soundtracks: [true] };
  const opts = { baseUrl: 'https://example.test', model: 'local/minimax-h3-ref2va', references: refs,
    generateAudio: false, duration: 7, prompt: 'fixture' };
  const urls: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/ref2va')) return Response.json({ origin: opts.baseUrl });
    if (url.endsWith('.mp4')) return new Response('result', { headers: { 'Content-Type': 'video/mp4' } });
    urls.push(url);
    const body = init?.body as FormData;
    assert.equal(JSON.parse(String(body.get('settings'))).silent, true);
    assert.deepEqual(JSON.parse(String(body.get('references_json'))).references, [
      { kind: 'video', file: 'ref-0.mp4', use_soundtrack: refs.soundtracks[0] },
      { kind: 'audio', file: 'ref-1.wav' },
    ]);
    assert.equal((body.get('ref-0.mp4') as File).type, 'video/mp4');
    assert.equal((body.get('ref-1.wav') as File).type, 'audio/wav');
    assert.equal(await (body.get('ref-0.mp4') as File).text(), 'video bytes');
    return Response.json({ id: url.split('/').at(-1), prompt_id: 'ok' });
  };
  await generateRef2va(opts, request);
  await generateRef2va(opts, request);
  refs.soundtracks[0] = false;
  await generateRef2va(opts, request);
  await writeFile(audio, 'changed');
  await generateRef2va(opts, request);
  assert.equal(urls[0], urls[1]);
  assert.notEqual(urls[1], urls[2]);
  assert.notEqual(urls[2], urls[3]);
  refs.videos = Array(4).fill(video);
  await assert.rejects(generateRef2va(opts, request), /3 videos/);
  assert.equal(urls.length, 4);
});
