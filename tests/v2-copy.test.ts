import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

test('v2 UI, dictionaries and registries contain intact UTF-8 copy', () => {
  const failures: string[] = [];
  const roots = ['web/src/i18n', 'web/src/v2', 'server/v2', 'shared/v2',
    'web/src/components/canvas', 'web/src/components/home'];
  const files = roots.flatMap(root => readdirSync(root, { recursive: true, encoding: 'utf8' }).map(file => join(root, file)));
  for (const file of [...files, 'web/src/api/runpod.ts', 'web/src/api/v2.ts', 'web/src/api/lab.ts', 'web/src/components/agent/ExecutionTimeline.tsx',
    'web/src/components/agent/agent-panel.css', 'server/agents/runtime.ts', 'server/agents/turn-cancellation.ts',
    'web/src/components/agent/AgentPanel.tsx', 'server/agents/turn-language.ts',
    'web/src/components/agent/ContentMode.tsx', 'server/agents/adult-decision.ts', 'server/agents/content-decision.json',
    'server/projects/entities.ts', 'server/projects/entity-copy.json', 'server/providers/compatible-default.ts', 'server/projects/account-models.ts', 'shared/output-language.ts', 'server/workflows/executor.ts', 'server/workflows/execution-provider.ts']) {
    if (!/\.(tsx?|json|css)$/.test(file)) continue;
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /^\uFEFF|\uFFFD/, file);
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
        const sql = /^\s*(SELECT|UPDATE|INSERT|DELETE|ORDER BY)\b/i.test(node.text);
        if (/\?{2}|\uFFFD|\d\?\d|\w\?s\b/.test(node.text) || (!sql && /\s\?\s/.test(node.text))
          || (ts.isJsxText(node) && node.text.trim() === '?')) {
          failures.push(file + ':' + (tree.getLineAndCharacterOfPosition(node.pos).line + 1) + ' ' + node.text.slice(0, 70));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  assert.deepEqual(failures, []);
});
