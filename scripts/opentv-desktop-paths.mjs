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

export function configureDesktopPaths(env, exists) {
  if (env.OPENTV_DESKTOP_APP !== '1' || env.OPENTV_DESKTOP_PACKAGED !== '1') return;
  if (!exists(projects) || !exists(exportsDir)) throw Error('OpenTV E drive folders unavailable');
  env.OPENTV_PROJECTS_DIR = projects;
  env.OPENTV_EXPORTS_DIR = exportsDir;
  const workflow = projects + '/.workflows/runpod-h3-t2v.json';
  if (!env.OPENTV_LOCAL_H3_WORKFLOW?.trim() && exists(workflow)) env.OPENTV_LOCAL_H3_WORKFLOW = workflow;
}

export const startupAnchor = 'function prepareDesktopEnvironment(env){';
export const startupPatch = startupAnchor + '(() => {const projects=' + JSON.stringify(projects) +
  ',exportsDir=' + JSON.stringify(exportsDir) + ';(' + configureDesktopPaths.toString().replaceAll('\\r\\n', '\\n') +
  ')(env,existsSync)})();';
