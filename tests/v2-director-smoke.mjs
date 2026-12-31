import { stages } from '../server/v2/prompt-registry.ts';
import assert from 'node:assert/strict';

export async function verifyDirector(page, label) {
  const id = 'v2.ref2va.standard';
  const stage = '[data-stage="ref2va_expand"]';
  const selected = '[data-slot="' + id + '"]';
  const editor = '.v2-editor textarea';
  const value = () => page.$eval(editor, el => el.value);
  const custom = 'Director smoke · ' + label;
  async function open() {
    await page.waitForSelector('.v2-studio > .v2-actions button:nth-child(3)');
    const button = '.v2-studio > .v2-actions button:nth-child(3)';
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text),
      {}, button, label);
    await page.click(button);
    await page.waitForSelector('[data-director="flow"]');
    await page.click('[data-director="flow"]');
    await page.waitForSelector(stage);
    assert.equal(await page.$$eval('[data-stage]', nodes => nodes.length), stages.length);
    await page.click(stage);
    await page.waitForSelector('[data-stage="h3_render"].v2-down');
    await page.waitForSelector('[data-stage="user_input"].v2-up');
    assert.equal(await page.$$eval('.v2-slots > button', nodes => nodes.length), 4);
    await page.click(selected);
    await page.waitForSelector(selected + '[aria-pressed=true]');
  }
  await open();
  const baseline = await value();
  assert.match(baseline, /^You write MiniMax-H3/);
  await page.focus(editor);
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.sendCharacter(custom);
  await page.click('[data-action="save"]');
  await page.waitForSelector('[data-action="reset"]:enabled');
  await page.reload();
  await open();
  assert.equal(await value(), custom);
  await page.click('[data-view="baseline"]');
  assert.equal(await value(), baseline);
  await page.click('[data-view="effective"]');
  await page.waitForFunction(text => document.querySelector('.v2-editor textarea[readonly]')?.value === text, {}, custom);
  await page.click('[data-action="test"]');
  await page.waitForSelector('[data-action="trace"]');
  const url = page.url();
  await page.click('[data-action="trace"]');
  await page.waitForSelector('.v2-detail[open] pre');
  assert.equal(page.url(), url);
  assert.equal(await value(), custom);
  const messages = await page.$eval('.v2-detail section:nth-of-type(2) pre', el => JSON.parse(el.textContent));
  assert.deepEqual(messages[0], { role: 'system', text: custom });
  await page.keyboard.press('Escape');
  await page.waitForSelector('.v2-detail', { hidden: true });
  assert.equal(await value(), custom);
  await page.click('[data-action="history"]');
  await page.waitForSelector('.v2-table tbody tr');
  assert.equal(await page.$eval('input[name=promptSlotId]', el => el.value), id);
  await open();
  page.once('dialog', dialog => dialog.accept());
  await page.click('[data-action="reset"]');
  await page.waitForFunction(text => document.querySelector('.v2-editor textarea')?.value === text, {}, baseline);
  console.log(label, 'graph, save, reload, preview, test, audit, reset passed');
}
