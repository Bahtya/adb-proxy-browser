// Run: npm test. The app's MCP server (JSON-RPC over Streamable HTTP), the tool
// unfold, and the CDP snapshot layer against a fake webContents.debugger.
const assert = require('assert');
const http = require('http');
const { createMcpServer, unfold } = require('../src/main/mcp/server');
const browserTools = require('../src/main/mcp/tools');
const appTools = require('../src/main/mcp/app');
const cdp = require('../src/main/mcp/cdp');
const snapshot = require('../src/main/mcp/snapshot');
const keys = require('../src/main/mcp/keys');

// ---- helpers ---------------------------------------------------------------

async function post(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out ? JSON.parse(out) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: out ? JSON.parse(out) : null }));
    }).on('error', reject);
  });
}

// What a page's accessibility tree looks like to the DevTools protocol
const AX_TREE = [
  { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Example' }, childIds: ['2', '3', '5'] },
  { nodeId: '2', parentId: '1', ignored: true, role: { value: 'generic' }, childIds: ['4'] },
  { nodeId: '4', parentId: '2', role: { value: 'StaticText' }, name: { value: 'Welcome' } },
  { nodeId: '3', parentId: '1', role: { value: 'textbox' }, name: { value: 'Email' }, backendDOMNodeId: 101, properties: [{ name: 'focused', value: { value: true } }] },
  { nodeId: '5', parentId: '1', role: { value: 'button' }, name: { value: 'Sign in' }, backendDOMNodeId: 102 },
];

// A webContents with a fake debugger that answers the commands the snapshot needs
function fakeTab(id = 7) {
  const commands = [];
  const debuggerFake = {
    on() {},
    attach() {},
    detach() {},
    sendCommand(method, params = {}, sid) {
      commands.push({ method, params, sid });
      const expression = params.expression || '';
      if (method === 'Accessibility.getFullAXTree') return Promise.resolve({ nodes: AX_TREE });
      if (method === 'Page.getFrameTree') return Promise.resolve({ frameTree: { frame: { id: 'f1' }, childFrames: [] } });
      if (method === 'Page.createIsolatedWorld') return Promise.resolve({ executionContextId: 77 });
      if (method === 'Runtime.evaluate') {
        if (expression.includes('__apbWatch')) return Promise.resolve({ result: { value: [3, 5000] } });
        if (expression.includes('location.href')) return Promise.resolve({ result: { value: ['https://example.com/', 'Example'] } });
        return Promise.resolve({ result: { type: 'object', objectId: 'scan' } });
      }
      if (method === 'Runtime.getProperties') return Promise.resolve({ result: [] });
      if (method === 'Runtime.releaseObjectGroup') return Promise.resolve({});
      if (method === 'DOM.resolveNode') return Promise.resolve({ object: { objectId: 'obj-' + params.backendNodeId } });
      if (method === 'Runtime.callFunctionOn') return Promise.resolve({ result: { value: true } });
      return Promise.resolve({});
    },
  };
  const wc = { id, isDestroyed: () => false, getURL: () => 'https://example.com/', getTitle: () => 'Example', once() {}, debugger: debuggerFake };
  return { wc, commands };
}

// ---- tests -------------------------------------------------------------------

async function serverSpeaksMcp() {
  const tabs = { listed: [{ id: 7, url: 'https://example.com/', title: 'Example', active: true }] };
  browserTools.setTabs({
    list: async () => tabs.listed,
    create: async (url) => ({ id: 8, url, title: '' }),
    select: async () => true,
    close: async () => true
  });
  let status = null;
  appTools.setContext({
    app: { getVersion: () => '0.0.0-test' },
    connectionManager: () => ({ getStatus: () => ({ connected: false, localPort: 7890, remotePort: 7890, proxyType: 'http', deviceId: '', sshPort: 8022, sshRemotePort: 8022, wireDropPort: 7895, language: 'zh' }), adbManager: { getDevices: () => [], getServerError: () => null }, setConfig: (c) => { status = c; }, getConfig: () => ({ mcpEnabled: true, ...status }) }),
    terminalManager: () => ({ list: () => [] }),
    downloadManager: () => ({ list: () => [] }),
    probeTunnel: async () => ({ tunnelAlive: true, proxyAlive: true, proxyReason: null })
  });

  const server = createMcpServer({ version: '0.0.0-test' });
  const origin = await server.start(0);
  const port = Number(origin.split(':')[2]);

  const init = await post(port, '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  assert.strictEqual(init.status, 200);
  assert.strictEqual(init.body.result.protocolVersion, '2025-06-18');
  assert.strictEqual(init.body.result.serverInfo.name, 'adb-proxy-browser');
  assert.ok(init.body.result.instructions.includes('browser'));
  assert.ok(init.headers['mcp-session-id'], 'a session id is offered');

  const list = await post(port, '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepStrictEqual(list.body.result.tools.map((t) => t.name), ['browser', 'app']);
  assert.ok(list.body.result.tools[0].inputSchema.properties.action.enum.includes('snapshot'));

  const quiet = await post(port, '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.strictEqual(quiet.status, 202, 'notifications are not answered');

  const tabsCall = await post(port, '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser', arguments: { action: 'tabs' } } });
  assert.strictEqual(tabsCall.body.result.isError, undefined);
  assert.ok(tabsCall.body.result.content[0].text.includes('+ t7 "Example" https://example.com/'), tabsCall.body.result.content[0].text);

  const statusCall = await post(port, '/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app', arguments: { action: 'status' } } });
  assert.strictEqual(JSON.parse(statusCall.body.result.content[0].text).connected, false);

  const setCall = await post(port, '/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'app', arguments: { action: 'config_set', localPort: 7891 } } });
  assert.strictEqual(status.localPort, 7891, 'config_set merges the settings');
  assert.strictEqual(JSON.parse(setCall.body.result.content[0].text).mcpEnabled, true);

  const bad = await post(port, '/mcp', { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'browser', arguments: { action: 'nope' } } });
  assert.strictEqual(bad.body.result.isError, true);
  assert.ok(bad.body.result.content[0].text.includes('no browser action nope'));

  const noAction = await post(port, '/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'browser', arguments: {} } });
  assert.ok(noAction.body.result.content[0].text.startsWith('BAD_ARGS: action is needed'));

  const unknownTool = await post(port, '/mcp', { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'x', arguments: {} } });
  assert.strictEqual(unknownTool.body.error.code, -32602);

  const unknownMethod = await post(port, '/mcp', { jsonrpc: '2.0', id: 9, method: 'resources/read' });
  assert.strictEqual(unknownMethod.body.error.code, -32601);

  const parseError = await post(port, '/mcp', '{not json');
  assert.strictEqual(parseError.status, 400);
  assert.strictEqual(parseError.body.error.code, -32700);

  const batch = await post(port, '/mcp', [{ jsonrpc: '2.0', id: 10, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }]);
  assert.strictEqual(batch.body.length, 1, 'a batch answers each request and no notification');

  const wrongPath = await post(port, '/other', {});
  assert.strictEqual(wrongPath.status, 404);
  const info = await get(port, '/');
  assert.strictEqual(info.body.mcp, '/mcp');

  await server.stop();
  const set2 = await get(port, '/').catch((e) => ({ status: 0 }));
  assert.strictEqual(set2.status, 0, 'stopped: nothing listens');
}

function unfoldSeparatesTheAction() {
  assert.deepStrictEqual(unfold('browser', { action: 'click', ref: 'e3' }), ['browser_click', { ref: 'e3' }]);
  assert.deepStrictEqual(unfold('app', { action: 'terminal_read', id: 't1', chars: 100 }), ['app_terminal_read', { id: 't1', chars: 100 }]);
  assert.throws(() => unfold('browser', { ref: 'e3' }), /action is needed/);
}

async function snapshotGivesStableRefs() {
  const { wc, commands } = fakeTab(7);
  const t = cdp.state(wc);
  t.attached = true;
  const first = await snapshot.take(t);
  assert.ok(first.text.includes('- textbox "Email" [focused] [ref=e1]'), first.text);
  assert.ok(first.text.includes('- button "Sign in" [ref=e2]'), first.text);
  assert.ok(first.text.includes('- text: Welcome'));
  assert.strictEqual(first.count, 2);
  assert.strictEqual(first.interactive, 2);
  assert.ok(commands.some((c) => c.method === 'Page.createIsolatedWorld'), 'read in an isolated world');
  assert.ok(commands.every((c) => c.method !== 'Accessibility.enable'), 'the accessibility domain is not kept on');

  // the same document keeps its refs; a scoped snapshot merges
  const again = await snapshot.take(t, { interactive: true });
  assert.ok(again.text.includes('[ref=e1]') && again.text.includes('[ref=e2]'));
  assert.ok(!again.text.includes('- text: Welcome'), 'interactive drops plain text');

  // find turns a ref into a live object
  const el = await snapshot.find(t, 'e2');
  assert.strictEqual(el.backend, 102);
  assert.strictEqual(el.objectId, 'obj-102');
  await assert.rejects(() => snapshot.find(t, 'zz'), (e) => e.code === 'BAD_ARGS');
  await assert.rejects(() => snapshot.find(t, 'e99'), (e) => e.code === 'STALE_REF');
}

async function keysDispatchAsCdpWants() {
  const { wc, commands } = fakeTab(9);
  const t = cdp.state(wc);
  await keys.press(t, 'Control+a');
  const events = commands.filter((c) => c.method === 'Input.dispatchKeyEvent').map((c) => c.params);
  assert.strictEqual(events.map((e) => e.type).join(','), 'rawKeyDown,rawKeyDown,keyUp,keyUp');
  assert.strictEqual(events[1].key, 'a');
  assert.strictEqual(events[1].code, 'KeyA');
  assert.strictEqual(events[1].modifiers, 2);
  assert.strictEqual(events[1].text, undefined, 'a chord types no text');
  await keys.press(t, 'Enter');
  const enter = commands.filter((c) => c.method === 'Input.dispatchKeyEvent').map((c) => c.params).at(-2);
  assert.strictEqual(enter.type, 'keyDown');
  assert.strictEqual(enter.text, '\r');
  await assert.rejects(() => keys.press(t, 'Control+notakey'), /isn't a key this knows/);
}

async function stopDropsIdleConnections() {
  // Electron 28 runs Node 18, whose server.close() waits for idle keep-alive connections
  const server = createMcpServer({ version: 't' });
  const port = Number((await server.start(0)).split(':')[2]);
  const agent = new http.Agent({ keepAlive: true });
  await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/status', agent }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.end();
  });
  const t0 = Date.now();
  await server.stop();
  agent.destroy();
  assert.ok(Date.now() - t0 < 1000, `stop() took ${Date.now() - t0}ms with an idle keep-alive connection`);
}

async function appScreenshotAndSync() {
  let synced = 0;
  appTools.setContext({
    connectionManager: () => ({ setConfig: () => {}, getConfig: () => ({ mcpEnabled: false }) }),
    syncMcp: () => { synced++; },
    hostScreenshot: async () => ({ isEmpty: () => true, toPNG: () => Buffer.from('') })
  });
  const empty = await appTools.run('app_screenshot', {});
  assert.strictEqual(empty.isError, true);
  assert.ok(empty.content[0].text.startsWith('SCREENSHOT_FAILED'));
  appTools.setContext({ hostScreenshot: async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('png') }) });
  const shot = await appTools.run('app_screenshot', {});
  assert.strictEqual(shot.content[0].type, 'image');
  assert.strictEqual(Buffer.from(shot.content[0].data, 'base64').toString(), 'png');
  // a setting changed through the tool reaches the server
  appTools.setContext({ connectionManager: () => ({ setConfig: () => {}, getConfig: () => ({}) }), syncMcp: () => { synced++; } });
  await appTools.run('app_config_set', { localPort: 7891 });
  assert.strictEqual(synced, 1, 'config_set syncs the MCP server');
}

const tests = {
  serverSpeaksMcp,
  stopDropsIdleConnections,
  appScreenshotAndSync,
  unfoldSeparatesTheAction,
  snapshotGivesStableRefs,
  keysDispatchAsCdpWants
};

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok -', name);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
