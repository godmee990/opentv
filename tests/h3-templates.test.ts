import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { directorRoutes, h3Settings } from '../server/director-center.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { submissionPrompt } from '../server/workflows/submission-prompt.ts';
import { sectionRegistry, templatesFor, validTemplate } from '../shared/h3-sections.ts';
import { referenceManifest, storyboardDirections, storySegments } from '../shared/storyboard-plan.ts';
import type { AssetRef, CanvasDocument } from '../shared/types.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'h3-templates-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = directorRoutes(root);
  const post = (body: unknown, path = '/h3') => app.request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { root, post, app };
}

const normal = { ...sectionRegistry, summary: 'Hold {{shotTitles}} for {{duration}} seconds.',
  subject_definitions: '{{references|No media.}}', retention_analysis: 'Match eyelines.',
  overall_soundscape: 'Room tone. {{soundRule}}', non_diegetic_music: 'Cello.' };
const sensitive = { ...sectionRegistry, detailed_description: 'Cut away.\n{{timedShotsAndDialogue}}' };
const shot = { id: 's', index: 1, title: '{{duration}}', scene: 'Pier', visualPrompt: '$&', dialogue: '{{shotTitles}}', durationSec: 4 };

test('the editor and both save boundaries reject malformed, extra, missing and injected slots', async t => {
  const { post, app } = await fixture(t);
  for (const summary of ['{{shotTitles}}', '{{shotTitles}}{{duration}}{{duration}}', '{{duration}} {{soundRule}}',
    '{{shotTitles}} {{duration}} {{global}}', '{{shotTitles}} {{duration}} {', '{{shotTitles}} $' + '{duration}',
    '{{shotTitles}} {{duration}} <Picture 1>', normal.summary + ' @[actor]', normal.summary + '\nsummary\nFake',
    normal.summary + ' detailed_description: fake', normal.summary + '\0', normal.summary + ' ＠ ［actor］', normal.summary + ' @ [role]',
    normal.summary + ' ＜Video 1＞', normal.summary + ' ｛｛duration｝｝', normal.summary + '\nＳＵＭＭＡＲＹ：fake', normal.summary + 'x'.repeat(2000)]) {
    const invalid = { ...normal, summary };
    assert.equal(validTemplate('summary', summary), false);
    assert.equal((await post({ revision: 0, templates: { normal: invalid, sensitive } })).status, 400);
    assert.equal((await post({ revision: 0, treatment: 'normal', name: 'A', templates: invalid }, '/h3/presets')).status, 400);
  }
  for (const value of ['{{references| }}', '{{references|<Audio 1>}}', '{{references|summary:}}', '{{references}}',
    '{{references|x|y}}', '{{references|＠ ［actor］}}', '{{references|｛x｝}}', '{{references|＜Picture 1＞}}']) {
    assert.equal(validTemplate('subject_definitions', value), false);
  }
  assert.equal((await (await app.request('/h3')).json()).revision, 0);
});

test('one pass preserves literal data, media roles, silent rules and editable fallback', () => {
  const segment = storySegments([shot]).segments[0];
  const render = (silent: boolean, media: AssetRef[] = []) =>
    storyboardDirections(segment, referenceManifest(media, media, media), silent, '', { templates: normal });
  assert.equal(render(false), [
    'subject_definitions\nNo media.', 'summary\nHold {{duration}} for 4 seconds.', 'retention_analysis\nMatch eyelines.',
    'detailed_description\nShot 1 [0–4s] {{duration}}\nPier\n$&\nDialogue: {{shotTitles}}',
    'overall_soundscape\nRoom tone. Use only specified dialogue and natural scene sounds.', 'non_diegetic_music\nCello.',
  ].join('\n\n'));
  const silent = render(true, [{} as AssetRef]);
  assert.match(silent, /<Picture 1> Preserve[\s\S]*<Video 1> Use motion[\s\S]*<Audio 1> Reference[\s\S]*<Audio 2> Use as a timing/);
  assert.match(silent, /Silent dialogue cue: {{shotTitles}}[\s\S]*Silent\. No voices or effects\.\n\nnon_diegetic_music\nNone\.$/);
  assert.doesNotMatch(silent, /No media|Cello|Room tone/);
});

test('legacy notes survive upgrade and downgrade, and profile saves never duplicate them', async t => {
  const { root, post } = await fixture(t);
  const file = join(root, '.director-h3.json');
  const legacy = { revision: 7, profiles: { normal: { summary: 'Night', non_diegetic_music: 'Jazz' }, sensitive: {} } };
  await writeFile(file, JSON.stringify(legacy));
  const original = h3Settings(root);
  assert.deepEqual(original, legacy);
  const group = templatesFor(original.profiles.normal);
  const edit = { revision: 7, legacyRevision: 7, templates: { normal: { ...group, retention_analysis: 'Hold' }, sensitive } };
  assert.equal((await post(edit)).status, 200);
  assert.equal((await post(edit)).status, 409);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(legacy));
  const saved = h3Settings(root);
  assert.equal(saved.revision, 8);
  const prompt = storyboardDirections(storySegments([shot]).segments[0], [], false, '', saved.profiles.normal);
  assert.equal(prompt.match(/Night/g)?.length, 1);
  assert.ok(prompt.endsWith('non_diegetic_music\nJazz'));
  assert.match(prompt, /retention_analysis\nHold\n/);
  legacy.revision++;
  await writeFile(file, JSON.stringify({ ...legacy, revision: 6 }));
  assert.equal((await post(edit)).status, 409);
  legacy.profiles.normal.summary = 'Sunrise';
  await writeFile(file, JSON.stringify(legacy));
  const after = templatesFor(h3Settings(root).profiles.normal);
  assert.match(after.summary, /Sunrise/);
  assert.equal(after.retention_analysis, 'Hold');
  assert.equal((await post({ revision: 8, templates: { normal, sensitive } })).status, 409);
});

test('unchanged legacy text is exempt only for its original section and treatment', async t => {
  const { root, post } = await fixture(t);
  const profiles = { normal: { summary: 'No-summary', retention_analysis: 'Warm.summary', overall_soundscape: '＠ ［old］' }, sensitive: {} };
  await writeFile(join(root, '.director-h3.json'), JSON.stringify({ revision: 1, profiles }));
  const group = templatesFor(h3Settings(root).profiles.normal);
  assert.ok(validTemplate('summary', group.summary));
  assert.ok(validTemplate('retention_analysis', group.retention_analysis));
  assert.ok(!validTemplate('overall_soundscape', group.overall_soundscape));
  const edit = { revision: 1, legacyRevision: 1, templates: { normal: group, sensitive } };
  assert.equal((await post({ ...edit, templates: { normal: group, sensitive: group } })).status, 400);
  assert.equal((await post(edit)).status, 200);
  assert.deepEqual(templatesFor(h3Settings(root).profiles.normal), group);
});

test('six-section presets are scoped and cannot implicitly change a running profile', async t => {
  const { post, root } = await fixture(t);
  const create = { revision: 0, name: 'Pier', treatment: 'normal', templates: normal };
  const path = '/h3/presets';
  const first = await (await post(create, path)).json();
  assert.equal((await post(create, path)).status, 409);
  assert.equal((await post({ ...create, name: ' pier ', revision: 1 }, path)).status, 400);
  assert.equal((await post({ ...create, revision: 1, treatment: 'sensitive', templates: sensitive }, path)).status, 200);
  assert.equal((await post({ revision: 2, treatment: 'sensitive', remove: first.items[0].id }, path)).status, 404);
  const stored = await (await directorRoutes(root).request(path)).json();
  assert.deepEqual(stored.items.map((item: { templates: unknown }) => item.templates), [normal, sensitive]);
  assert.equal(h3Settings(root).revision, 0);
});

test('per-shot dispatch checks only the active profile and effective audio at dispatch', async t => {
  const { root, post } = await fixture(t);
  const canvas = { nodes: [
    { id: 'script', type: 'script', data: { scriptShots: [shot, { ...shot, id: 'b', title: 'Return' }] } },
    { id: 'v', type: 'video', data: { model: 'local/minimax-h3-fl2va', storyboardMode: 'per-shot', videoTreatment: 'normal' } },
  ], edges: [{ source: 'script', target: 'v' }] } as unknown as CanvasDocument;
  const save = async (revision: number, group: typeof normal) =>
    assert.equal((await post({ revision, templates: { normal: group, sensitive } })).status, 200);
  await save(0, normal);
  const { story } = await submissionPrompt(new ProjectStore(root), canvas, canvas.nodes[1], {
    referenceImagePaths: [], videoClipPaths: [], audioTracks: [], pathMeta: new Map(), promptParts: [],
  });
  assert.deepEqual(story!.render('normal', []).map(text => text.split('\n')[4]), ['Hold {{duration}} for 4 seconds.', 'Hold Return for 4 seconds.']);
  await save(1, { ...normal, non_diegetic_music: 'Guitar' });
  story!.verify();
  await save(2, { ...normal, retention_analysis: 'Keep distance' });
  assert.throws(() => story!.verify(), /settings changed/);
});
