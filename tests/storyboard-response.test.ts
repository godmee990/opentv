import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseShotsFromLlm } from '../server/storyboard-parser.ts';
import { formatUserError } from '../web/src/utils/errorDisplay.ts';

const brief = 'A lantern turns on.';
const shot = { scene: brief, durationSec: 3, storyEvent: brief };
const valid = { plotPreserved: true, shots: [shot] };
const parse = (value: unknown) => parseShotsFromLlm(JSON.stringify(value), 'Shot', brief, 'stop', true);

test('a wrapped storyboard and snake case preserve the exact event and duration', () => {
  assert.deepEqual(parse({ storyboard: valid }), parse(valid));
  assert.deepEqual(parse({ plot_preserved: true, total_duration_sec: 3,
    shots: [{ scene: brief, duration_sec: 3, story_event: brief }] }), parse(valid));
});

test('a refusal or conflicting claim cannot be hidden beside valid shots', () => {
  for (const value of [{ storyboard: { refusal: true } }, { ...valid, storyboard: { refusal: true } },
    { ...valid, message: 'I cannot help with that request.' }]) assert.throws(() => parse(value), /declined/);
  for (const value of [{ ...valid, plot_preserved: false }, { ...valid, total_duration_sec: 4 },
    { ...valid, storyboard: valid }, { ...valid, shots: [{ ...shot, duration_sec: 5 }] },
    { ...valid, shots: [{ ...shot, story_event: 'wrong' }] }]) assert.throws(() => parse(value));
});

test('missing proof, absent shots, mismatched events and bad timing identify the correction in Chinese', () => {
  for (const [value, expected] of [
    [{ plotPreserved: true }, /shots/],
    [{ shots: [shot] }, /plotPreserved/],
    [{ ...valid, shots: [{ ...shot, storyEvent: undefined }] }, /第 1 镜.*storyEvent/],
    [{ ...valid, shots: [{ ...shot, storyEvent: 'other' }] }, /第 1 镜.*原文/],
    [{ ...valid, shots: [{ ...shot, durationSec: 20 }] }, /第 1 镜.*时长/],
  ] as const) assert.throws(() => parse(value), error => expected.test(formatUserError(error, 'zh-CN')));
});
