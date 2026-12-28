import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { ActionProgress } from '../../shared/v2/actions.ts';
import { transaction, type ActionStore } from './action-store.ts';
import gallery from './action-gallery.json' with { type: 'json' };

const host = 'https://ai-pose-gallery.anhao.app/';
const angles = ['front', 'high', 'low', 'side', 'diag'];
const categories = new Map(Object.entries(gallery.categories));
const titles = new Map(Object.entries(gallery.titles));
const fields = z.object({
  id: z.string(), 体系: z.string(), 姿势编号: z.string().regex(/^P\d+$/), 分类: z.string(),
  姿势名称: z.string(), 角度: z.string(), 缩略图: z.string(), 原图: z.string(),
});

export function parseGallery(data: unknown) {
  const rows = z.array(z.looseObject({ 体系: z.string() })).parse(data)
    .filter(row => row.体系 === gallery.system).map(row => {
      const item = fields.parse(row);
      const poseId = 'pair60_' + item.姿势编号;
      const angle = item.id.split('_').at(-1)!;
      if (!angles.includes(angle) || item.id !== poseId + '_' + angle ||
        item.缩略图 !== 'thumbs/' + item.id + '.jpg' || item.原图 !== 'img/' + item.id + '.png') {
        throw new Error('Unexpected pose image path');
      }
      return { ...item, poseId, angle };
    });
  if (!rows.length || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Invalid gallery index');
  return rows;
}

async function get(send: typeof fetch, path: string) {
  const response = await send(host + path, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
  return response;
}

async function archive(dir: string, path: string, send: typeof fetch) {
  const file = join(dir, 'action-poses', path);
  const valid = (bytes: Buffer) => path.endsWith('.jpg')
    ? bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
    : bytes.readUInt32BE(0) === 0x89504e47 && bytes.subarray(-8, -4).toString('ascii') === 'IEND';
  const old = await readFile(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (old && old.length >= 12 && valid(old)) return old.length;
  const bytes = Buffer.from(await (await get(send, path)).arrayBuffer());
  if (bytes.length < 12 || !valid(bytes)) throw new Error('Invalid image: ' + path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file + '.part', bytes);
  await rename(file + '.part', file);
  return bytes.length;
}

export async function crawl(dir: string, store: ActionStore, send: typeof fetch, progress: ActionProgress) {
  const rows = parseGallery(await (await get(send, 'data/pose-zh.json')).json());
  progress.total = rows.length;
  store.run(db => transaction(db, () => {
    const pose = db.prepare(`INSERT INTO v2_action_poses
      (pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(pose_id) DO UPDATE SET category_zh=excluded.category_zh,name_zh=excluded.name_zh`);
    const image = db.prepare(`INSERT INTO v2_action_pose_images
      (image_id,pose_id,angle_zh,angle_en,remote_thumb_url,remote_orig_url,local_thumb_path,local_orig_path,sort_order)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(image_id) DO UPDATE SET angle_zh=excluded.angle_zh`);
    for (const row of rows) {
      const category = categories.get(row.分类) ?? 'Partner pose';
      pose.run(row.poseId, row.体系, row.姿势编号, row.分类, category, row.姿势名称,
        titles.get(row.姿势编号) ?? category + ' ' + row.姿势编号);
      image.run(row.id, row.poseId, row.角度, row.angle, host + row.缩略图, host + row.原图,
        join('action-poses', row.缩略图), join('action-poses', row.原图), angles.indexOf(row.angle));
    }
  }));
  async function worker() {
    while (!progress.stopped) {
      const row = rows.shift();
      if (!row) return;
      let size = 0;
      try {
        await archive(dir, row.缩略图, send);
        size = await archive(dir, row.原图, send);
        progress.completed++;
      } catch (error) {
        progress.error ??= String(error);
      }
      store.run(db => db.prepare('UPDATE v2_action_pose_images SET download_status=?,byte_size=? WHERE image_id=?')
        .run(size ? 'downloaded' : 'failed', size, row.id));
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker));
}
