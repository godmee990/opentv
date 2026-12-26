import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

type ComfyNode = { class_type: string; inputs: Record<string, unknown> };

export function bindH3Frames(workflow: Record<string, unknown>, first: string, last: string) {
  if (!first && !last) return;
  const graph = workflow as Record<string, ComfyNode>;
  const targets = Object.values(graph).filter(n => n?.class_type === 'MiniMaxH3ImageToVideo');
  if (targets.length !== 1 || !targets[0].inputs) throw Error('Expected one H3 image-to-video node in the custom workflow.');
  const inputs = targets[0].inputs;
  let id = 1;
  for (const [key, image] of [['first_frame', first], ['last_frame', last]]) {
    if (!image) continue;
    if (key in inputs) {
      const ref = inputs[key];
      if (Array.isArray(ref) && ref[1] === 0 && graph[ref[0]]?.class_type === 'LoadImage' &&
          graph[ref[0]].inputs.image === image) continue;
      throw Error('Custom H3 workflow already binds ' + key);
    }
    while (Object.hasOwn(graph, id)) id++;
    graph[id] = { class_type: 'LoadImage', inputs: { image } };
    inputs[key] = [String(id), 0];
  }
}

export async function loadCustomWorkflowTemplate(source: string | undefined, vars: Record<string, string | number>): Promise<Record<string, unknown> | null> {
  const spec = source?.trim();
  if (!spec) return null;

  const rawText = !spec.startsWith('{') && existsSync(spec) ? await readFile(spec, 'utf8') : spec;

  let substituted = rawText;
  for (const [key, val] of Object.entries(vars)) {
    const token = `{{${key}}}`;
    const replacement = typeof val === 'number' ? String(val) : JSON.stringify(val).slice(1, -1);
    substituted = substituted.split(token).join(replacement);
  }
  const graph = JSON.parse(substituted) as Record<string, unknown>;
  bindH3Frames(graph, rawText.includes('{{FIRST_FRAME}}') ? '' : String(vars.FIRST_FRAME),
    rawText.includes('{{LAST_FRAME}}') ? '' : String(vars.LAST_FRAME));
  return graph;
}
