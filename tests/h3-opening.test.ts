import { h3Opening } from '../shared/h3-opening.ts';
import { h3Video } from '../shared/h3-routing.ts';
import { collectConsumedNodeMediaRefs, validateCanvasNodeInputs } from '../shared/node-validation.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getOrderedIncomingEntries } from '../shared/media-refs.ts';
import { openingFixture } from './fixtures/h3-opening.ts';

test('H3 uses the shot before cast regardless of canvas layout', () => {
  const { images, canvas } = openingFixture();
  const order = () => getOrderedIncomingEntries(canvas, 'v').map(({ source }) => source.id);
  assert.deepEqual(order(), ['i2', 'i0', 'i1']);
  images[1].position.y = -100;
  assert.deepEqual(order(), ['i2', 'i0', 'i1']);
});

test('H3 shot-only mode validates one frame and leaves all wires intact', () => {
  const { video, canvas } = openingFixture();
  video.data.h3ShotOnly = true;
  const shot = h3Video(canvas, video);
  assert.equal(shot.data.model, 'local/minimax-h3-fl2va');
  assert.equal(shot.data.mode, 'image-to-video');
  assert.equal(validateCanvasNodeInputs(canvas, shot), null);
  assert.deepEqual(collectConsumedNodeMediaRefs(canvas, shot).map(ref => ref.relativePath), ['assets/images/2.png']);
  assert.equal(h3Opening(canvas, shot)?.prefix, '');
  assert.deepEqual(canvas.edges.map(e => e.targetHandle), ['ref_image', 'ref_image', 'ref_image']);
  shot.data.h3ShotOnly = false;
  const refs = h3Video(canvas, shot);
  assert.equal(refs.data.mode, 'reference-to-video');
  assert.deepEqual(collectConsumedNodeMediaRefs(canvas, refs).map(ref => ref.relativePath), ['assets/images/2.png', 'assets/images/0.png', 'assets/images/1.png']);
  assert.match(h3Opening(canvas, refs)?.prefix ?? '', /^<Picture 1>.*opening.*<Picture 2>, <Picture 3>.*identity only/);
});

test('H3 respects asset roles and preserves indexed, ambiguous and mixed inputs', () => {
  const { video, images, canvas } = openingFixture();
  images[2].data.label = 'Unknown';
  assert.equal(h3Opening(canvas, video), undefined);
  images[2].data.outputAssets![0].category = 'scene';
  assert.equal(h3Opening(canvas, video)?.entries[0].asset.id, 'a2');
  video.data.prompt = 'Use <Picture 1> as the portrait.';
  assert.equal(h3Opening(canvas, video), undefined);
  video.data.prompt = 'Rain';
  video.data.providerId = 'other';
  assert.equal(h3Opening(canvas, video), undefined);
  video.data.providerId = 'local-minimax-h3';
  video.data.h3ShotOnly = true;
  for (const kind of ['audio', 'video', 'image'] as const) {
    video.data.inputAssets = [{ id: 'new', kind, name: 'extra', relativePath: 'extra', createdAt: '' }];
    assert.equal(h3Video(canvas, video).data.mode, 'reference-to-video');
    assert.equal(h3Opening(canvas, video), undefined);
  }
});
