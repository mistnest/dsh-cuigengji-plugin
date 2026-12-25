import {createServer} from 'node:http';
import {join, resolve} from 'node:path';
import {LibraryService} from '../../src/composition/library-runtime.ts';
import {createExternalAccess} from '../../src/composition/external-reader.ts';
import {UsageService} from '../../src/modules/usage/reports/service.ts';
import {createHumanDispatcher} from '../../src/modules/access/rpc/human-actions.ts';

export async function startWorkbench(root, bundle) {
  const dataDirectory = join(root, 'library');
  const libraries = new LibraryService(dataDirectory, {persist: async () => {}});
  const {store, maintenance, workData, transfer} = libraries.current;
  await maintenance.ensureReady();
  const sessionId = 'production-preview';
  const seed = (action, args) => store.dispatch(action, args, {kind:'human', sessionId, workbench:true});
  const {id: novelId} = await seed('novel.create', {title:'催更姬 · 试用作品'});
  await seed('chapter.create', {novelId, title:'第一章 雨夜来信', content:'　　雨停以后，街道重新安静下来。窗边的灯仍亮着，故事还在继续。'});
  await seed('binding.set', {novelId});
  const external = createExternalAccess(libraries, {
    root: join(root, 'external'),
    connectorPath: resolve(import.meta.dirname, '../../src/modules/access/mcp/external-server.ts'),
  });
  const updates = [];
  const dispatch = createHumanDispatcher({}, {
    dataRoot: dataDirectory, libraries, maintenance, workData, transfer, external,
    usage: new UsageService(join(root, 'usage')),
    updates: {async dispatch(action) {
      updates.push(action);
      return {currentVersion:'0.8.0', channel:'local-or-unmanaged', status:'latest', attempts:[], job:null};
    }},
    dispatch: store.dispatch.bind(store), workbenchView: store.workbenchView.bind(store),
  });
  // Seed and inspect data through the store, including actions unavailable over human RPC.
  async function call(action, args = {}) {
    if (!/^(usage|external|transfer|workspace|updates)\./.test(action)) return seed(action, args);
    return request({action, args, sessionId});
  }
  async function request(payload) {
    const result = await dispatch(payload, new AbortController().signal);
    if (!result.ok) throw Error(result.error.message);
    return result.value;
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/bundle.js') {
      res.setHeader('Content-Type','text/javascript; charset=utf-8');
      return res.end(bundle);
    }
    if (req.url === '/') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    }
    if (req.url !== '/dispatch' || req.method !== 'POST' || req.headers.origin !== url.slice(0,-1) ||
        !req.headers['content-type']?.startsWith('application/json')) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Content-Type','application/json');
    try {
      const parts = [];
      for await (const part of req) parts.push(part);
      res.end(JSON.stringify(await request(JSON.parse(Buffer.concat(parts).toString()))));
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({error:error.message}));
    }
  });
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  async function close() {
    await new Promise(done => server.close(done));
    await external.close();
  }
  return {url, dataDirectory, call, updates, close};
}
