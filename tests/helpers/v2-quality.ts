import assert from 'node:assert/strict';
import type { Page } from 'puppeteer-core';
import labels from './v2-quality-labels.json' with { type: 'json' };

export async function checkQualityOptions(page: Page, selector: string, locale: keyof typeof labels) {
  const sizes = ['640×352', '832×480', '1280×736', '352×640', '480×832', '736×1280'];
  const options = await page.$$eval(selector + ' option', nodes => nodes.map(node => node.textContent));
  assert.deepEqual(options, labels[locale].map((label, i) => label + ' · ' + sizes[i]));
}
