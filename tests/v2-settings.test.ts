import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { settingsStore } from '../server/v2/settings.ts';

test('v2 settings mask and preserve credentials while enforcing H3 and endpoint constraints', t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-settings-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const store = settingsStore(dir);
  assert.equal(store.read().openrouter.sensitiveModel, '');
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
