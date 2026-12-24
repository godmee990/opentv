import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import messages from './storyboard-zh.json' with { type: 'json' };

const dir = 'E:/OpenTV-Exports/storyboard-diagnostics';
const files = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [];
const [latest] = files.filter(file => file.isFile() && /^storyboard-[\w-]+\.json$/.test(file.name))
  .map(file => join(dir, file.name))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
if (latest) {
  const { systemPrompt: _prompt, ...record } = JSON.parse(readFileSync(latest, 'utf8'));
  console.log(latest);
  console.log(messages[record.cause]);
  console.table(record);
} else {
  console.log(messages.none);
}
