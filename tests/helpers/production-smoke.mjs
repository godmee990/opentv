import { Socket } from 'node:net';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { hashFile, productionServer } from '../../scripts/production-bundles.mjs';

const root = new URL(import.meta.url).searchParams.get('root');
const entry = join(root, 'server/index.mjs');
if (!process.argv[1]?.endsWith('.test.ts') ||
    hashFile(readFileSync(entry)) !== productionServer) throw Error('Run the isolated production smoke test');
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
