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
