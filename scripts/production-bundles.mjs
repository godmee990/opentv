import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const hashFile = data => createHash('sha256').update(data).digest('hex');
export const installed = 'E:/Apps/OpenTV/resources/app-server';
export const integrationBase = '5566017cfa58759e741994790ec89c6860fd36a3';
export const targetTree = '473e9b1ddb7d220db60bf8da42384cd373b6dcfd8b0f3d9aa1167e916a56e819';
export const originalFiles = 'd3a207cf78b3b384bb7a87df893513370d817ba619d968dca31550e428a5b49e';
export const productionServer = '451f2b9a64fcacedf1eccf7ab2da71fb82a701eb61da4a441af76d8421a60174';
export const promptModules = {
  'chunks/chunk-LER5K2ER.mjs': '9fec48dfa8e05134a5aacfdcbdf87cecc80b321a6e236752ff9a63a8d2768975',
  'chunks/chunk-WMKEGLMM.mjs': '2ec575250a8cf06fe74cea8648c9ddae8f392753331089bfc7937d772274f20d',
  'web/dist/assets/media-refs-aNk89gor.js': 'cef07bc5eb61d60454fc32bd515b47971674c1ed992440b7102683d6b7905479',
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
