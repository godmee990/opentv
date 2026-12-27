import assert from 'node:assert/strict';
import { join } from 'node:path';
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
