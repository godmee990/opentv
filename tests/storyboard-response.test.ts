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

const timed = '**【场景1：晨，3秒】**\r\n\r\n列车到站。\r\n司机：“早！”\r\n\r\n## **【场景2：午，12秒】**\r\n灯灭。\r\n【场景3：夜，15秒】\r\n雨停。';
const staged = [3, 12, 15].map((durationSec, i) => ({
  sourceIndex: i + 1, scene: '站台', camera: '推近', visualPrompt: '<Picture 1>', durationSec,
}));
const bind = (shots: unknown[], source = timed) =>
  parseShotsFromLlm(JSON.stringify({ plotPreserved: true, shots }), 'Shot', source, 'stop', true);

test('timed shots bind exact original paragraphs and dialogue without provider transcription', () => {
  const result = bind(staged);
  assert.equal(result.totalDurationSec, 30);
  assert.deepEqual(result.shots.map(s => s.storyEvent), ['列车到站。\r\n司机：“早！”', '灯灭。', '雨停。']);
  assert.equal(result.shots[0].dialogue, '司机：“早！”');
  assert.equal(result.shots[0].camera, '推近');
  assert.equal(result.shots[0].visualPrompt, '<Picture 1>');
});

test('conflicting source identity, prose, timing, refusals and malformed blocks fail closed', () => {
  for (const override of [{ sourceIndex: 2 }, { sourceIndex: undefined }, { index: 3 },
    { storyEvent: '列车离站' }, { durationSec: 4 }, { dialogue: '晚！' }, { refused: true }]) {
    assert.throws(() => bind([{ ...staged[0], ...override }, ...staged.slice(1)]));
  }
  assert.throws(() => bind(staged.slice(1)));
  for (const bad of ['场景1', '场景4', '场景二']) assert.throws(() => bind(staged, timed.replace('场景2', bad)));
  assert.throws(() => bind(staged, timed + '\n总时长31秒'));
});

test('untimed events recover original punctuation but do not accept changed words', () => {
  assert.equal(bind([{ ...shot, storyEvent: '车来, 雨停!' }], '车来，雨停！').shots[0].storyEvent, '车来，雨停！');
  assert.equal(bind([{ ...shot, storyEvent: 'Train arrives。' }], 'Train  arrives.').shots[0].storyEvent, 'Train  arrives.');
  assert.throws(() => bind([{ ...shot, storyEvent: '车走, 雨停!' }], '车来，雨停！'));
});

test('freeform staging groups ordered paragraphs without gaps, invented IDs or rewritten speech', () => {
  const source = 'Station.\r\n\r\nA train arrives.\r\n\r\n“Go!” she calls.\r\n\r\nLights dim.';
  const plan = [
    { scene: 'Platform', durationSec: 5, sourceIndices: [1, 2] },
    { scene: 'Cab', durationSec: 7, sourceIndices: [3, 4] },
  ];
  const result = bind(plan, source);
  assert.equal(result.shots[0].storyEvent, 'Station.\r\n\r\nA train arrives.');
  assert.equal(result.shots[1].storyEvent, '“Go!” she calls.\r\n\r\nLights dim.');
  assert.equal(result.shots[1].dialogue, '“Go!”');
  for (const sourceIndices of [[2, 3, 4], [4, 3], [3], [3, 5], [], ['3', '4']]) {
    assert.throws(() => bind([plan[0], { ...plan[1], sourceIndices }], source));
  }
  for (const extra of [{ refusal: true }, { storyEvent: 'Train explodes.' }, { dialogue: 'Stay!' }, { sourceIndex: 1 }]) {
    assert.throws(() => bind([{ ...plan[0], ...extra }, plan[1]], source));
  }
});

test('all four freeform groups retain the source, including the final three paragraphs', () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => 'Platform ' + (i + 1) + '.');
  const source = paragraphs.join('\n\n');
  const shots = [1, 4, 7, 10].map(id => ({
    sourceIndices: [id, id + 1, id + 2], scene: 'Station', durationSec: 4,
  }));
  const result = bind(shots, source);
  assert.equal(result.shots.map(s => s.storyEvent).join('\n\n'), source);
  assert.equal(result.shots[3].storyEvent, 'Platform 10.\n\nPlatform 11.\n\nPlatform 12.');
  for (const i of [1, 3]) {
    const changed = shots.map((shot, j) => i === j ? { ...shot, storyEvent: 'Wrong station.' } : shot);
    assert.throws(() => bind(changed, source), new RegExp('shot ' + (i + 1)));
  }
});
