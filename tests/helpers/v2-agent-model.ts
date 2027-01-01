import assert from 'node:assert/strict';
import type { Page } from 'puppeteer-core';
import { adultAgentOptions } from '../../shared/v2/adult-agent-models.ts';

export async function checkAdultAgentModel(page: Page, locale: 'zh-CN' | 'en-US') {
  const select = 'select[name=adultAgentModel]';
  const input = 'input[name=customAdultAgentModel][list=v2-models]';
  const language = { 'zh-CN': 'zh', 'en-US': 'en' } as const;
  const options = adultAgentOptions(language[locale]);
  await page.waitForSelector(select);
  assert.deepEqual(await page.$$eval(select + ' optgroup option', nodes => nodes.map(node => {
    const option = node as HTMLOptionElement;
    return { id: option.value, label: option.text };
  })), options);
  assert.equal(await page.$$eval(select + ' option', nodes => nodes.length), 8);
  const hints = { 'zh-CN': /工具调用.*保存/, 'en-US': /tool calling.*Save/ };
  assert.match(await page.$eval('#v2-agent-hint', el => el.textContent), hints[locale]);
  const value = () => page.$eval(select, el => (el as HTMLSelectElement).value);
  for (const id of [options[3].id, '', 'fixture/adult']) {
    const custom = id === 'fixture/adult';
    const choice = custom ? '__custom__' : id;
    await page.select(select, choice);
    if (custom) {
      await page.waitForSelector(input);
      await page.type(input, id);
    }
    const saved = page.waitForResponse(res =>
      new URL(res.url()).pathname.endsWith('/api/v2/settings') && res.request().method() === 'PUT');
    await page.click('.v2-studio fieldset .v2-fields:first-of-type + .v2-actions button:first-child');
    assert.equal((await (await saved).json()).openrouter.adultAgentModel, id);
    await page.reload();
    await page.waitForSelector(select);
    assert.equal(await value(), choice);
    if (custom) assert.equal(await page.$eval(input, el => (el as HTMLInputElement).value), id);
    else assert.equal(await page.$(input), null);
  }
}
