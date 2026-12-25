import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindH3Frames } from '../server/providers/h3-frames.ts';

test('custom FL2VA connects only supplied uploads and keeps token wiring', () => {
  const make = () => ({ '130': { class_type: 'MiniMaxH3ImageToVideo', inputs: {} as Record<string, unknown> } });
  for (const [first, last] of [['', ''], ['in/start.png', ''], ['in/start.png', 'end.png']]) {
    const graph: Record<string, { inputs: Record<string, unknown> }> = make();
    bindH3Frames(graph, first, last);
    for (const [key, name] of [['first_frame', first], ['last_frame', last]]) {
      const ref = graph[130].inputs[key] as [string, number];
      if (!name) assert.equal(ref, undefined);
      else assert.deepEqual(graph[ref[0]], { class_type: 'LoadImage', inputs: { image: name } });
    }
    const before = structuredClone(graph);
    bindH3Frames(graph, first, last);
    assert.deepEqual(graph, before);
  }
  const graph = make();
  graph[130].inputs.first_frame = ['existing', 0];
  assert.throws(() => bindH3Frames(graph, 'a', ''));
  assert.throws(() => bindH3Frames({ ...graph, 131: make()[130] }, 'a', ''));
  assert.throws(() => bindH3Frames({}, 'a', ''));
});
