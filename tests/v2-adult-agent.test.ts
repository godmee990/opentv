import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createServer } from '../server/index.ts';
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
async function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'adult-agent-'));
  const dir = join(home, 'v2');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: dir, PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0' });
  const settings = settingsStore(dir);
  settings.update({ openrouter: { adultAgentModel: 'fixture/adult', sensitiveModel: 'fixture/sensitive', defaultModel: 'fixture/normal' } });
  const requests: { model: string; tools: { function: { name: string } }[]; messages: { content: string }[] }[] = [];
  const state = { timeline: false, status: 200, finish: 'stop' };
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/chat/completions')) return Response.json({ data:
      ['normal', 'adult', 'sensitive'].map(id => ({ id: 'fixture/' + id, modality: 'text' })) });
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    if (state.status !== 200) return Response.json({ error: { message: 'Moderation denied. Authorization: Bearer fake-private' } },
      { status: state.status });
    if (!body.stream) return Response.json({ choices: [{ message: { content: '[]' } }] });
    if (state.timeline && body.messages.at(-1).role !== 'tool') {
      const tool_calls = toolNames.map((name, index) => ({ index, id: 'call' + index, type: 'function',
        function: { name, arguments: JSON.stringify([{}, {}, { premise: 'Walk' }, { videoNodeId: 'missing', title: 'Edit' }, { scriptNodeId: 'missing' }][index]) } }));
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 'fixture', model: body.model,
        choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      return new Response(chunk({ role: 'assistant', tool_calls }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    }
    const choices = [{ index: 0, delta: { role: 'assistant', content: 'Director reply' }, finish_reason: state.finish }];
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
    assert.deepEqual(names(), []);
    assert.doesNotMatch(JSON.stringify(requests[0]), /sensitive_framing|contentRating/);
    await runtime.updateSession(project.id, session.id, { contentRating: 'adult' });
    const saved = (await runtime.getSession(project.id, session.id))!;
    assert.equal(saved.contentRating, 'adult');
    assert.equal(adultChatOverride({ ...saved, manualModel: true }), undefined);
    assert.equal(adultChatOverride(saved, 'byok:openrouter:fixture/manual', modelId), undefined);
    const adult = await run();
    assert.equal(adult.messages.at(-1)?.modelId, 'byok:openrouter:fixture/adult', adult.error);
    assert.equal(requests.at(-1)?.model, 'fixture/adult');
    assert.deepEqual(names(), toolNames);
    assert.match(JSON.stringify(requests.at(-1)), /contentRating.{1,8}adult/);
    assert.match(JSON.stringify(requests.at(-1)), /sensitive_framing/);
    const audit = auditStore(dir);
    const last = () => audit.get(audit.list({}).items[0].traceId)!;
    assert.equal(last().rawResponse?.finishReason, 'stop');
    assert.equal(last().promptSlotId, 'opentv.agent.adult');
    for (const [mode, count] of [['plan', 2], ['canvas-only', 4]] as const) {
      await runtime.sendMessage(project.id, session.id, { content: 'Inspect the canvas', mode });
      assert.deepEqual(names(), toolNames.slice(0, count));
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

test('bilingual home launch carries adult mode to canvas and exposes the model field', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Requires Edge or Chrome');
  const { studio, fixture, state } = await setup(t);
  state.timeline = true;
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, normal, adult, field, expected] of [
    ['en-US', 'Mode: Normal', 'Mode: Adult', 'Adult Agent Chat Model',
      ['Search Available LoRAs', 'Search the Pose Library', 'Build Adult Storyboard', 'Update adult shot', 'Expand Prompts and Render Adult Shots in Sequence']],
    ['zh-CN', '模式：正常', '模式：成人', '成人 Agent 对话模型',
      ['检索可用 LoRA', '检索动作姿势库', '搭建成人分镜画布', '修改成人分镜配置', '扩写并串联生成成人视频']],
  ] as const) {
    await studio.providers.updateUserSettings({ locale });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(url, { waitUntil: 'networkidle2' });
    const check = async (value: string) => {
      await page.waitForFunction(label => document.querySelector('[data-content-rating]')?.textContent === label, {}, value);
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /\uFFFD/);
    };
    await check(normal);
    await page.click('[data-content-rating]');
    await check(adult);
    await page.type('[data-testid="home-composer-input"]', 'Make a scene');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="agent-output-language"]');
    await check(adult);
    await page.waitForFunction(() => document.body.innerText.includes('Director reply'));
    assert.match(await page.evaluate(() => document.body.innerText), /fixture\/adult/);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('.otv-work-summary-btn[aria-expanded=false]')?.click());
    const labels = await page.evaluate(() => {
      document.querySelectorAll<HTMLButtonElement>('.otv-prep-group:not([data-open]) button.otv-prep-group-trigger').forEach(b => b.click());
      return document.querySelectorAll('.otv-work-summary-btn').length;
    });
    assert.ok(labels);
    const titles = await page.evaluate(() => [...document.querySelectorAll('.otv-tool-label')].map(n => n.textContent));
    for (const label of expected) assert.ok(titles.includes(label), JSON.stringify(titles));
    await page.click('[data-content-rating]');
    await check(normal);
    await page.click('[data-content-rating]');
    await check(adult);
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
