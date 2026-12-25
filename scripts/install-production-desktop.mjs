import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { compileSources, desktopRunning, plan } from './deploy-opentv-prompts.mjs';
import { deploymentFiles, fingerprints, hashFile, installed, integrationBase, inventory, originalFiles,
  promptChanges, promptModules, targetTree } from './production-bundles.mjs';

const digest = rows => hashFile(JSON.stringify(rows));
const current = path => existsSync(path) ? hashFile(readFileSync(path)) : null;
const root = resolve(process.argv[2]);
const stage = join(root, 'stage');
const backup = join(root, 'before');
const manifest = join(root, 'manifest.json');
const action = process.argv[3];
const archive = join(installed, '../app.asar');
if (current(archive) !== '1949f4a539534b1035388cea65baa66bd04ba9a3d350e1b746a02bfd7f5c3155') throw Error('Unexpected desktop archive');
if (action === 'stage') {
  if (existsSync(manifest) || plan().length) throw Error('Check backup location and current desktop');
  const build = resolve(process.argv[4]);
  if (fingerprints(build).tree !== targetTree) throw Error('Unexpected compiled desktop');
  const files = deploymentFiles(build);
  const before = inventory(installed, files);
  if (digest(before) !== originalFiles) throw Error('Unexpected desktop files');
  for (const [file, hash] of before) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    copyFileSync(join(build, file), join(stage, file), 1);
    if (hash && hash !== current(join(stage, file))) {
      mkdirSync(dirname(join(backup, file)), { recursive: true });
      copyFileSync(join(installed, file), join(backup, file), 1);
      if (current(join(backup, file)) !== hash) throw Error('Backup mismatch ' + file);
    }
  }
  for (const change of promptChanges(stage, compileSources(integrationBase), promptModules)) {
    writeFileSync(join(root, change.file.replace('app-server/', 'stage/')), change.after);
  }
  if (fingerprints(stage).tree !== targetTree) throw Error('Stage mismatch');
  const entries = before.map(([file, hash]) => ({ file, before: hash, after: current(join(stage, file)) }));
  writeFileSync(manifest, JSON.stringify(entries, null, 2), { flag: 'wx' });
  console.log('Staged', entries.length, 'changed', entries.filter(e => e.before !== e.after).length);
} else {
  if (!['preflight', 'install', 'verify', 'restore'].includes(action)) throw Error('Use stage, preflight, install, verify or restore');
  const files = deploymentFiles(stage);
  const entries = JSON.parse(readFileSync(manifest, 'utf8'));
  if (fingerprints(stage).tree !== targetTree || entries.length !== files.length ||
      digest(entries.map(e => [e.file, e.before])) !== originalFiles ||
      entries.some((e, i) => e.file !== files[i] || e.after !== current(join(stage, e.file)))) throw Error('Invalid stage');
  const changes = entries.filter(e => e.before !== e.after);
  if (changes.some(e => e.before && current(join(backup, e.file)) !== e.before)) throw Error('Invalid backup');
  if (['install', 'preflight'].includes(action) && promptChanges(stage, compileSources(integrationBase), promptModules).some(c => c.before !== c.after)) {
    throw Error('Source prompts changed after staging');
  }
  if (action === 'preflight') {
    if (digest(inventory(installed, files)) !== originalFiles) throw Error('Original installation changed');
    console.log('Verified original installation, stage and rollback for', changes.length, 'changes');
    process.exit(0);
  }
  const restore = action === 'restore';
  const desired = restore ? 'before' : 'after';
  if (action !== 'verify' && desktopRunning()) throw Error('Save and quit OpenTV first');
  for (const entry of entries) {
    const hash = current(join(installed, entry.file));
    if (hash !== entry.before && hash !== entry.after) throw Error('Unexpected file ' + entry.file);
    if (action === 'verify' && hash !== entry.after) throw Error('Not installed ' + entry.file);
  }
  let count = 0;
  for (const entry of restore ? changes.reverse() : changes) {
    const path = join(installed, entry.file);
    const hash = current(path);
    if (hash === entry[desired]) continue;
    if (hash !== entry[restore ? 'after' : 'before']) throw Error('Concurrent edit ' + path);
    if (entry[desired] === null) {
      const retired = join(root, 'retired', entry.file);
      mkdirSync(dirname(retired), { recursive: true });
      renameSync(path, retired);
    } else {
      mkdirSync(dirname(path), { recursive: true });
      const temp = path + '.' + randomUUID() + '.tmp';
      copyFileSync(join(restore ? backup : stage, entry.file), temp, 1);
      if (current(temp) !== entry[desired] || current(path) !== hash) throw Error('Concurrent edit ' + path);
      renameSync(temp, path);
    }
    if (current(path) !== entry[desired]) throw Error('Read-back failed ' + path);
    count++;
  }
  if (entries.some(e => current(join(installed, e.file)) !== e[desired])) throw Error('Final verification failed');
  console.log(action, 'verified', entries.length, 'files, changed', count);
}
