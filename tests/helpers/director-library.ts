import type { TestContext } from 'node:test';
import type { createServer } from '../fixtures/server.ts';
import type { AssetRef } from '../../shared/types.ts';
import type { VideoGenerationRequest } from '../../server/providers/store.ts';
import { VALID_MP4_BUFFER } from '../fixtures/media.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { sectionRegistry } from '../../shared/h3-sections.ts';
import { suggestionModel } from '../../shared/lora.ts';
import { sensitiveWriter } from '../../shared/treatment.ts';
import type { Page } from 'puppeteer-core';
import { browserTestConfig } from './browser.ts';

export async function composeDirectorShot(page: Page, original: string, click: (id: string) => Promise<void>) {
  const choice = '[data-testid="library-choice"]';
  const read = () => page.$eval('#director-input', el => (el as HTMLTextAreaElement).value);
  const preview = () => page.$eval('.dc-preview div', el => el.textContent);
  const capture = async (name: string) => {
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, name + '.png') });
  };
  const savePreset = async (id: string, name?: string) => {
    const result = page.waitForResponse(r => r.url().endsWith('/presets') && r.request().method() === 'POST');
    if (!name) page.once('dialog', dialog => dialog.accept());
    await click('preset-' + id);
    if (name) {
      await page.focus('.dc-library form input');
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.type(name);
      await page.click('.dc-library form button[type=submit]');
    }
    assert.equal((await result).status(), 200);
    await page.waitForSelector('.dc-library-actions [role=status]');
  };
  await page.select(choice, 'detail');
  const full = await preview();
  assert.ok(full.startsWith(original + '\n'));
  page.once('dialog', dialog => dialog.dismiss());
  await click('library-apply');
  assert.equal(await read(), original);
  page.once('dialog', dialog => dialog.accept());
  await click('library-apply');
  assert.equal(await read(), full);
  await click('library-style');
  const label = await page.$eval('option[value=animation]', el => el.textContent);
  await page.type('.dc-library input[type=search]', label);
  await page.waitForSelector('[data-testid=library-choice] option:only-child');
  assert.equal(await page.$eval(choice, el => (el as HTMLSelectElement).value), 'animation');
  await capture('styles');
  const style = await preview();
  await click('library-apply');
  assert.equal(await read(), full + '\n' + style);
  await click('director-undo');
  assert.equal(await read(), full);
  await click('library-apply');
  await click('library-action');
  await page.select('.dc-library select', 'pair');
  const term = await page.$eval('option[value=exchange]', el => el.textContent);
  await page.type('.dc-library input[type=search]', term);
  await page.waitForSelector('[data-testid=library-choice] option:only-child');
  const note = await preview();
  assert.match(note, /握稳|receiver grips/);
  assert.equal(await read(), full + '\n' + style);
  await capture('actions');
  await click('library-apply');
  const composed = full + '\n' + style + '\n' + note;
  assert.equal(await read(), composed);
  assert.ok(await page.$('[data-testid=library-apply]:disabled'));
  await savePreset('create', 'Lake');
  const id = await page.$eval(choice, el => (el as HTMLSelectElement).value);
  await savePreset('rename', 'Water');
  assert.equal(await page.$eval(choice + ' option:checked', el => el.textContent), 'Water');
  assert.equal(await page.$eval(choice, el => (el as HTMLSelectElement).value), id);
  await click('profile-general');
  await page.waitForSelector('[data-testid=preset-create]');
  assert.equal(await page.$(choice + ' option[value="' + id + '"]'), null);
  await click('profile-shot');
  await page.waitForSelector('[data-testid=preset-create]');
  await page.select(choice, id);
  assert.equal(await preview(), composed);
  await page.focus('#director-input');
  await page.keyboard.down('Control');
  await page.keyboard.press('End');
  await page.keyboard.up('Control');
  await page.keyboard.type(' Hold.');
  await savePreset('update');
  const updated = composed + ' Hold.';
  assert.equal(await preview(), updated);
  await capture('personal');
  await click('library-style');
  await click('library-apply');
  await click('library-preset');
  await page.select(choice, id);
  page.once('dialog', dialog => dialog.accept());
  await click('library-apply');
  await savePreset('delete');
  assert.equal(await read(), updated);
  assert.equal(await page.$(choice + ' option[value="' + id + '"]'), null);
  return updated;
}

export async function checkDirectorConflict(page: Page, click: (id: string) => Promise<void>) {
  await page.focus('#director-input');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  const draft = 'x'.repeat(8000);
  await page.keyboard.sendCharacter(draft + ' ');
  assert.equal(await page.$eval('#director-input', el => (el as HTMLTextAreaElement).value.length), 8001);
  for (const id of ['director-save', 'library-apply', 'preset-create']) assert.ok(await page.$('[data-testid=' + id + ']:disabled'));
  await page.$eval('#director-input', el => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(el, 'Null\0test');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForSelector('#director-input[aria-invalid=true]');
  assert.ok(await page.$('[data-testid=director-save]:disabled'));
  assert.ok(await page.$('[data-testid=library-apply]:disabled'));
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.sendCharacter('Wide \n  ');
  const note = await page.$eval('.dc-preview div', el => el.textContent);
  await click('library-apply');
  assert.equal(await page.$eval('#director-input', el => (el as HTMLTextAreaElement).value), 'Wide\n' + note);
  await page.focus('#director-input');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.sendCharacter(draft);
  assert.ok(await page.$('[data-testid=library-apply]:disabled'));
  await page.evaluate(async () => {
    const path = '/api/director-center/presets';
    const { revision } = await (await fetch(path)).json();
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, action: 'create', profile: 'shot', name: 'Other', prompt: 'New' }),
    });
    if (!response.ok) throw new Error(String(response.status));
  });
  await click('preset-create');
  await page.type('.dc-library form input', '\u200b');
  assert.ok(await page.$('.dc-library form button[type=submit]:disabled'));
  await page.keyboard.press('Backspace');
  await page.type('.dc-library form input', 'Mine');
  await page.click('.dc-library form button[type=submit]');
  await page.waitForSelector('.dc-library [role=alert] button');
  await page.click('.dc-library [role=alert] button');
  await page.waitForSelector('.dc-library form button[type=submit]:enabled');
  assert.equal(await page.$eval('.dc-library form input', el => (el as HTMLInputElement).value), 'Mine');
  await page.click('.dc-library form button[type=submit]');
  await page.waitForSelector('[data-testid=preset-delete]');
  assert.equal(await page.$eval('#director-input', el => (el as HTMLTextAreaElement).value), draft);
  assert.equal(await page.$eval('.dc-preview div', el => el.textContent), draft);
  await click('preset-rename');
  await page.type('.dc-library form input', ' unsaved');
  await page.evaluate(async () => {
    const path = '/api/director-center/presets';
    const { revision, items } = await (await fetch(path)).json();
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, action: 'delete', profile: 'shot', id: items.at(-1).id }),
    });
    if (!response.ok) throw new Error(String(response.status));
  });
  await page.click('.dc-library form button[type=submit]');
  await page.waitForSelector('.dc-library [role=alert] button');
  await page.click('.dc-library [role=alert] button');
  await page.waitForSelector('[data-testid=preset-create]:enabled');
  assert.equal(await page.$('.dc-library form'), null);
  assert.equal(await page.$eval('#director-input', el => (el as HTMLTextAreaElement).value), draft);
  assert.ok(await page.$eval('.dc-page', el => el.scrollWidth <= el.clientWidth + 1));
}

export async function checkDirectorTools(page: Page, click: (name: string) => Promise<void>, calls: unknown[]) {
  const capture = async (name: string) => {
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, name + '.png') });
  };
  await click('center-scripts');
  await page.waitForSelector('#director-input');
  await page.focus('#director-input');
  await page.keyboard.press('End');
  await page.keyboard.type(' Still water.');
  await click('director-save');
  await page.waitForSelector('.dc-actions [role=status]');
  await capture('script');
  await click('center-h3');
  const read = (id: string) => page.$eval('#' + id, el => (el as HTMLTextAreaElement).value);
  const assembled = () => page.$eval('[data-testid=h3-assembled]', el => el.textContent);
  for (const [key, value] of Object.entries(sectionRegistry)) assert.equal(await read(key), value);
  assert.ok(await page.$('[data-testid=h3-reset]:disabled'));
  await click('sample-media');
  assert.match(await assembled(), /<Picture 1>[\s\S]*<Video 1>[\s\S]*<Audio 2>/);
  await click('sample-media');
  await page.focus('#summary');
  await page.keyboard.press('End');
  await page.keyboard.type(' Soft reflections.');
  await page.waitForFunction(() => document.querySelector('.dc-output pre')?.textContent.includes('Soft reflections.'));
  const save = page.waitForResponse(r => r.url().endsWith('/director-center/h3') && r.request().method() === 'POST');
  await click('h3-save');
  assert.equal((await save).status(), 200);
  await capture('h3');
  await page.reload({ waitUntil: 'networkidle2' });
  await click('center-h3');
  await page.waitForSelector('#summary');
  assert.match(await read('summary'), /Soft reflections/);
  await page.click('.dc-versions summary');
  await page.type('.dc-versions input', 'Lake');
  await click('h3-create');
  await page.waitForSelector('.dc-versions option:checked:not([value=""])');
  await page.type('#summary', ' Silver');
  await page.waitForSelector('.dc-diff');
  assert.deepEqual(await page.$$eval('.dc-diff pre', els => els.map(el => el.textContent.includes('Silver'))), [false, true]);
  await capture('h3-compare');
  page.once('dialog', dialog => dialog.accept());
  await click('h3-apply');
  assert.doesNotMatch(await read('summary'), /Silver/);
  page.once('dialog', dialog => dialog.accept());
  await click('h3-remove');
  await page.waitForSelector('[data-testid=h3-remove]', { hidden: true });
  await page.select('.dc-versions select', 'builtin');
  assert.match(await page.$eval('.dc-diff', el => el.textContent), /Soft reflections/);
  await click('treatment-sensitive');
  assert.doesNotMatch(await read('summary'), /Soft reflections/);
  assert.match(await assembled(), /Preserve the specified events/);
  await page.click('.dc-versions summary');
  assert.equal(await page.$$eval('.dc-versions option', opts => opts.length), 2);
  await page.click('.dc-output input');
  assert.match(await assembled(), /Silent\. No voices/);
  await capture('h3-sensitive');
  await page.type('#summary', '{{unknown}}');
  assert.ok(await page.$('[data-testid=h3-save]:disabled'));
  assert.equal(await page.$('[data-testid=h3-assembled]'), null);
  await click('treatment-normal');
  assert.match(await assembled(), /Soft reflections/);
  await click('treatment-sensitive');
  assert.match(await read('summary'), /unknown/);
  page.once('dialog', dialog => dialog.accept());
  await click('h3-reset');
  assert.doesNotMatch(await read('summary'), /unknown/);
  await click('center-bench');
  await click('bench-script');
  const model = () => page.$eval('.dc-output select', el => (el as HTMLSelectElement).value);
  assert.equal(await model(), suggestionModel);
  await click('treatment-sensitive');
  assert.equal(await model(), sensitiveWriter.model);
  await page.select('.dc-output select', suggestionModel);
  await click('treatment-sensitive');
  assert.equal(await model(), suggestionModel);
  await click('treatment-normal');
  await click('treatment-sensitive');
  assert.equal(await model(), suggestionModel);
  await page.select('.dc-output select', sensitiveWriter.model);
  await click('bench-preview');
  await page.waitForSelector('[data-testid=bench-system]');
  assert.match(await assembled(), /Preserve the specified events/);
  assert.match(await page.$eval('[data-testid=bench-system]', el => el.textContent), /plotPreserved/);
  await capture('bench-sensitive');
  assert.match(await page.$eval('[data-testid=bench-templates]', el => el.textContent), /{{shotTitles}}/);
  await click('treatment-normal');
  assert.equal(await page.$('[data-testid=bench-system]'), null);
  assert.ok(await page.$eval('[data-testid=bench-generate]', el => el.matches(':disabled')));
  await click('bench-preview');
  await page.waitForSelector('[data-testid=bench-system]');
  const system = await page.$eval('[data-testid=bench-system]', el => el.textContent);
  assert.match(system, /Still water/);
  const user = await page.$eval('[data-testid=bench-user]', el => el.textContent);
  assert.equal(calls.length, 0);
  await click('bench-generate');
  await page.waitForSelector('[data-testid=bench-result]');
  assert.deepEqual(calls.pop(), [{ role: 'system', content: system }, { role: 'user', content: user }]);
  assert.match(await page.$eval('.dc-output pre[data-testid=h3-assembled]', el => el.textContent), /Soft reflections/);
  await click('center-h3');
  await click('center-bench');
  await page.waitForSelector('[data-testid=bench-result]');
  await capture('bench');
  await page.setViewport({ width: 750, height: 860 });
  assert.ok(await page.$eval('.dc-page', el => el.scrollWidth <= el.clientWidth + 1));
  await capture('bench-narrow');
  await click('center-h3');
  await page.type('#summary', ' Draft');
  assert.equal(await page.evaluate(async stock => {
    const url = '/api/director-center/h3';
    const { revision, legacyRevision, profiles } = await (await fetch(url)).json();
    const templates = { normal: { ...stock, ...profiles.normal.templates }, sensitive: stock };
    return (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, legacyRevision, templates }) })).status;
  }, sectionRegistry), 200);
  const conflict = page.waitForResponse(r => r.url().endsWith('/director-center/h3') && r.status() === 409);
  await click('h3-save');
  await conflict;
  await page.waitForSelector('.dc-row [role=alert]');
  assert.match(await read('summary'), /Draft/);
  page.once('dialog', dialog => dialog.accept());
  await click('h3-reload');
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>('#summary')?.value.includes('Draft'));
  await page.setViewport({ width: 1250, height: 850 });
  await click('center-director');
}

export async function checkStoryboardVideo(t: TestContext, page: Page, url: string,
  { server, project, canvas, image, providerId, file }: {
    file: { id: string; revision: string; sha256: string; triggers: string[] };
    server: Awaited<ReturnType<typeof createServer>>; project: { id: string }; canvas: { id: string }; image: AssetRef; providerId: string;
  }) {
  await server.providers.upsertProvider({ id: providerId, kind: 'local-video', name: 'H3', enabled: true,
    baseUrl: 'http://127.0.0.1:1', notes: 'engine=comfyui;ref2va=companion' });
  await server.providers.updateUserSettings({ preferRunPodH3: true });
  const ids = [project.id, canvas.id] as const;
  const calls: string[] = [];
  t.mock.method(server.providers, 'generateVideo', async (input: VideoGenerationRequest) => {
    calls.push(input.prompt);
    return { modelId: input.model, providerId, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  });
  await server.store.addNode(...ids, { type: 'script', id: 'board', position: { x: 0, y: 0 }, data: {
    label: 'Board', mode: 'manual', scriptTreatment: 'normal', scriptShots: [
      { id: 'first', index: 1, title: 'Glide', scene: 'Lake', visualPrompt: 'Blue', durationSec: 3 },
    ],
  } });
  await server.store.addNode(...ids, { type: 'video', id: 'boat', position: { x: 500, y: 0 }, data: {
    label: 'Boat', mode: 'reference-to-video', model: 'local/minimax-h3-ref2va', providerId, prompt: 'Mist',
    seed: 42, loras: [{ id: file.id, revision: file.revision, sha256: file.sha256, triggers: file.triggers,
      name: 'sky.safetensors', strength: 0.8, enabled: true, insert: true }],
    durationSec: 3, resolution: '480p', videoTreatment: 'normal', inputAssets: [{ ...image, role: 'reference' }],
  } });
  await server.store.connectNodes(...ids, { source: 'board', target: 'boat' });
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=en-US', { waitUntil: 'networkidle2' });
  await page.$eval('.react-flow__node[data-id="boat"]', el => (el as HTMLElement).click());
  await page.waitForSelector('[data-testid=storyboard-preview-open]');
  await page.click('[data-testid=storyboard-preview-open]');
  const dialog = '[data-testid=storyboard-preview]';
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('Soft reflections.'), {}, dialog);
  const preview = await page.$eval(dialog + ' pre', el => el.textContent);
  assert.equal(preview.match(/Cloud/g)?.length, 1);
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'h3-canvas.png') });
  await page.click(dialog + ' button');
  await page.$eval('.react-flow__node[data-id="boat"]', el => (el as HTMLElement).click());
  await page.waitForSelector('[data-testid=lora-picker]');
  await page.click('[data-testid=lora-picker]');
  await page.waitForFunction(() => document.querySelector('dialog.lora > pre')?.textContent?.includes('Soft reflections.'));
  assert.ok((await page.$eval('dialog.lora > pre', el => el.textContent)).startsWith(preview));
  await page.click('dialog.lora header button');
  await page.$eval('.react-flow__node[data-id="boat"]', el => (el as HTMLElement).click());
  await page.waitForSelector('[data-testid=dock-run-btn]');
  await page.$eval('[data-testid=dock-run-btn]', el => (el as HTMLElement).click());
  await page.waitForSelector('[data-testid=review-run]');
  await page.click('[data-testid=h3-preview] summary');
  assert.equal(await page.$eval('[data-testid=h3-prompt]', el => el.textContent), preview);
  assert.equal(calls.length, 0);
  await page.click('[data-testid=review-run]');
  await t.waitFor(() => assert.deepEqual(calls, [preview]), { timeout: 8000 });
}
