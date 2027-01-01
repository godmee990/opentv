import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { settingsStore } from '../server/v2/settings.ts';
import { adultAgentOptions } from '../shared/v2/adult-agent-models.ts';

test('adult agent recommendations preserve version order, context and input/output prices', () => {
  for (const language of ['en', 'zh'] as const) {
    const options = adultAgentOptions(language);
    assert.deepEqual(options.map(({ id, label }) => [id, ...label.split(' · ').slice(-2)]), [
      ['x-ai/grok-4.20', '2M', '$1.25/$2.50'],
      ['x-ai/grok-4.7', '500K', '$2.00/$6.00'],
      ['x-ai/grok-4.3', '1M', '$1.25/$2.50'],
      ['deepseek/deepseek-v4-flash', '1M', '$0.09/$0.18'],
      ['deepseek/deepseek-v4-pro-0813', '1M', '$1.32/$3.96'],
      ['z-ai/glm-5.4', '1M', '$1.40/$4.40'],
    ]);
    for (const { label } of options) assert.equal(/\p{Script=Han}/u.test(label), language === 'zh');
  }
});

test('v2 settings mask and preserve credentials while enforcing H3 and endpoint constraints', t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-settings-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const store = settingsStore(dir);
  assert.equal(store.read().openrouter.sensitiveModel, '');
  const output = store.read().localH3.defaults;
  assert.deepEqual([output.qualityPreset, output.width, output.height, output.durationSec], ['fast', 640, 352, 15]);
  const { defaults } = store.update({ localH3: { defaults: { qualityPreset: 'hd', width: 17, durationSec: 1 } } }).localH3;
  assert.deepEqual([defaults.qualityPreset, defaults.width, defaults.height, defaults.durationSec], ['hd', 1280, 736, 1]);
  for (const invalid of [{ durationSec: 16 }, { durationSec: 0 }, { qualityPreset: 'custom' }]) {
    assert.throws(() => store.update({ localH3: { defaults: invalid } }));
  }
  const saved = store.update({ openrouter: { apiKey: 'synthetic-1234' } });
  assert.equal(saved.openrouter.hasApiKey, true);
  assert.equal(saved.openrouter.last4, '1234');
  assert.equal('apiKey' in saved.openrouter, false);
  store.update(saved);
  store.update({ openrouter: { apiKey: '****1234' } });
  assert.throws(() => store.update({ localH3: { promptProvider: 'openrouter' } }));
  assert.throws(() => store.update({ openrouter: { baseUrl: 'https://example.org' } }));
  assert.equal(settingsStore(dir).read().openrouter.apiKey, 'synthetic-1234');
});
