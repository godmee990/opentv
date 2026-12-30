import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { extractProjectEntities } from '../server/projects/entities.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { createWorkflowProviderAdapter, ProviderService } from '../server/providers/store.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';

test('Entity extraction, Script and Director use the saved output language independently of UI locale', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'output-language-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  const service = new ProviderService(config);
  const store = new ProjectStore(join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Story' });
  const requests: string[] = [];
  const gateway = createWorkflowProviderAdapter(service);
  const executor = new WorkflowExecutor(store, {
    ...gateway, checksDispatch: false,
    async generateText(input) {
      requests.push(input.systemPrompt + ' ' + input.prompt);
      return { model: 'mock', text: JSON.stringify({ shots: [{ scene: 'Rain', visualPrompt: 'Street', motionPrompt: 'Pan' }] }) };
    },
  });
  for (const [index, language] of (['zh', 'en', 'zh'] as const).entries()) {
    if (index) await service.updateUserSettings({ outputLanguage: language });
    assert.equal((await new ProviderService(config).getUserSettings()).outputLanguage, language);
    const result = await extractProjectEntities(store, {
      ...gateway, async generateText(input) {
        requests.push(input.systemPrompt + ' ' + input.prompt);
        return { text: '{"entities":[]}', model: 'mock' };
      },
    }, project.id, { text: 'Rain', canvasId: canvas.id, createCharacterNodes: true });
    const extraction = requests.pop()!;
    assert.match(extraction, language === 'en' ? /English/ : /Simplified Chinese/);
    assert.doesNotMatch(extraction, /英文视觉提示词/);
    assert.match(result.entities[0].visualPrompt, language === 'en' ? /lead character/ : /东亚主角/);
    for (const type of ['script', 'director'] as const) {
      const { node } = await store.addNode(project.id, canvas.id, { type, data: { prompt: 'Storm', autoCreateWorkflow: false } });
      await executor.runNode(project.id, canvas.id, node.id, { locale: 'en-US' });
      const request = requests.pop()!;
      assert.match(request, language === 'en' ? /English/ : /Simplified Chinese/);
      assert.match(request, /visualPrompt.*motionPrompt/);
      assert.doesNotMatch(request, /English visual|cinematic English|\{\{language/);
      const saved = (await store.getCanvas(project.id, canvas.id)).nodes.find(n => n.id === node.id)!;
      assert.equal(saved.data.scriptShots?.[0].title, 'Shot 1');
      assert.match(saved.data.outputText!, language === 'en' ? /^Shot 1/ : /^镜头 1/);
    }
  }
});
