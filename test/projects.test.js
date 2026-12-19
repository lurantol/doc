const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { startFixture } = require('./fixture');

const legacyId = 'legacy-event';
const logo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9l5xkAAAAASUVORK5CYII=';
function client(fixture, id, revision) {
  return async (route, method = 'GET', body) => {
    const headers = {};
    if (id) headers['X-Event-Project'] = id;
    if (revision !== undefined) headers['X-Event-Air'] = String(revision);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(fixture.url + '/api/' + route, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  };
}

test('migration copies only event data, backs it up and is idempotent on restart', async t => {
  const snapshot = { applyId: 7, divisionId: 'novice', title: 'Novice Finals', leader: 'Ada Test', follower: 'Bea Test' };
  const block = { type: 'rounds', id: 'rounds', heat: 'Heat 4' };
  const fixture = await startFixture(t, {
    'overlay-state': snapshot,
    'overlay-settings': { titleFontFamily: 'Arial', titleSizePx: 42, titleColor: '#aabbcc' },
    'history': { items: [{ applyId: 3, title: 'Earlier' }, snapshot], index: 1 },
    'next-block': { title: 'NEXT: Prelims • Heat 4', block },
    'event-queue': [block],
    'operator-settings': { obsHost: 'localhost', obsPassword: 'fixture-only-password', autoRefreshScreenshots: false }
  }, { legacyNext: 'NEXT: Prelims • Heat 4' });
  const dir = fixture.directory;
  const read = (...parts) => JSON.parse(fs.readFileSync(path.join(dir, ...parts), 'utf8'));
  assert.deepEqual(read('data', 'overlay-state.json'), snapshot);
  assert.deepEqual(read('data', 'legacy-backup-v1', 'overlay-state.json'), snapshot);
  assert.equal(fs.readFileSync(path.join(dir, 'data', 'legacy-backup-v1', 'out', 'next_title.txt'), 'utf8'), 'NEXT: Prelims • Heat 4');
  assert.equal(fs.existsSync(path.join(dir, 'data', 'projects', legacyId, 'operator-settings.json')), false);
  assert.equal(fixture.text('current_pair'), 'Ada Test — Bea Test');
  assert.deepEqual((await fixture.get('state')).nextBlock, block);
  assert.equal((await fixture.get('operator/history')).items.length, 2);
  assert.equal((await fixture.get('event-queue')).entries[0].block.heat, 'Heat 4');
  assert.equal((await fixture.get('overlay-settings')).titleSizePx, 42);
  await fixture.restart();
  assert.deepEqual((await fixture.get('projects')).projects.map(project => project.id), [legacyId]);
  assert.equal((await fixture.get('projects')).liveId, legacyId);
  assert.deepEqual(read('data', 'legacy-backup-v1', 'overlay-state.json'), snapshot);
  assert.equal((await fixture.get('operator/settings')).obsPassword, 'fixture-only-password');
});

test('scoped catalogs, queue, publications and history stay independent across activation and restart', async t => {
  const fixture = await startFixture(t);
  const api = client(fixture);
  await fixture.post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  await fixture.post('next', { contestId: 'open' });
  const originalHistory = await fixture.get('operator/history');
  const original = client(fixture, legacyId, 1);
  const created = await api('projects', 'POST', { name: 'Festival B', startDate: '2027-01-02', endDate: '2027-01-04' });
  assert.equal(created.status, 201);
  const { id } = created.data.project;
  assert.notEqual(id, legacyId);
  const prepared = client(fixture, id, 1);
  await api(`projects/${id}/open`, 'POST');
  assert.deepEqual((await api('projects/context?view=prepare')).data.project.id, id);
  assert.equal((await api('projects/context?view=operator')).data.project.id, legacyId);
  assert.equal((await api(`projects/${id}`, 'PATCH', { name: 'Festival B revised', status: 'prepared' })).status, 200);
  assert.equal((await api(`projects/${id}`)).data.project.name, 'Festival B revised');

  const empty = await prepared('participants');
  assert.deepEqual(empty.data, []);
  const form = new FormData();
  form.set('file', new Blob(['Bib,Name\n201,Festival B Lead\n202,Festival B Follow\n']), 'test.csv');
  const preview = await fetch(fixture.url + '/api/import/participants/preview', {
    method: 'POST', headers: { 'X-Event-Project': id }, body: form
  });
  assert.equal(preview.status, 200);
  const { token } = await preview.json();
  assert.equal((await original('import/participants/confirm', 'POST', { token, numberColumn: 'Bib', nameColumn: 'Name' })).status, 400);
  assert.equal((await prepared('import/participants/confirm', 'POST', { token, numberColumn: 'Bib', nameColumn: 'Name' })).status, 200);
  const contest = (await prepared('contests', 'POST', { name: 'B Finals', type: 'finals' })).data;
  await prepared('contest-participants', 'POST', { contestId: contest.id, participantNumbers: [201, 202] });
  await prepared('event-queue', 'POST', { blocks: [{ type: 'finals', id: contest.id }] });
  await prepared('overlay-settings', 'POST', { titleSizePx: 63 });
  assert.equal((await original('participants')).data.length, 4);
  assert.equal((await original('contests')).data.length, 3);
  assert.deepEqual((await original('event-queue')).data.entries, []);
  assert.notEqual((await api('overlay-settings')).data.titleSizePx, 63);
  assert.equal((await prepared('onair/finals', 'POST', { contestId: contest.id, firstNumber: 201, secondNumber: 202 })).status, 409);
  assert.equal((await api('operator/clear', 'POST')).status, 409);
  assert.equal(fixture.text('current_pair'), 'Ada Test — Bea Test');

  assert.equal((await api(`projects/${id}/activate`, 'POST', { airRevision: 1 })).status, 400);
  assert.equal((await api(`projects/${id}/activate`, 'POST', { confirm: true, airRevision: 1 })).status, 200);
  assert.equal(fixture.text('current_title'), '');
  assert.equal(fixture.text('next_title'), '');
  assert.equal((await original('operator/clear', 'POST')).status, 409);
  const bLive = client(fixture, id, 2);
  assert.equal((await bLive('onair/finals', 'POST', { contestId: contest.id, firstNumber: 201, secondNumber: 202 })).status, 200);
  await bLive('next', 'POST', { contestId: contest.id });
  assert.equal(fixture.text('current_title'), 'B Finals');
  assert.equal(fixture.text('next_title'), 'NEXT: B Finals');
  assert.equal((await api('overlay-settings')).data.titleSizePx, 63);
  assert.equal((await bLive('operator/history')).data.items.length, 2);
  assert.deepEqual((await original('operator/history')).data, originalHistory);
  assert.equal((await original('state')).data.nextTitle, 'NEXT: Open Finals');

  await api(`projects/${legacyId}/activate`, 'POST', { confirm: true, airRevision: 2 });
  assert.equal((await original('operator/clear', 'POST')).status, 409);
  await fixture.restart();
  assert.equal(fixture.text('current_pair'), 'Ada Test — Bea Test');
  assert.equal((await bLive('state')).data.currentTitle, 'B Finals');
  assert.equal((await bLive('event-queue')).data.entries[0].block.id, contest.id);
  assert.equal((await api('projects')).data.airRevision, 3);
});

test('duplicate, archive and portable projects keep equipment credentials out and reject unsafe imports', async t => {
  const fixture = await startFixture(t, { 'operator-settings': { obsPassword: 'fixture-only-secret' } });
  const api = client(fixture);
  await fixture.post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  await fixture.post('next', { contestId: 'open' });
  const marked = await api(`projects/${legacyId}`, 'PATCH', { name: 'Festival A', logo: { name: 'test.png', data: logo }, primaryColor: '#123456' });
  assert.equal(marked.status, 200);
  const copied = await api(`projects/${legacyId}/duplicate`, 'POST');
  assert.equal(copied.status, 201);
  const { id } = copied.data.project;
  const copy = client(fixture, id);
  assert.deepEqual((await copy('participants')).data, []);
  assert.equal((await copy('contests')).data.length, 3);
  assert.deepEqual((await copy('contest-participants?contestId=novice')).data.participantNumbers, []);
  assert.deepEqual((await copy('event-queue')).data.entries, []);
  assert.equal((await copy('operator/history')).data.items.length, 1);
  assert.equal((await copy('state')).data.currentTitle, '');
  assert.equal((await copy('state')).data.nextTitle, '');
  const logoResponse = await fetch(fixture.url + '/api/project-assets/' + id + '/' + copied.data.project.logo);
  assert.equal(Buffer.from(await logoResponse.arrayBuffer()).toString('base64'), logo);
  assert.equal((await api(`projects/${legacyId}`, 'PATCH', { status: 'archived' })).status, 409);
  assert.equal((await api(`projects/${id}`, 'PATCH', { status: 'archived' })).status, 200);
  assert.equal((await copy('contests', 'POST', { name: 'Blocked' })).status, 409);
  assert.equal((await api(`projects/${id}`, 'PATCH', { status: 'draft' })).status, 200);
  assert.equal((await copy('contests', 'POST', { name: 'Copy only' })).status, 200);
  assert.equal((await client(fixture, legacyId)('contests')).data.length, 3);

  const bundle = (await api(`projects/${legacyId}/export`)).data;
  assert.equal(bundle.version, 1);
  assert.doesNotMatch(JSON.stringify(bundle), /fixture-only-secret|obsPassword|operator-settings/);
  const imported = await api('projects/import', 'POST', bundle);
  assert.equal(imported.status, 201);
  assert.notEqual(imported.data.project.id, legacyId);
  const restored = client(fixture, imported.data.project.id);
  assert.equal((await restored('state')).data.currentPair, 'Ada Test — Bea Test');
  assert.equal((await restored('state')).data.nextBlock.id, 'open');
  assert.equal((await restored('participants')).data.length, 4);
  assert.equal((await api('projects')).data.liveId, legacyId);
  const count = (await api('projects')).data.projects.length;
  assert.equal((await api('projects/import', 'POST', { ...bundle, version: 999 })).status, 400);
  assert.equal((await api('projects/import', 'POST', { ...bundle, data: { ...bundle.data, participants: {} } })).status, 400);
  assert.equal((await api('projects/import', 'POST', { ...bundle, assets: [{ name: '../payload.js', data: logo }] })).status, 400);
  const broken = await fetch(fixture.url + '/api/projects/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken'
  });
  assert.equal(broken.status, 400);
  assert.equal((await api('projects')).data.projects.length, count);
});

test('corrupt project files are reported without overwriting them', async t => {
  const fixture = await startFixture(t);
  const api = client(fixture);
  const { project } = (await api('projects', 'POST', { name: 'Damaged fixture' })).data;
  const file = path.join(fixture.directory, 'data', 'projects', project.id, 'participants.json');
  fs.writeFileSync(file, '{broken');
  const response = await client(fixture, project.id)('participants');
  assert.equal(response.status, 422);
  assert.match(response.data.error, /participants.json/);
  assert.equal((await api(`projects/context?project=${project.id}`)).status, 422);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.equal((await api('participants')).data.length, 4);
});

test('fresh installations stay off-air until an explicit, confirmed activation', async t => {
  const fixture = await startFixture(t, {}, { empty: true });
  const api = client(fixture);
  assert.deepEqual((await api('projects')).data.projects, []);
  assert.equal((await api('projects/context?view=operator')).data.project, null);
  const { project } = (await api('projects', 'POST', { name: 'First festival' })).data;
  assert.equal((await api('projects')).data.liveId, null);
  assert.equal((await api('state')).data.nextTitle, '');
  assert.equal((await api('projects/context?project=..%2F..%2Fdata')).status, 400);
  assert.equal((await api(`projects/${project.id}/activate`, 'POST', { confirm: true, airRevision: 0 })).status, 200);
  assert.equal((await api('projects/context?view=operator')).data.project.id, project.id);
  assert.equal(fixture.text('current_title'), '');
  assert.equal(fixture.text('next_title'), '');
});
