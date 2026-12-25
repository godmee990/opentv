import { setEnvironmentData } from 'node:worker_threads';
import { configureDesktopPaths } from '../../scripts/opentv-desktop-paths.mjs';
import { existsSync } from 'node:fs';
import { Socket } from 'node:net';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { hashFile, productionServer } from '../../scripts/production-bundles.mjs';

const root = new URL(import.meta.url).searchParams.get('root');
setEnvironmentData('production-web', join(root, 'web/dist'));
const entry = join(root, 'server/index.mjs');
if (!process.argv[1]?.endsWith('.test.ts') ||
    hashFile(readFileSync(entry)) !== productionServer) throw Error('Run the isolated production smoke test');
if (process.argv[1].endsWith('h3-submit.test.ts')) {
  const env = { OPENTV_DESKTOP_APP: '1', OPENTV_DESKTOP_PACKAGED: '1' };
  configureDesktopPaths(env, existsSync);
  if (!env.OPENTV_LOCAL_H3_WORKFLOW) throw Error('Missing packaged H3 template');
  setEnvironmentData('test-h3-template', env.OPENTV_LOCAL_H3_WORKFLOW);
}
let used = false;
let external = 0;
let offlineReads = 0;
const transport = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  if (method === 'GET' && ['releases.open-design.ai', 'api.atlascloud.ai', 'api.github.com'].includes(url.hostname)) {
    offlineReads++;
    return Promise.resolve(new Response(null, { status: 503 }));
  }
  return transport(input, init);
};
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof target === 'object' ? target.host : args[1];
  if (typeof host === 'string' && !['localhost', '127.0.0.1', '::1'].includes(host)) {
    external++;
    throw Error('External connection blocked in desktop test');
  }
  return connect.apply(this, args);
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../server/agents/pi-tools.ts' && context.parentURL?.endsWith('/tests/h3-routing.test.ts')) {
      return { url: pathToFileURL(join(root, 'chunks/pi-tools-EFOYIU73.mjs')).href, shortCircuit: true };
    }
    if (specifier === '../../server/index.ts' && context.parentURL?.endsWith('/tests/fixtures/server.ts')) {
      used = true;
      return { url: pathToFileURL(entry).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
process.on('exit', () => {
  console.log('Mocked background reads', offlineReads, 'external sockets blocked', external);
  if (!used || external) process.exitCode = 1;
  else console.log('Loaded verified desktop server', entry);
});
