import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const hashFile = data => createHash('sha256').update(data).digest('hex');
export const installed = 'E:/Apps/OpenTV/resources/app-server';
export const previousServer = '451f2b9a64fcacedf1eccf7ab2da71fb82a701eb61da4a441af76d8421a60174';
export const previousModules = {
  'chunks/chunk-LER5K2ER.mjs': '9fec48dfa8e05134a5aacfdcbdf87cecc80b321a6e236752ff9a63a8d2768975',
  'chunks/chunk-WMKEGLMM.mjs': '2ec575250a8cf06fe74cea8648c9ddae8f392753331089bfc7937d772274f20d',
  'web/dist/assets/media-refs-aNk89gor.js': 'cef07bc5eb61d60454fc32bd515b47971674c1ed992440b7102683d6b7905479',
};
export const integrationBase = 'aa5c5b9185ca6da3b03735a1815646c4028f63a5';
export const targetTree = '74b8dd0d36215c990de27cf3d556d039e5c0073424d32badb3c658ef74b75248';
export const originalFiles = '20d6bc854a001791640df0e3df61ffbf455bc8007be268fb1cf9260ac782844c';
export const productionServer = '321af9f99da92f579453900184dcf7b5358033fcf7dc6058bcc3284eb1666505';
export const productionWeb = 'c6090490306b50c7dc3a22980ceb4da04aa3dc189ee3b66623c07a047510111f';
export const h3Server = '68f95488cfbd400e87ccd7870886914cd57f88c0addc3ce734627f4d18ef7bef';
export const h3Web = '24425c6fdf3a94ea8fdf397e8a795e78e1cb99a546b5e711c605c0178131e9a9';
export const promptModules = {
  'chunks/chunk-OF6MXU4F.mjs': '80c045412797a06f11199d645b65b12fae227ad8f48abd8ddf7fd172628e2014',
  'chunks/chunk-VTBQX6LP.mjs': '4846c16f3d6b56a6f715435b18ab714dfa740ee82a9631aa16de4d2049fa733c',
  'web/dist/assets/media-refs-CFwGM3i-.js': '750b2a02b4ef99708edbea3672bbd654141d6b7ba64138930bb51acadd15378a'
};
const paths = dir => readdirSync(dir, { recursive: true }).map(f => f.replaceAll('\\', '/'))
  .filter(f => statSync(join(dir, f)).isFile()).sort();
const slot = /"OPENTV_(sensitiveGuidance|sensitiveFraming)_(?:[^"\\]|\\.)*"/g;

function stamp(source, prompts = []) {
  return source.replace(slot, (literal, name) => {
    JSON.parse(literal);
    const prompt = prompts.find(p => p.name === name);
    return JSON.stringify('OPENTV_' + name + '_' + (prompt ? JSON.parse(prompt.output) : ''));
  });
}

export function fingerprints(dir) {
  const modules = {};
  const entries = paths(dir).map(file => {
    const bytes = readFileSync(join(dir, file));
    if (bytes.includes('OPENTV_sensitive')) modules[file] = hashFile(stamp(bytes.toString()));
    return [file, modules[file] ?? hashFile(bytes)];
  });
  return { modules, tree: hashFile(JSON.stringify(entries)) };
}

export function promptChanges(dir, prompts, modules) {
  return Object.entries(modules).map(([file, hash]) => {
    const before = readFileSync(join(dir, file), 'utf8');
    if (hashFile(stamp(before)) !== hash) throw Error('Unrecognized production module ' + file);
    const after = stamp(before, prompts);
    if (hashFile(stamp(after)) !== hash) throw Error('Invalid prompt replacement');
    return { file: 'app-server/' + file, before, after };
  });
}

export function inventory(dir, files) {
  return files.map(file => {
    const path = join(dir, file);
    return [file, existsSync(path) ? hashFile(readFileSync(path)) : null];
  });
}

export function deploymentFiles(stage) {
  const files = paths(stage);
  const last = ['startup-files.json', 'web/dist/index.html', 'server/index.mjs'];
  return [...files.filter(f => !last.includes(f)), ...last];
}
