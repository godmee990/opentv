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
