import { existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { captureMarker } from '../server/storyboard-diagnostic.ts';
import { join, resolve } from 'node:path';
import messages from './storyboard-zh.json' with { type: 'json' };

const dir = 'E:/OpenTV-Exports/storyboard-diagnostics';
const [action, project, canvas, node] = process.argv.slice(2);
if (action) {
  if (!['once', 'off', 'status'].includes(action) || !project || !canvas || !node) {
    throw Error('Usage: node scripts/latest-storyboard.mjs [once|off|status projectId canvasId nodeId]');
  }
  mkdirSync(dir, { recursive: true });
  if (realpathSync(dir) !== resolve(dir)) throw Error('Unexpected diagnostics directory');
  const marker = captureMarker(dir, project, canvas, node);
  if (action === 'once' && !existsSync(marker)) writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  if (action === 'off' && existsSync(marker)) unlinkSync(marker);
  console.log(existsSync(marker) ? 'Capture next writer response once (private text)' : 'Capture off');
  process.exit(0);
}
const files = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [];
const [latest] = files.filter(file => file.isFile() && /^storyboard-[\w-]+\.json$/.test(file.name))
  .map(file => join(dir, file.name))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
if (latest) {
  const { systemPrompt: _prompt, ...record } = JSON.parse(readFileSync(latest, 'utf8'));
  console.log(latest);
  console.log(messages[record.cause]);
  console.table(record);
  const raw = latest.replace(/\.json$/, '.raw.txt');
  if (existsSync(raw)) console.log(raw);
} else {
  console.log(messages.none);
}
