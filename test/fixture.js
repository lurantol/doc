const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function startFixture(t, snapshots = {}, { legacyNext, empty = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-test-'));
  let server;
  async function stop() {
    if (server?.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  }
  t.after(async () => {
    await stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const root = path.join(__dirname, '..');
  for (const name of ['server.js', 'project-files.js', 'project-store.js', 'event-project.js']) {
    fs.copyFileSync(path.join(root, name), path.join(directory, name));
  }
  fs.cpSync(path.join(root, 'public'), path.join(directory, 'public'), { recursive: true });
  const modules = path.dirname(path.dirname(require.resolve('express/package.json')));
  fs.symlinkSync(modules, path.join(directory, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(directory, 'data'));

  const data = {
    'contests': [
      { id: 'novice', name: 'Novice Finals', type: 'finals' },
      { id: 'open', name: 'Open Finals', type: 'finals' },
      { id: 'rounds', name: 'Prelims', type: 'rounds' }
    ],
    'participants': [
      { number: 101, fullName: 'Ada Test', role: 'lead' },
      { number: 102, fullName: 'Bea Test', role: 'follow' },
      { number: 103, fullName: 'Cy Test', role: 'lead' },
      { number: 104, fullName: 'Dee Test', role: 'follow' }
    ],
    'contest-participants': { novice: [101, 102], open: [103, 104] },
    'specials': [{ id: 'show', name: 'Showcase', items: ['Demo Crew'] }],
    'operator-settings': { obsHost: '127.0.0.1', obsPort: 1, autoRefreshScreenshots: false },
    ...snapshots
  };
  for (const [name, value] of Object.entries(data)) {
    if (empty && name !== 'operator-settings') continue;
    fs.writeFileSync(path.join(directory, 'data', name + '.json'), JSON.stringify(value));
  }

  if (legacyNext !== undefined) {
    fs.mkdirSync(path.join(directory, 'out'));
    fs.writeFileSync(path.join(directory, 'out', 'next_title.txt'), legacyNext);
  }
  let url;
  const serverPath = path.join(directory, 'server.js');
  async function start() {
    for (const name of ['server.js', 'project-store.js', 'event-project.js']) delete require.cache[path.join(directory, name)];
    server = require(serverPath).listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${server.address().port}`;
    // Point optional OBS calls back at the fixture's HTTP server.
    await fetch(url + '/api/operator/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data['operator-settings'], obsPort: server.address().port })
    });
  }
  await start();

  return {
    directory,
    get url() { return url; },
    restart: async () => { await stop(); await start(); },
    text: name => fs.readFileSync(path.join(directory, 'out', name + '.txt'), 'utf8'),
    get: async endpoint => (await fetch(url + '/api/' + endpoint)).json(),
    post: async (endpoint, payload = {}) => {
      const response = await fetch(url + '/api/' + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      return { status: response.status, ...(await response.json()) };
    }
  };
}

module.exports = { startFixture };
