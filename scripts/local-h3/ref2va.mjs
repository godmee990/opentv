import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const turbo = 'pika_h3_flex_turbo_8step_hd_ref2va.safetensors';
const widgets = {
  121: 'vae_name', 122: 'vae_name', 127: 'clip_name type device',
  115: 'aspect_ratio megapixels multiple', 132: 'value', 135: 'unet_name weight_dtype',
  141: 'max_resolution jpeg_quality suppress_default_preview preview_frames preview_fps tiny_vae audio_vae',
  150: 'sampler_name', 154: 'noise_seed', 158: 'lora_name strength_model',
  177: 'expression', 184: 'prompt width height length ref_image_size',
  194: 'scheduler steps denoise', 195: 'shift_video shift_audio',
};

function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

export function buildGraph(workflow, prompt, references, loras, id) {
  const graph = {};
  const links = new Map(workflow.links.map(([key, source, slot]) => [key, [String(source), slot]]));
  for (const node of workflow.nodes) {
    if ([183, 193].includes(node.id)) continue; // Note and unused API key.
    const inputs = {};
    const values = node.widgets_values;
    widgets[node.id]?.split(' ').forEach((name, i) => { inputs[name] = values[i]; });
    if (node.id === 119) {
      Object.assign(inputs, values, { filename_prefix: 'OpenTV/' + id });
      delete inputs.videopreview;
    }
    if (node.id === 185) {
      Object.assign(inputs, {
        direction: prompt, references_json: JSON.stringify({ references }),
        prompt_provider: 'none', max_reference_edge: values[13],
      });
    }
    for (const input of node.inputs ?? []) {
      if (input.link != null && input.name !== 'openrouter_api_key') inputs[input.name] = links.get(input.link);
    }
    graph[node.id] = { class_type: node.type, inputs };
  }
  check(graph[185]?.class_type === 'MiniMaxH3ReferencePack' &&
    graph[137]?.class_type === 'Power Lora Loader (rgthree)' &&
    graph[158]?.inputs.lora_name === turbo && graph[158].inputs.strength_model === 1 &&
    graph[158].inputs.model[0] === '137' && graph[184].inputs.prompt[0] === '185',
    'Unexpected workflow version', 500);
  loras.forEach(({ name, strength }, i) => {
    graph[137].inputs['lora_' + (i + 1)] = { on: true, lora: name, strength, strengthTwo: 0 };
  });
  return graph;
}

const formats = { image: /\.(png|jpe?g|webp)$/i, video: /\.(mp4|mov|webm|mkv)$/i, audio: /\.(mp3|wav|flac|m4a|ogg)$/i };

export function approvedWeight(configPath, base, { id, name, sha256, revision }) {
  const pod = JSON.parse(readFileSync(join(dirname(configPath), 'lora-runpod.json'), 'utf8'));
  if (base !== 'https://' + pod.pod + '-8188.proxy.runpod.net' || !/^[a-f0-9]{64}$/.test(sha256)) return false;
  const db = new DatabaseSync(join(pod.projectsRoot, '.lora.sqlite'), { readOnly: true });
  try {
    const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_names'").get();
    const row = db.prepare(`SELECT source FROM installs JOIN files USING(id) WHERE available AND id=? AND pod=? AND
      (name=$name ${aliases ? 'OR EXISTS (SELECT 1 FROM legacy_names l WHERE l.id=installs.id AND l.pod=installs.pod AND l.name=$name)' : ''})`)
      .get({ $name: name }, id, pod.pod + '/' + pod.volume);
    const file = row && JSON.parse(row.source);
    return file?.compatible && file.sha256 === sha256 && file.revision === revision;
  } finally {
    db.close();
  }
}

export function validate(form, allowed) {
  const prompt = form.get('prompt');
  check(typeof prompt === 'string' && prompt.trim(), 'Missing prompt');
  let references, loras;
  try {
    ({ references } = JSON.parse(form.get('references_json')));
    loras = JSON.parse(form.get('loras') ?? '[]');
  } catch { throw Object.assign(new Error('Invalid references_json or loras'), { status: 400 }); }
  check(Array.isArray(references) && references.length, 'Missing references');
  const remaining = { image: 9, video: 3, audio: 3 };
  for (const ref of references) {
    check(ref && Object.hasOwn(formats, ref.kind) && --remaining[ref.kind] >= 0 &&
      typeof ref.file === 'string' && formats[ref.kind].test(ref.file), 'Invalid reference or slot limit exceeded');
    const files = form.getAll(ref.file);
    check(files.length === 1 && files[0] instanceof File && files[0].size, 'Missing or ambiguous attachment');
    if (ref.kind === 'video') {
      ref.use_soundtrack ??= true;
      check(typeof ref.use_soundtrack === 'boolean', 'Invalid use_soundtrack');
    }
  }
  check(Array.isArray(loras) && loras.length <= 8 && loras.every(l => l && typeof l.name === 'string' &&
    l.name.toLowerCase() !== turbo && Number.isFinite(l.strength) && Math.abs(l.strength) <= 2 &&
    (typeof allowed === 'function' ? allowed(l) : allowed.includes(l.name))) &&
    new Set(loras.map(l => l.name)).size === loras.length, 'Invalid LoRA or strength');
  return { prompt, references, loras };
}

export function createApi({ base, workflow, output, allowed, request = fetch }) {
  const active = new Set();
  async function comfy(path, options) {
    const res = await request(base + path, { signal: AbortSignal.timeout(120000), redirect: 'error', ...options });
    check(res.ok, 'ComfyUI ' + res.status,
      res.status === 400 ? 422 : 502);
    return res;
  }

  async function submit(form, dir, id, digest) {
    const { prompt, references, loras } = validate(form, allowed);
    if (loras.length) {
      const info = await (await comfy('/object_info/LoraLoaderModelOnly')).json();
      const names = info.LoraLoaderModelOnly.input.required.lora_name[0];
      check(loras.every(l => names.includes(l.name)), 'LoRA not installed');
    }
    for (const ref of references) {
      const body = new FormData();
      body.append('image', form.get(ref.file), randomUUID() + ref.file.slice(ref.file.lastIndexOf('.')));
      const uploaded = await (await comfy('/upload/image', { method: 'POST', body })).json();
      check(uploaded.name, 'Missing uploaded filename', 502);
      ref.file = [uploaded.subfolder, uploaded.name].filter(Boolean).join('/');
    }
    const graph = buildGraph(workflow, prompt, references, loras, id);
    if (form.has('settings')) {
      const { width, height, duration, seed, silent } = JSON.parse(form.get('settings'));
      check([width, height].every(n => Number.isInteger(n) && n >= 256 && n <= 2048 && n % 32 === 0) &&
        Number.isInteger(duration) && duration >= 1 && duration <= 15, 'Invalid Ref2VA dimensions or duration');
      Object.assign(graph[184].inputs, { width, height });
      graph[132].inputs.value = duration;
      if (silent === true) delete graph[119].inputs.audio;
      if (seed != null) {
        check(Number.isSafeInteger(seed) && seed >= 0, 'Invalid seed');
        graph[154].inputs.noise_seed = seed;
      }
    }
    const payload = { prompt: graph, client_id: randomUUID() };
    await writeFile(join(dir, 'submission.json'), JSON.stringify({ digest, payload }), { flag: 'wx' });
    const result = await (await comfy('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload) })).json();
    check(result.prompt_id, 'Missing job ID', 502);
    return result.prompt_id;
  }

  async function run(req, id) {
    const dir = join(output, 'jobs', id);
    const job = join(dir, 'prompt_id');
    const file = join(dir, 'result.mp4');
    await mkdir(dir, { recursive: true });
    const read = path => readFile(path, 'utf8').catch(err => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    const saved = JSON.parse(await read(join(dir, 'submission.json')));
    let promptId = await read(job);
    if (req.method === 'POST') {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        check(size <= 256 * 1024 ** 2, 'Request exceeds 256 MiB', 413);
        chunks.push(chunk);
      }
      const form = await new Response(Buffer.concat(chunks), { headers: {
        'Content-Type': req.headers['content-type'] ?? '',
      } }).formData();
      const hash = createHash('sha256');
      for (const [key, value] of form) {
        hash.update(JSON.stringify([key, typeof value === 'string' ? value : value.size]));
        if (typeof value !== 'string') hash.update(new Uint8Array(await value.arrayBuffer()));
      }
      const digest = hash.digest('hex');
      check(!saved || saved.digest === digest, 'Shot ID already used for different input', 409);
      if (!saved) promptId = await submit(form, dir, id, digest);
    }
    if (!promptId && saved) {
      // A lost POST response must never trigger a second queue submission.
      const queue = await (await comfy('/queue')).json();
      const history = await (await comfy('/history?max_items=100')).json();
      const jobs = [...queue.queue_running, ...queue.queue_pending, ...Object.values(history).map(h => h.prompt)];
      promptId = jobs.find(row => row[3]?.client_id === saved.payload.client_id)?.[1];
      check(promptId, 'Submission unresolved. Inspect submission.json and ComfyUI before retrying.', 409);
    }
    check(promptId, 'Unknown shot', 404);
    if (!await read(job)) await writeFile(job, promptId);
    const result = { id, prompt_id: promptId };
    const ready = () => ({ ...result, file, url: new URL(id + '/result.mp4', 'http://127.0.0.1/api/ref2va/').pathname });
    if (await read(join(dir, 'complete'))) return ready();
    const entry = (await (await comfy('/history/' + encodeURIComponent(promptId))).json())[promptId];
    if (!entry) return result;
    await writeFile(join(dir, 'history.json'), JSON.stringify(entry));
    check(entry.status?.status_str !== 'error', 'Job failed. Inspect history.json for ' + promptId, 502);
    const video = entry.outputs?.[119]?.gifs?.find(v => v.filename.endsWith('.mp4'));
    check(video, 'No MP4 at node 119', 502);
    const query = new URLSearchParams({ filename: video.filename, subfolder: video.subfolder, type: video.type });
    const bytes = Buffer.from(await (await comfy('/view?' + query)).arrayBuffer());
    check(bytes.toString('ascii', 4, 8) === 'ftyp', 'Invalid MP4', 502);
    await writeFile(file + '.part', bytes);
    await rename(file + '.part', file);
    await writeFile(join(dir, 'complete'), '1');
    return ready();
  }

  return createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    try {
      check(req.headers.host === '127.0.0.1:' + req.socket.localPort && !req.headers.origin &&
        !req.headers['sec-fetch-site'], 'Local CLI clients only', 403);
      if (req.method === 'GET' && /^\/api\/ref2va$/.test(req.url)) {
        const type = 'MiniMaxH3ReferencePack';
        const info = await (await comfy('/object_info/' + type, { signal: AbortSignal.timeout(4000) })).json();
        check(info[type], 'Remote ComfyUI lacks Ref2VA reference pack', 502);
        res.end(JSON.stringify({ origin: new URL(base).origin, ...(typeof allowed === 'function' && { digestReview: true, active: active.size }) }));
        return;
      }
      const match = /^\/api\/ref2va\/([a-z0-9_-]{1,64})(\/result\.mp4)?$/.exec(req.url);
      check(match && (req.method === 'GET' || (req.method === 'POST' && !match[2])), 'Unknown route', 404);
      const id = match[1];
      check(!active.has(id), 'Shot busy, retry shortly', 409);
      active.add(id);
      try {
        const result = await run(req, id);
        if (match[2] && result.file) {
          res.setHeader('Content-Type', 'video/mp4');
          res.end(await readFile(result.file));
        } else {
          res.statusCode = result.file ? 200 : 202;
          res.end(JSON.stringify(result));
        }
      } finally { active.delete(id); }
    } catch (error) {
      res.statusCode = error.status ?? 500;
      res.end(JSON.stringify({ error: error.message }));
    }
  });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    base: { type: 'string' }, output: { type: 'string' }, workflow: { type: 'string' },
    allow: { type: 'string', multiple: true }, port: { type: 'string', default: '8199' },
  } });
  const workflow = JSON.parse(await readFile(values.workflow, 'utf8'));
  createApi({ ...values, workflow, allowed: values.allow ?? [] }).listen(Number(values.port), '127.0.0.1');
}
