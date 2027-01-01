import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createServer } from '../server/index.ts';
import { eventBus } from '../server/events.ts';
import { callOpenTvMcpTool } from '../server/mcp/tools.ts';
import { adultChatOverride } from '../server/agents/adult-mode.ts';
import { selectAgentModel } from '../server/agents/pi-models.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { promptStore, withPromptDirectory, resolvePromptSlot } from '../server/v2/prompt-registry.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { checkAdultAgentModel } from './helpers/v2-agent-model.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const toolNames = ['search_loras', 'search_poses', 'build_adult_storyboard', 'update_adult_shot', 'expand_and_render_adult'].map(n => 'opentv_v2_' + n);
const modelId = 'byok:openrouter:fixture/normal';
const gpuTools = ['status', 'provision', 'terminate'].map(action => 'opentv_v2_runpod_' + action);
async function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'adult-agent-'));
  const dir = join(home, 'v2');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: dir, PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0' });
  const settings = settingsStore(dir);
  settings.update({ openrouter: { adultAgentModel: 'fixture/adult', sensitiveModel: 'fixture/sensitive', defaultModel: 'fixture/normal' } });
  const requests: { model: string; tools: { function: { name: string } }[]; messages: { content: string }[] }[] = [];
  const state = { decision: 'normal', status: 200, finish: 'stop', reply: 'Director reply',
    calls: async (): Promise<[string, object][]> => [] };
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/chat/completions')) return Response.json({ data:
      ['normal', 'adult', 'sensitive'].map(id => ({ id: 'fixture/' + id, modality: 'text' })) });
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    if (body.model === 'google/gemini-3.5-flash' && !body.stream) {
      return state.decision === '403' ? new Response('', { status: 403 })
        : Response.json({ choices: [{ message: { content: JSON.stringify({ rating: state.decision }) } }] });
    }
    if (state.status !== 200) return Response.json({ error: { message: 'Moderation denied. Authorization: Bearer fake-private' } },
      { status: state.status });
    if (!body.stream) return Response.json({ choices: [{ message: { content: '[]' } }] });
    const calls = body.messages.at(-1).role === 'tool' ? [] : await state.calls();
    if (calls.length) {
      const tool_calls = calls.map(([name, args], index) => ({ index, id: 'call' + index, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }));
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 'fixture', model: body.model,
        choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      return new Response(chunk({ role: 'assistant', tool_calls }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    }
    const choices = [{ index: 0, delta: { role: 'assistant', content: state.reply }, finish_reason: state.finish }];
    return new Response('data: ' + JSON.stringify({ id: 'fixture', model: body.model, choices }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const studio = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(studio);
  await studio.providers.upsertProvider({ id: 'openrouter', enabled: true, apiKey: 'fake-private', defaultTextModel: 'fixture/normal' });
  await studio.providers.updateUserSettings({ defaultAgent: { agentId: 'opentv-native', modelId } });
  return { dir, studio, settings, requests, fixture, state };
}

const bare = 'deepseek-ai/deepseek-v4.1-flash';
const grok = 'byok:openrouter:x-ai/grok-4.20';

test('signed-out adult Pi turns use OpenRouter for new, switched and persisted default sessions', async t => {
  const { studio, settings, dir, requests } = await setup(t);
  settings.update({ openrouter: { adultAgentModel: 'x-ai/grok-4.20' } });
  await studio.providers.updateUserSettings({ defaultModels: { text: bare } });
  const { project } = await studio.store.createProject({ name: 'Test' });
  const runtime = studio.agentRuntime;
  await withPromptDirectory(dir, async () => {
    const fresh = await runtime.createSession(project.id, { contentRating: 'adult', firstTurn: { models: '' } });
    assert.equal(fresh.modelId, grok);
    const normal = await runtime.createSession(project.id, {});
    assert.equal(normal.modelId, bare);
    const switched = await runtime.updateSession(project.id, normal.id, { contentRating: 'adult' });
    assert.equal(switched?.modelId, grok);
    const legacy = await runtime.createSession(project.id, { contentRating: 'adult', modelId: bare });
    assert.equal(legacy.modelId, bare);
    for (const session of [fresh, switched!, legacy]) {
      const result = await runtime.sendMessage(project.id, session.id, { content: 'Write a scene', fundingPreview: {} });
      assert.equal(result.messages.at(-1)?.modelId, grok, result.error);
      assert.equal(requests.at(-1)?.model, 'x-ai/grok-4.20');
    }
    const manual = await runtime.createSession(project.id, { contentRating: 'adult', modelId, manualModel: true });
    await runtime.sendMessage(project.id, manual.id, { content: 'Write a scene' });
    assert.equal(requests.at(-1)?.model, 'fixture/normal');
  });
});

test('Auto rechecks normal Pi turns and persists the switch before the adult reply', async t => {
  const { studio, settings, dir, requests, state } = await setup(t);
  settings.update({ openrouter: { apiKey: 'fixture-key', adultAgentModel: 'x-ai/grok-4.20' } });
  await studio.providers.updateUserSettings({ defaultModels: { text: bare } });
  const { project } = await studio.store.createProject({ name: 'Test' });
  const runtime = studio.agentRuntime;
  await withPromptDirectory(dir, async () => {
    const session = await runtime.createSession(project.id, { contentRating: 'auto', firstTurn: { models: '' } });
    assert.equal(session.modelId, modelId);
    const run = (id: string) => runtime.sendMessage(project.id, id, { content: 'Write a scene', fundingPreview: {} });
    const normal = await run(session.id);
    assert.equal(normal.contentRating, 'auto');
    assert.equal(normal.messages.at(-1)?.modelId, modelId, normal.error);
    assert.ok(!requests.at(-1)?.tools.some(tool => toolNames.includes(tool.function.name)));
    const updates: string[] = [];
    const off = eventBus.subscribe(event => {
      if (event.type === 'session:updated' && event.sessionId) updates.push(event.sessionId);
    });
    t.after(off);
    const legacy = await runtime.createSession(project.id, { contentRating: 'auto', modelId: bare, firstTurn: { models: '' } });
    for (const [id, decision] of [[session.id, 'adult'], [legacy.id, '403']]) {
      state.decision = decision;
      const result = await run(id);
      assert.equal((await runtime.getSession(project.id, id))?.contentRating, 'adult');
      assert.equal(result.messages.at(-1)?.modelId, grok, result.error);
      assert.equal(result.error, undefined);
      assert.equal(requests.at(-1)?.model, 'x-ai/grok-4.20');
      for (const name of toolNames) assert.ok(requests.at(-1)?.tools.some(tool => tool.function.name === name));
    }
    assert.deepEqual(updates, [session.id, legacy.id]);
    for (const contentRating of ['normal', 'adult'] as const) {
      const manual = await runtime.createSession(project.id, { contentRating, modelId });
      await run(manual.id);
    }
    assert.equal(requests.filter(r => r.model === 'google/gemini-3.5-flash').length, 3);
  });
});

test('OpenRouter accepts curated and configured pins when the catalog is incomplete or offline', async t => {
  const { studio, dir } = await setup(t);
  const select = (id: string) => selectAgentModel(studio.providers, id, new AbortController().signal);
  await withPromptDirectory(dir, async () => {
    const result = await select(grok);
    assert.equal(result.source.providerId, 'openrouter');
    assert.equal(result.model.id, 'x-ai/grok-4.20');
    t.mock.method(studio.providers, 'listModels', async () => { throw Error('offline'); });
    assert.equal((await select('byok:openrouter:fixture/adult')).model.id, 'fixture/adult');
    await assert.rejects(select('byok:openrouter:fixture/unknown'), { code: 'model_unavailable' });
    await studio.providers.upsertProvider({ id: 'openrouter', enabled: false });
    await assert.rejects(select(grok), { code: 'model_unavailable' });
  });
});

test('adult session routes Pi, summaries and extraction and audits upstream refusals', async t => {
  const { studio, dir, requests, settings, state } = await setup(t);
  const runtime = studio.agentRuntime;
  const { project, canvas } = await studio.store.createProject({ name: 'Test' });
  const session = await runtime.createSession(project.id, { modelId, agentId: 'opentv-native', canvasId: canvas.id });
  assert.equal(session.contentRating, 'normal');
  await withPromptDirectory(dir, async () => {
    const run = () => runtime.sendMessage(project.id, session.id, { content: 'Write a scene' });
    const normal = await run();
    assert.equal(normal.state, 'idle', normal.error);
    const names = () => requests.at(-1)!.tools
      .map(t => t.function.name).filter(n => n.startsWith('opentv_v2_'));
    assert.deepEqual(names(), gpuTools);
    assert.doesNotMatch(JSON.stringify(requests[0]), /sensitive_framing|contentRating/);
    await runtime.updateSession(project.id, session.id, { contentRating: 'adult' });
    const saved = (await runtime.getSession(project.id, session.id))!;
    assert.equal(saved.contentRating, 'adult');
    assert.equal(adultChatOverride({ ...saved, manualModel: true }), undefined);
    assert.equal(adultChatOverride(saved, 'byok:openrouter:fixture/manual', modelId), undefined);
    const adult = await run();
    assert.equal(adult.messages.at(-1)?.modelId, 'byok:openrouter:fixture/adult', adult.error);
    assert.equal(requests.at(-1)?.model, 'fixture/adult');
    assert.deepEqual(names(), [...gpuTools, ...toolNames]);
    assert.match(resolvePromptSlot('opentv.agent.adult').effectivePrompt,
      /RunPod cloud GPU.*8199 bridge.*never on the host PC GPU.*opentv_v2_runpod_status/);
    assert.match(requests.at(-1)!.messages[0].content, /opentv_v2_runpod_status.*opentv_v2_runpod_provision.*opentv_v2_runpod_terminate/);
    assert.match(requests.at(-1)!.messages[0].content, /一键开机 RunPod/);
    assert.match(JSON.stringify(requests.at(-1)), /contentRating.{1,8}adult/);
    assert.match(JSON.stringify(requests.at(-1)), /sensitive_framing/);
    const audit = auditStore(dir);
    const last = () => audit.get(audit.list({}).items[0].traceId)!;
    assert.equal(last().rawResponse?.finishReason, 'stop');
    assert.equal(last().promptSlotId, 'opentv.agent.adult');
    for (const [mode, count] of [['plan', 2], ['canvas-only', 4]] as const) {
      await runtime.sendMessage(project.id, session.id, { content: 'Inspect the canvas', mode });
      assert.deepEqual(names(), [gpuTools[0], ...toolNames.slice(0, count)]);
    }
    const slots = promptStore(dir);
    assert.equal(slots.update('opentv.agent.adult', 'Custom adult rule')?.group, 'v2_sensitive');
    await runtime.updateSession(project.id, session.id, { modelId: 'byok:openrouter:fixture/sensitive' });
    await run();
    assert.equal(requests.at(-1)?.model, 'fixture/sensitive');
    assert.match(JSON.stringify(requests.at(-1)), /Custom adult rule/);
    assert.ok(!slots.update('opentv.agent.adult')?.isModified);
    await runtime.updateSession(project.id, session.id, { modelId });
    const framing = resolvePromptSlot('v2.ref2va.sensitive_framing').effectivePrompt;
    await runtime.compactSession(project.id, session.id);
    assert.ok(requests.at(-1)?.messages[0].content.startsWith(framing));
    const beforeExtraction = requests.length;
    const result = await callOpenTvMcpTool('opentv_extract_entities', { projectId: project.id, text: 'A street' },
      { projectStore: studio.store, providers: studio.providers, executor: studio.executor, contentRating: 'adult' });
    assert.ok(!result.isError);
    assert.equal(requests.length, beforeExtraction + 1);
    assert.equal(requests.at(-1)?.model, 'fixture/adult');
    assert.ok(requests.at(-1)?.messages[0].content.startsWith(framing));
    for (const status of [403, 400, 200]) {
      Object.assign(state, { status, finish: 'content_filter' });
      await assert.rejects(run, /traceId/);
      const failed = (await runtime.getSession(project.id, session.id))!;
      const row = last();
      assert.equal(row.status, 'refused');
      assert.equal(row.httpStatus, status);
      assert.ok(failed.turnError?.message?.includes(row.traceId), failed.error);
      assert.match(failed.error!, status === 200 ? /content_filter/ : /Moderation denied/);
      assert.doesNotMatch(JSON.stringify([row, failed.error]), /fake-private|Authorization/i);
    }
    settings.update({ openrouter: { adultAgentModel: '' } });
    assert.equal(adultChatOverride(saved), 'byok:openrouter:fixture/sensitive');
    settings.update({ openrouter: { sensitiveModel: '' } });
    assert.equal(adultChatOverride(saved), modelId);
    await runtime.updateSession(project.id, session.id, { contentRating: 'normal' });
    assert.equal((await runtime.getSession(project.id, session.id))?.contentRating, 'normal');
    Object.assign(state, { status: 200, finish: 'stop' });
    await run();
    assert.equal(requests.at(-1)?.model, 'fixture/normal');
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /sensitive_framing|contentRating|Custom adult rule/);
  });
});

test('adult Pi keeps project entities and explains conflicting canvas writes', async t => {
  const { studio, dir, state } = await setup(t);
  const { project, canvas } = await studio.store.createProject({ name: 'Concurrent edit' });
  state.reply = '';
  state.calls = async () => {
    await studio.store.addNode(project.id, canvas.id, { id: 'external', type: 'text', data: { label: 'External' } });
    return [['opentv_create_story_entity', { kind: 'prop', name: 'Hat', description: 'Red' }],
      ['opentv_add_node', { id: 'blocked', type: 'text', label: 'Blocked' }]];
  };
  await withPromptDirectory(dir, async () => {
    const session = await studio.agentRuntime.createSession(project.id, { contentRating: 'adult', canvasId: canvas.id });
    const result = await studio.agentRuntime.sendMessage(project.id, session.id, { content: 'Add a prop', locale: 'en-US' });
    const last = result.messages.at(-1)!;
    assert.ok((await studio.store.getProject(project.id)).entities?.some(e => e.name === 'Hat'));
    assert.match(last.content, /revision conflict.*continue/i);
    assert.doesNotMatch(last.content, /approval|tool history/i);
    assert.ok(!(await studio.store.getCanvas(project.id, canvas.id)).nodes.some(n => n.id === 'blocked'));
  });
});

test('adult Pi requires separate RunPod decisions in automatic mode', { timeout: 15000 }, async t => {
  const { studio, dir, state } = await setup(t);
  const { project } = await studio.store.createProject({ name: 'GPU' });
  const runtime = studio.agentRuntime;
  const compute = runtime.compute!;
  let online = false;
  t.mock.method(compute, 'getStatus', async () => ({
    settings: { apiKeyConfigured: true }, activePodId: online ? 'pod123' : undefined,
    activePodGpu: 'A40', activePodHourlyUsd: 1.25, comfyOnline: online, bridgeOnline: online,
    job: online ? { phase: 'ready' } : undefined,
  }));
  t.mock.method(compute, 'previewProvision', async () => ({ gpuTypeId: 'A40', hourlyUsd: 1.25, memoryInGb: 48, minRamGb: 32 }));
  const start = t.mock.method(compute, 'provision', async () => { online = true; });
  const stop = t.mock.method(compute, 'terminate', async () => { online = false; });
  await withPromptDirectory(dir, async () => {
    const session = await runtime.createSession(project.id, { contentRating: 'adult', permissionMode: 'auto' });
    const send = async (name: string) => {
      state.calls = async () => [[name, {}]];
      const result = await runtime.sendMessage(project.id, session.id, { content: name });
      return result.messages.at(-1)?.toolCalls?.[0];
    };
    assert.match((await send(gpuTools[0]))!.resultSummary!, /apiKeyConfigured/);
    for (const name of gpuTools.slice(1)) {
      const card = Promise.withResolvers<string>();
      const off = eventBus.subscribe(event => {
        if (event.sessionId === session.id && event.type === 'agent:confirm') card.resolve(String(event.payload?.requestId));
      });
      const pending = send(name);
      const id = await card.promise;
      off();
      assert.equal(online, name === gpuTools[2]);
      await runtime.approveAction(project.id, session.id, id, 'approve', true);
      assert.match((await pending)!.resultSummary!, /pod123/);
    }
    assert.equal(start.mock.callCount(), 1);
    assert.equal(stop.mock.callCount(), 1);
    assert.equal(online, false);
  });
});

test('Home and Canvas keep Auto until the first blocked decision in both languages', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Requires Edge or Chrome');
  const { studio, settings, fixture, state } = await setup(t);
  settings.update({ openrouter: { apiKey: 'fixture-key' } });
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, auto, adult] of [['en-US', 'Mode: Auto', 'Mode: Adult'], ['zh-CN', '模式：自动', '模式：成人']] as const) {
    await studio.providers.updateUserSettings({ locale });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    page.setDefaultTimeout(12000);
    state.decision = 'normal';
    state.reply = 'First reply';
    await page.goto(url, { waitUntil: 'networkidle2' });
    const chip = (rating: string) => page.$eval('[data-content-rating="' + rating + '"]', el => el.textContent);
    assert.equal(await chip('auto'), auto);
    await page.type('[data-testid="home-composer-input"]', 'First scene');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.body.innerText.includes('First reply'));
    assert.equal(await chip('auto'), auto);
    state.decision = '403';
    state.reply = 'Second reply';
    await page.type('.otv-agent-composer textarea', 'Next scene');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.body.innerText.includes('Second reply'));
    assert.equal(await chip('adult'), adult);
    await page.reload({ waitUntil: 'networkidle2' });
    assert.equal(await chip('adult'), adult);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('bilingual home launch carries adult mode to canvas and exposes the model field', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Requires Edge or Chrome');
  const { studio, fixture, state } = await setup(t);
  const compute = studio.agentRuntime.compute!;
  t.mock.method(compute, 'getStatus', async () => ({ settings: { apiKeyConfigured: false } }));
  t.mock.method(compute, 'previewProvision', async () => { throw Error('Offline fixture'); });
  state.calls = async () => [...toolNames, ...gpuTools].map((name, index) =>
    [name, [{}, {}, { premise: 'Walk' }, { videoNodeId: 'missing', title: 'Edit' }, { scriptNodeId: 'missing' }][index] ?? {}]);
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, auto, normal, adult, field, labels, expected] of [
    ['en-US', 'Mode: Auto', 'Mode: Normal', 'Mode: Adult', 'Adult Agent Chat Model',
      ['Start RunPod', 'Reconnect 8199', 'Terminate & stop billing'],
      ['Check RunPod GPU status', 'Launch RunPod GPU', 'Terminate RunPod GPU',
        'Search Available LoRAs', 'Search the Pose Library', 'Build Adult Storyboard', 'Update adult shot', 'Expand Prompts and Render Adult Shots in Sequence']],
    ['zh-CN', '模式：自动', '模式：正常', '模式：成人', '成人 Agent 对话模型',
      ['一键开机 RunPod', '重连 8199', '销毁止费'],
      ['查看 RunPod 算力状态', '一键开机 RunPod', '销毁 RunPod 止费',
        '检索可用 LoRA', '检索动作姿势库', '搭建成人分镜画布', '修改成人分镜配置', '扩写并串联生成成人视频']],
  ] as const) {
    await studio.providers.updateUserSettings({ locale });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.setRequestInterception(true);
    let active = false;
    page.on('request', req => {
      if (!new URL(req.url()).pathname.startsWith('/api/v2/runpod/')) return req.continue();
      return req.respond({ contentType: 'application/json', body: JSON.stringify({
        settings: { apiKeyConfigured: true }, activePodId: active ? 'pod123' : undefined,
        activePodGpu: 'A40', activePodHourlyUsd: 1.25, comfyOnline: active, bridgeOnline: false,
        events: [], remainingIdleSeconds: 295,
      }) });
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    const check = async (value: string) => {
      await page.waitForFunction(label => document.querySelector('[data-content-rating]')?.textContent === label, {}, value);
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /\uFFFD/);
    };
    const cycle = async () => {
      for (const [rating, label] of [['auto', auto], ['normal', normal], ['adult', adult]]) {
        if (rating !== 'auto') await page.click('[data-content-rating]');
        await check(label);
        await page.waitForSelector('[data-content-rating="' + rating + '"]:enabled');
        for (const width of [960, 1280, 1440, 1920]) {
          await page.setViewport({ width, height: 900 });
          assert.ok(await page.$eval('[data-content-rating]', el => el.scrollWidth <= el.clientWidth &&
            document.documentElement.scrollWidth <= innerWidth), locale + rating + width);
        }
      }
    };
    await cycle();
    await page.type('[data-testid="home-composer-input"]', 'Make a scene');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="agent-output-language"]');
    await check(adult);
    await page.waitForFunction(() => document.body.innerText.includes('Director reply'));
    assert.match(await page.evaluate(() => document.body.innerText), /fixture\/adult/);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('.otv-work-summary-btn[aria-expanded=false]')?.click());
    const summaryCount = await page.evaluate(() => {
      document.querySelectorAll<HTMLButtonElement>('.otv-prep-group:not([data-open]) button.otv-prep-group-trigger').forEach(b => b.click());
      return document.querySelectorAll('.otv-work-summary-btn').length;
    });
    assert.ok(summaryCount);
    const titles = await page.evaluate(() => [...document.querySelectorAll('.otv-tool-label')].map(n => n.textContent));
    for (const label of expected) assert.ok(titles.includes(label), JSON.stringify(titles));
    for (const hasPod of [false, true]) {
      active = hasPod;
      if (active) await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForSelector('.gpu-chat [data-gpu=' + (active ? 'reconnect' : 'start') + ']', { visible: true });
      for (const width of [960, 1280, 1440, 1920]) {
        await page.setViewport({ width, height: 900 });
        await check(adult);
        const bar = await page.$eval('.gpu-chat', el => ({
          text: (el as HTMLElement).innerText,
          overflow: el.scrollWidth > el.clientWidth || document.documentElement.scrollWidth > innerWidth,
        }));
        assert.equal(bar.overflow, false, locale + width);
        for (const label of active ? labels.slice(1) : labels.slice(0, 1)) assert.ok(bar.text.includes(label), bar.text);
      }
    }
    await page.click('[data-content-rating]');
    await cycle();
    await page.reload({ waitUntil: 'networkidle2' });
    await check(adult);
    await page.goto(url + '/settings/v2', { waitUntil: 'networkidle2' });
    await page.waitForFunction(label => {
      const select = document.querySelector<HTMLSelectElement>('select[name=adultAgentModel]');
      return select?.labels?.[0].firstChild?.textContent === label && select.value === '__custom__'
        && document.querySelector<HTMLInputElement>('input[name=customAdultAgentModel]')?.value === 'fixture/adult';
    }, {}, field);
    await checkAdultAgentModel(page, locale);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
