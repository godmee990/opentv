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
export const labRevision = '3edabeaa47cd04b3de33ad75fee0efab7a6fe48f';
export const integrationBase = '29749619ec68ae6bc343e11c3064da0e8164f986';
export const targetTree = '3bfd4257c2e21d143c1eba61923a6f9d4ce19b53d52822735995fd55e040b5d3';
export const originalFiles = '660d0d1136f0bfcd812c7b07b6aca8ee7bb07d72f2e19731367979ba047e98d5';
export const productionServer = '7f3ffd1e5618505baf06620fe6c3272081cd67ae300bea0081b9fbbf9609d73a';
export const productionWeb = '3d0b830624dfe690fd52b1bc0b0fe1c629faf878421d5d2aa7b133bbfe1cf476';
export const openingServer = '1e9759f873da1d1bd3d65fd9109ec6e77d962b04cb1d92abac41ccbef408500e';
export const openingWeb = '036493ebe8bb2344e90351354dc2dc4d75795d9575e2b33f93028b1dda620366';
export const labServer = '5c3487e6127733f61259a3a553a370324b1bd1ba110a7eeba347906fc3fb7f9d';
export const labWeb = 'c6090490306b50c7dc3a22980ceb4da04aa3dc189ee3b66623c07a047510111f';
export const h3Server = '68f95488cfbd400e87ccd7870886914cd57f88c0addc3ce734627f4d18ef7bef';
export const h3Web = '24425c6fdf3a94ea8fdf397e8a795e78e1cb99a546b5e711c605c0178131e9a9';
export const promptModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-BX6mP_X6.js': '1cb4b7914b3e629983703b9645ea7b0885a7361d60d24846c5f169e0f3815123'
};
export const openingModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-6TmFKxT8.js': '391dad252534c7014a5e6992d4ecc33f66f24d24f51462ca9d61e78a5b6835fe'
};
export const labModules = {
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
