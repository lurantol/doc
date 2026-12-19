const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { chromium } = require('playwright');
const { startFixture } = require('./fixture');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function openPage(t, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(url);
  return page;
}

function waitText(page, selector, text) {
  return page.waitForFunction(([selector, text]) => document.querySelector(selector)?.textContent.includes(text), [selector, text]);
}

test('operator draft is local and both screens show the published state separately', async t => {
  const { url, get, post } = await startFixture(t);
  await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  const original = await get('overlay-state');
  const operator = await openPage(t, url + '/operator');
  await waitText(operator, '#op-current-title', 'Ada Test — Bea Test');
  await operator.selectOption('#op-division-select', 'open');
  await operator.click('[data-number="103"]');
  await waitText(operator, '#op-selected-pair', 'Open Finals: Cy Test');
  assert.deepEqual(await get('overlay-state'), original);
  await operator.click('#op-modal-cancel');
  await waitText(operator, '#op-command-status', 'Черновик сброшен');
  assert.equal(await operator.inputValue('#op-division-select'), '');
  assert.deepEqual(await get('overlay-state'), original);

  await operator.selectOption('#op-division-select', 'open');
  await operator.click('#op-apply-title');
  await waitText(operator, '#op-command-status', 'Current опубликован');
  assert.equal((await get('overlay-state')).leader, '');
  await operator.click('[data-number="103"]');
  await operator.click('#op-apply-leader');
  await waitText(operator, '#op-current-title', 'Open Finals · Cy Test');
  await operator.click('[data-number="104"]');
  await operator.click('#op-apply-follower');
  await waitText(operator, '#op-current-title', 'Cy Test — Dee Test');
  assert.equal((await get('overlay-state')).follower, 'Dee Test');

  const main = await openPage(t, url);
  await main.selectOption('#finals-contest-select', 'open');
  await waitText(main, '#finals-first', 'Cy Test');
  await main.selectOption('#finals-first', '103');
  await main.selectOption('#finals-second', '104');
  const refreshed = main.waitForResponse(r => r.url().endsWith('/api/participants?contestId=open'));
  await main.click('[data-tab="live"]');
  await refreshed;
  await waitText(main, '#finals-preview', 'Cy Test — Dee Test');
  assert.equal(await main.inputValue('#finals-first'), '103');
  const before = await get('overlay-state');
  await main.selectOption('#finals-contest-select', 'novice');
  await waitText(main, '#finals-second', 'Bea Test');
  await main.selectOption('#finals-second', '102');
  await waitText(main, '#finals-preview', 'Bea Test');
  await waitText(main, '#published-current', 'Open Finals');
  assert.deepEqual(await get('overlay-state'), before);
  await main.click('#finals-apply');
  await waitText(main, '#finals-status', 'Current опубликован');
  assert.equal((await get('overlay-state')).leader, '');
  assert.equal((await get('overlay-state')).follower, 'Bea Test');
});

test('Browser Sources handle independent NEXT, skipped undo revisions, visibility and solo follower', async t => {
  const { url, post } = await startFixture(t);
  await post('operator/set', { divisionId: 'novice', action: 'setTitle' });
  await post('operator/set', { divisionId: 'novice', leaderNumber: 101, followerNumber: 102 });
  const current = await openPage(t, url + '/overlay.html?mode=current&interval=100');
  const next = await openPage(t, url + '/overlay.html?mode=next&interval=100');
  await waitText(current, '#title', 'Novice Finals');
  await next.waitForFunction(() => document.querySelector('#title').classList.contains('hidden'));
  assert.equal(await next.textContent('#title'), '');
  await post('next', { contestId: 'rounds', heatLabel: 'Heat 2' });
  await waitText(next, '#title', 'NEXT: Prelims • Heat 2');
  assert.equal(await current.textContent('#title'), 'Novice Finals');
  assert.equal(await next.isVisible('#pair'), false);

  // Simulate a viewer missing the intermediate undo update.
  const dropPoll = route => route.abort();
  await current.route('**/api/overlay-state', dropPoll);
  await post('operator/undo');
  await post('operator/set', { divisionId: 'open', action: 'setFollower', followerNumber: 104, withoutPair: true });
  await current.unroute('**/api/overlay-state', dropPoll);
  await waitText(current, '#title', 'Open Finals');
  await waitText(current, '#pair-leader', 'Dee Test');
  assert.equal(await next.textContent('#title'), 'NEXT: Prelims • Heat 2');

  await post('operator/hide');
  await current.waitForFunction(() => document.querySelector('#title').classList.contains('hidden'));
  assert.equal(await next.textContent('#title'), 'NEXT: Prelims • Heat 2');
  await post('operator/show');
  await waitText(current, '#title', 'Open Finals');
  await post('reset/next');
  await next.waitForFunction(() => document.querySelector('#title').classList.contains('hidden'));
  assert.equal(await next.textContent('#title'), '');
  assert.equal(await current.textContent('#title'), 'Open Finals');
});

test('command failures preserve drafts, suppress duplicates and reconcile lost responses without retrying', async t => {
  const { url, get, post } = await startFixture(t);
  await post('operator/set', { divisionId: 'novice', leaderNumber: 101, followerNumber: 102 });
  const operator = await openPage(t, url + '/operator');
  await waitText(operator, '#op-current-title', 'Ada Test — Bea Test');
  await operator.click('[data-number="101"]');
  await operator.click('[data-number="102"]');
  const decline = route => route.fulfill({ status: 503, json: { error: 'Test failure' } });
  await operator.route('**/api/operator/clear', decline);
  await operator.click('#op-clear');
  await waitText(operator, '#op-command-status', 'Состояние перечитано');
  assert.match(await operator.textContent('#op-selected-pair'), /Ada Test — Bea Test/);
  assert.match(await operator.textContent('#op-current-title'), /Ada Test — Bea Test/);
  await operator.unroute('**/api/operator/clear', decline);

  const reject = route => route.fulfill({ status: 400, json: { error: 'Test rejection' } });
  await operator.route('**/api/operator/set', reject);
  await operator.click('#op-apply-both');
  await waitText(operator, '#op-command-status', 'Команда отклонена. Test rejection');
  assert.match(await operator.textContent('#op-selected-pair'), /Ada Test — Bea Test/);
  await operator.unroute('**/api/operator/set', reject);

  await operator.selectOption('#op-division-select', 'open');
  await operator.click('[data-number="103"]');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let sent = 0;
  const loseResponse = async route => {
    sent++;
    await gate;
    await route.fetch(); // The real server applied the command, but the client never gets the reply.
    await route.abort();
  };
  await operator.route('**/api/operator/set', loseResponse);
  try {
    await operator.click('#op-apply-leader');
    await waitText(operator, '#op-command-status', 'Выполняется');
    assert.equal(await operator.isDisabled('#op-apply-leader'), true);
    await operator.dispatchEvent('#op-apply-leader', 'click');
  } finally {
    release();
  }
  await waitText(operator, '#op-command-status', 'Состояние перечитано');
  assert.equal(sent, 1);
  assert.equal((await get('overlay-state')).leader, 'Cy Test');
  await waitText(operator, '#op-current-title', 'Open Finals · Cy Test');
  assert.match(await operator.textContent('#op-selected-pair'), /Cy Test/);
  assert.doesNotMatch(await operator.textContent('#op-command-status'), /Current опубликован/);
  await operator.unroute('**/api/operator/set', loseResponse);
  await operator.click('#op-clear');
  await waitText(operator, '#op-command-status', 'Пара очищена');
  assert.equal((await get('overlay-state')).leader, '');
  assert.equal(await operator.textContent('#op-selected-pair'), 'Open Finals: —');

  const main = await openPage(t, url);
  await main.click('.live-subtab-btn[data-subtab="next"]');
  await main.selectOption('#next-contest-select', 'rounds');
  await main.getByRole('button', { name: 'Heat 2', exact: true }).click();
  await main.route('**/api/next', reject);
  await main.click('#next-apply');
  await waitText(main, '#next-status', 'Команда отклонена');
  assert.match(await main.textContent('#next-preview'), /Heat 2/);
  assert.equal((await get('state')).nextTitle, '');
  await main.unroute('**/api/next', reject);
  const offline = route => route.abort();
  await main.route('**/api/next', offline);
  await main.route('**/api/state', offline);
  await main.click('#next-apply');
  await waitText(main, '#next-status', 'Восстановите связь');
  await waitText(main, '#published-next', 'Состояние недоступно');
  assert.match(await main.textContent('#next-preview'), /Heat 2/);
  await main.unroute('**/api/next', offline);
  await main.unroute('**/api/state', offline);
  await main.click('#next-apply');
  await waitText(main, '#next-status', 'NEXT опубликован');
  assert.equal((await get('state')).nextTitle, 'NEXT: Prelims • Heat 2');
});
