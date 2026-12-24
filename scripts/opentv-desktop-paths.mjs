import { createHash } from 'node:crypto';
import { win32 } from 'node:path';

const projects = 'E:/OpenTV-Projects';
export const exportsDir = 'E:/OpenTV-Exports';
const sameRoot = path => typeof path === 'string' && win32.relative(projects, path) === '';

export function launchEnvironment(parent, configured) {
  if (!sameRoot(configured)) throw Error('Check the persistent OPENTV_PROJECTS_DIR setting.');
  const env = Object.fromEntries(Object.entries(parent).filter(([key]) =>
    key.toUpperCase() !== 'OPENTV_PROJECTS_DIR'));
  return { ...env, OPENTV_PROJECTS_DIR: projects };
}

export function checkHealth(reply, pid) {
  if (!reply.ok || reply.pid !== pid || reply.version !== '0.1.13') throw Error('Wrong desktop service.');
  if (!sameRoot(reply.projectsDir)) throw Error('Wrong project directory. Save and quit OpenTV, then run again.');
}

const digest = data => createHash('sha256').update(data).digest('hex');

export function desktopArchive(input) {
  const original = '1949f4a539534b1035388cea65baa66bd04ba9a3d350e1b746a02bfd7f5c3155';
  const patched = '1cbbd561f780985c3113c271f55ec520ba7576522facf1cb1db08d7a3488f8d4';
  const hash = digest(input);
  if (hash === patched) return input;
  if (hash !== original) throw Error('Unrecognized OpenTV app.asar');
  const output = Buffer.from(input);
  const header = output.subarray(16, 16 + output.readUInt32LE(12));
  const entries = JSON.parse(header.toString()).files.dist.files;
  function replace(file, from, to) {
    const entry = entries[file];
    const start = 8 + output.readUInt32LE(4) + Number(entry.offset);
    const body = output.subarray(start, start + entry.size);
    const index = body.indexOf(from);
    if (index < 0 || to.length > from.length || body.lastIndexOf(from) !== index) throw Error(file);
    body.write(to.padEnd(from.length), index);
    const previous = entry.integrity.hash;
    const next = digest(body);
    for (const pos of [header.indexOf(previous), header.lastIndexOf(previous)]) header.write(next, pos);
  }
  replace('main-PSU7OU5Q.mjs', 'Ke.OPENTV_PROJECTS_DIR?.trim()||Y.join(We.homedir(),"OpenTVProjects")',
    '(Ke.OPENTV_PROJECTS_DIR="E:/OpenTV-Projects")');
  replace('saveMedia-6QZJ36AH.mjs', 'b.getPath("downloads")', '"E:/OpenTV-Exports"');
  if (digest(output) !== patched) throw Error('Archive mismatch ' + digest(output));
  return output;
}
