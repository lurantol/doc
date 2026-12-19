const assert = require('node:assert/strict');
const test = require('node:test');
const { startFixture } = require('./fixture');

test('both final endpoints validate membership and publish pairs, solo names and titles', async t => {
  const { get, post, text } = await startFixture(t);
  const state = () => get('overlay-state');
  assert.equal((await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 })).status, 200);
  const initial = await state();
  assert.equal(text('current_pair'), 'Ada Test — Bea Test');
  assert.equal((await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 104 })).status, 400);
  assert.equal((await post('operator/set', { divisionId: 'novice', leaderNumber: 101, followerNumber: 104 })).status, 400);
  assert.equal((await post('operator/set', { divisionId: 'rounds', action: 'setTitle' })).status, 400);
  assert.deepEqual(await state(), initial);

  assert.equal((await post('operator/set', { divisionId: 'open', action: 'setLeader', leaderNumber: 103 })).status, 200);
  assert.equal(text('current_title'), 'Open Finals');
  assert.equal(text('current_pair'), 'Cy Test');
  assert.equal((await post('operator/set', { divisionId: 'open', action: 'setFollower', followerNumber: 104 })).status, 200);
  assert.equal(text('current_pair'), 'Cy Test — Dee Test');
  assert.equal((await post('operator/set', { divisionId: 'open', action: 'setFollower', followerNumber: 104, withoutPair: true })).status, 200);
  assert.equal(text('current_pair'), 'Dee Test');
  assert.equal((await state()).leader, '');

  // Changing the active roster invalidates an old counterpart even in the same final.
  await post('contest-participants', { contestId: 'open', participantNumbers: [103] });
  await post('operator/set', { divisionId: 'open', action: 'setLeader', leaderNumber: 103 });
  assert.equal(text('current_pair'), 'Cy Test');
  await post('operator/clear');
  assert.equal(text('current_pair'), '');
  assert.equal(text('current_title'), 'Open Finals');
  await post('operator/set', { divisionId: 'novice', action: 'setTitle' });
  assert.equal(text('current_title'), 'Novice Finals');
  assert.equal(text('current_pair'), '');
  assert.equal((await post('onair/finals', { contestId: 'open', noPair: true })).status, 200);
  assert.equal(text('current_title'), 'Open Finals');
  assert.equal(text('current_pair'), '');
});

test('undo, redo and branching from legacy history allocate monotonic publication revisions', async t => {
  const novice = { applyId: 7, divisionId: 'novice', title: 'Novice Finals', leader: 'Ada Test', follower: 'Bea Test' };
  const open = { applyId: 8, divisionId: 'open', title: 'Open Finals', leader: 'Cy Test', follower: 'Dee Test' };
  const { get, post, text } = await startFixture(t, {
    'overlay-state': novice,
    'history': { items: [novice, open], index: 0 }
  });
  assert.equal((await get('overlay-state')).applyId, 8);
  const redo = await post('operator/redo');
  assert.equal(redo.state.applyId, 9);
  assert.equal(text('current_pair'), 'Cy Test — Dee Test');
  const newNovice = await post('operator/set', { divisionId: 'novice', action: 'setFollower', followerNumber: 102 });
  assert.equal(newNovice.state.applyId, 10);
  assert.equal(text('current_pair'), 'Bea Test');
  const undo = await post('operator/undo');
  assert.equal(undo.state.applyId, 11);
  assert.equal(text('current_pair'), 'Cy Test — Dee Test');
  const newBranch = await post('operator/set', { divisionId: 'novice', action: 'setLeader', leaderNumber: 101 });
  assert.equal(newBranch.state.applyId, 12);
  assert.equal(text('current_pair'), 'Ada Test');
  const exhaustedRedo = await post('operator/redo');
  assert.equal(exhaustedRedo.changed, false);
  assert.equal(exhaustedRedo.state.applyId, 12);
});

test('Heat, Special, visibility and NEXT keep the existing Text Source outputs independent', async t => {
  const { get, post, text } = await startFixture(t);
  assert.equal((await get('state')).nextTitle, '');
  await post('onair/rounds', { contestId: 'rounds', heatLabel: 'Heat 2' });
  const rounds = await get('overlay-state');
  assert.equal(text('current_title'), 'Prelims • Heat 2');
  assert.equal(text('current_pair'), '');
  await post('next', { contestId: 'open' });
  assert.equal(text('next_title'), 'NEXT: Open Finals');
  assert.deepEqual(await get('overlay-state'), rounds);
  await post('operator/hide');
  assert.equal(text('current_title'), '');
  await post('onair/special', { specialId: 'show', itemText: 'Demo Crew' });
  assert.equal((await get('overlay-state')).hidden, true);
  await post('operator/show');
  assert.equal(text('current_title'), 'Showcase');
  assert.equal(text('current_pair'), 'Demo Crew');
  assert.equal(text('next_title'), 'NEXT: Open Finals');
  await post('next', { contestId: 'rounds', heatLabel: 'Heat 3' });
  assert.equal(text('next_title'), 'NEXT: Prelims • Heat 3');
  assert.equal(text('current_pair'), 'Demo Crew');
  await post('reset/next');
  assert.equal(text('next_title'), '');
  assert.equal(text('current_title'), 'Showcase');
});

test('structured NEXT and queue order survive a restart and surface deleted references', async t => {
  const fixture = await startFixture(t, { 'round-buttons': ['Heat 4', 'Heat 1', 'Heat 9'] },
    { legacyNext: 'NEXT: Prelims • Heat 4' });
  const { get, post, text } = fixture;
  const legacy = await get('state');
  assert.equal(legacy.nextTitle, 'NEXT: Prelims • Heat 4');
  assert.equal(legacy.nextBlock, null);
  assert.deepEqual((await get('event-queue')).entries, []);

  const round = { type: 'rounds', id: 'rounds', heat: 'Heat 9' };
  const show = { type: 'special', id: 'show', item: 'Demo Crew' };
  const final = { type: 'finals', id: 'open' };
  const original = await get('overlay-state');
  assert.equal((await post('event-queue', { blocks: [final, round, show] })).status, 200);
  assert.equal((await post('event-queue', { blocks: [show, final, round] })).status, 200);
  assert.equal((await post('event-queue', { blocks: [{ ...round, heat: 'Heat 2' }] })).status, 400);
  await post('next', { contestId: 'rounds', heatLabel: 'Heat 4' });
  assert.deepEqual((await get('state')).nextBlock, { ...round, heat: 'Heat 4' });
  await post('next', { specialId: show.id, itemText: show.item });
  await fixture.restart();
  assert.equal(text('next_title'), 'NEXT: Showcase · Demo Crew');
  assert.deepEqual((await get('state')).nextBlock, show);
  assert.deepEqual((await get('event-queue')).entries.map(entry => entry.block), [show, final, round]);

  assert.ok((await fetch(fixture.url + '/api/specials/show', { method: 'DELETE' })).ok);
  const stale = (await get('event-queue')).entries[0];
  assert.match(stale.issue, /удалён/);
  assert.match((await get('state')).nextIssue, /удалён/);
  const report = (await get('event-readiness')).issues;
  assert.ok(report.some(check => check.level === 'warning' && /Очередь, блок 1/.test(check.message)));
  assert.equal((await post('event-queue', { blocks: [final, round] })).status, 200);
  assert.equal((await get('event-queue')).entries.length, 2);
  assert.equal(text('next_title'), 'NEXT: Showcase · Demo Crew');
  assert.deepEqual(await get('overlay-state'), original);
  await post('reset/next');
  await fixture.restart();
  assert.equal((await get('state')).nextBlock, null);
  assert.equal(text('next_title'), '');
});

test('readiness reports missing catalogs and incomplete event data without blocking publication', async t => {
  const empty = await startFixture(t, { contests: [], specials: [], participants: [] });
  assert.ok((await empty.get('event-readiness')).issues.some(check => check.level === 'critical' && /Нет номинаций/.test(check.message)));

  const { get, post } = await startFixture(t, {
    'contest-participants': { novice: [101] },
    'round-buttons': [],
    specials: [{ id: 'show', name: 'Showcase', items: [] }]
  });
  const { issues } = await get('event-readiness');
  const warnings = issues.filter(issue => issue.level === 'warning').map(issue => issue.message).join(' ');
  for (const message of [/Novice Finals.*фолловеры/, /Open Finals.*состав пуст/, /не настроены Heat/, /Showcase.*пуст/]) {
    assert.match(warnings, message);
  }
  assert.ok(issues.some(issue => issue.level === 'info' && /Browser Source/.test(issue.message)));
  assert.equal((await post('onair/rounds', { contestId: 'rounds' })).status, 200);
});
