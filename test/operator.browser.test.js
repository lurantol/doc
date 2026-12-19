const assert = require('node:assert/strict');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { chromium } = require('playwright');
const { startFixture } = require('./fixture');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function openPage(t, url, viewport = { width: 1440, height: 900 }, configure) {
  const page = await browser.newPage({ viewport, hasTouch: viewport.width <= 1024 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const endpoint = new URL(response.url()).pathname;
    const simulated = ['/api/operator/scenes', '/api/operator/clear', '/api/operator/set', '/api/next'];
    if (response.status() >= 400 && !simulated.includes(endpoint)) errors.push(`${response.status()} ${endpoint}`);
  });
  t.after(() => assert.deepEqual(errors, []));
  await configure?.(page);
  await page.goto(url);
  return page;
}

function waitText(page, selector, text) {
  return page.waitForFunction(([selector, text]) => document.querySelector(selector)?.textContent.includes(text), [selector, text]);
}

test('draft selections, search and explicit title, pair and partial publications', async t => {
  const { url, get, post } = await startFixture(t);
  await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  const original = await get('overlay-state');
  const operator = await openPage(t, url + '/operator');
  await waitText(operator, '#op-current-pair', 'Ada Test — Bea Test');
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
  await waitText(operator, '#op-current-pair', 'Cy Test');
  await operator.click('[data-number="104"]');
  await operator.click('#op-apply-follower');
  await waitText(operator, '#op-current-pair', 'Cy Test — Dee Test');
  assert.equal((await get('overlay-state')).follower, 'Dee Test');

  await operator.fill('#op-search', '103');
  assert.equal(await operator.locator('#op-leader-list button').count(), 1);
  assert.equal(await operator.locator('#op-follower-list button').count(), 0);
  await operator.fill('#op-search', 'dEe test');
  assert.equal(await operator.locator('#op-follower-list [data-number="104"]').getAttribute('aria-pressed'), 'true');
  await operator.fill('#op-search', 'Ada');
  await waitText(operator, '#op-leader-list', 'Совпадений нет');
  await operator.fill('#op-search', '');
  const before = await get('overlay-state');
  await operator.selectOption('#op-division-select', 'novice');
  await operator.click('[data-number="101"]');
  await operator.click('[data-number="102"]');
  assert.deepEqual(await get('overlay-state'), before);
  await operator.click('#op-apply-both');
  await waitText(operator, '#op-current-pair', 'Ada Test — Bea Test');
  await operator.click('#op-apply-title');
  await waitText(operator, '#op-command-status', 'Current опубликован');
  await operator.click('#op-apply-follower');
  await waitText(operator, '#op-current-pair', 'Bea Test');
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
  await waitText(operator, '#op-current-pair', 'Ada Test — Bea Test');
  await operator.click('[data-number="101"]');
  await operator.click('[data-number="102"]');
  const decline = route => route.fulfill({ status: 503, json: { error: 'Test failure' } });
  await operator.route('**/api/operator/clear', decline);
  await operator.click('#op-clear');
  await waitText(operator, '#op-command-status', 'Состояние перечитано');
  assert.match(await operator.textContent('#op-selected-pair'), /Ada Test — Bea Test/);
  assert.match(await operator.textContent('#op-current-pair'), /Ada Test — Bea Test/);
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
  await waitText(operator, '#op-current-pair', 'Cy Test');
  assert.match(await operator.textContent('#op-selected-pair'), /Cy Test/);
  assert.doesNotMatch(await operator.textContent('#op-command-status'), /Current опубликован/);
  await operator.unroute('**/api/operator/set', loseResponse);
  await operator.click('#op-clear');
  await waitText(operator, '#op-command-status', 'Пара очищена');
  assert.equal((await get('overlay-state')).leader, '');
  assert.equal(await operator.textContent('#op-selected-pair'), 'Open Finals');

  await operator.selectOption('#op-next-contest', 'rounds');
  await operator.click('#op-next-heats [data-heat="Heat 2"]');
  await operator.route('**/api/next', reject);
  await operator.click('#op-apply-next');
  await waitText(operator, '#op-command-status', 'Команда отклонена');
  assert.match(await operator.textContent('#op-next-draft'), /Heat 2/);
  assert.equal((await get('state')).nextTitle, '');
  await operator.unroute('**/api/next', reject);
  const offline = route => route.abort();
  await operator.route('**/api/next', offline);
  await operator.route('**/api/state', offline);
  await operator.click('#op-apply-next');
  await waitText(operator, '#op-command-status', 'Восстановите связь');
  await waitText(operator, '#op-next-title', 'Состояние недоступно');
  assert.match(await operator.textContent('#op-next-draft'), /Heat 2/);
  await operator.unroute('**/api/next', offline);
  await operator.unroute('**/api/state', offline);
  await operator.click('#op-apply-next');
  await waitText(operator, '#op-command-status', 'NEXT опубликован');
  assert.equal((await get('state')).nextTitle, 'NEXT: Prelims • Heat 2');
});

test('one workspace covers Heat, Special, NEXT, visibility, history and event preparation', async t => {
  const { url, get, post } = await startFixture(t);
  await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  const original = await get('overlay-state');
  const page = await openPage(t, url + '/operator');
  await waitText(page, '#op-obs-state', 'не подключён');
  await page.click('[data-mode="round"]');
  await page.selectOption('#op-round-contest', 'rounds');
  await page.click('#op-round-heats [data-heat="Heat 2"]');
  await waitText(page, '#op-selected-pair', 'Prelims • Heat 2');
  assert.equal(await page.isVisible('#draft-final'), false);
  assert.deepEqual(await get('overlay-state'), original);

  await page.click('[data-mode="special"]');
  await page.selectOption('#op-special-item', 'Demo Crew');
  await waitText(page, '#op-selected-pair', 'Showcase · Demo Crew');
  assert.deepEqual(await get('overlay-state'), original);
  await page.click('#op-apply-special');
  await waitText(page, '#op-current-pair', 'Demo Crew');
  await page.click('[data-mode="round"]');
  assert.equal(await page.getAttribute('#op-round-heats [data-heat="Heat 2"]', 'aria-pressed'), 'true');
  await page.click('#op-apply-round');
  await waitText(page, '#op-current-title', 'Heat 2');
  assert.equal((await get('overlay-state')).follower, '');

  await page.selectOption('#op-next-contest', 'rounds');
  await page.click('#op-next-heats [data-heat="Heat 3"]');
  await waitText(page, '#op-next-draft', 'Heat 3');
  assert.equal((await get('state')).nextTitle, '');
  await page.click('#op-apply-next');
  await waitText(page, '#op-next-title', 'Heat 3');
  await page.click('#op-hide');
  await waitText(page, '#op-current-visibility', 'Скрыт');
  assert.equal((await get('state')).currentTitle, '');
  await page.click('#op-hide');
  await waitText(page, '#op-command-status', 'Титр показан');
  await page.click('#op-next');
  await waitText(page, '#op-command-status', 'Нет изменений');
  await page.click('#op-prev');
  await waitText(page, '#op-current-visibility', 'Скрыт');
  await page.click('#op-next');
  await waitText(page, '#op-current-visibility', 'Опубликован');
  assert.equal((await get('state')).nextTitle, 'NEXT: Prelims • Heat 3');

  await page.click('#op-history-panel summary');
  await waitText(page, '#op-history', 'Showcase');
  await page.click('#op-clean-pair');
  await page.locator('#op-reset-dialog [value=cancel]').click();
  assert.equal((await get('state')).currentTitle, 'Prelims • Heat 2');
  await page.click('#op-clean-pair');
  await page.locator('#op-reset-dialog [value=reset]').click();
  await waitText(page, '#op-current-title', 'Титр отсутствует');
  assert.equal((await get('state')).nextTitle, 'NEXT: Prelims • Heat 3');
  await page.click('#op-clear-next');
  await waitText(page, '#op-next-title', 'Анонс отсутствует');

  await page.getByRole('link', { name: /^Подготовка/ }).click();
  await waitText(page, '#setup-leads', 'Ada Test');
  assert.equal(await page.locator('#service-next-url').inputValue(), url + '/overlay.html?mode=next');
  await page.click('[data-tab="admin"]');
  await page.click('.admin-subtab-btn[data-subtab="import"]');
  assert.equal(await page.isVisible('#import-file'), true);
  await page.click('[data-tab="overlay"]');
  assert.equal(await page.isVisible('#overlay-preview'), true);
  await page.click('[data-tab="obs"]');
  await page.waitForFunction(() => document.getElementById('op-host').value === '127.0.0.1');
  await page.fill('#op-interval', '2');
  await page.click('#op-save-screens');
  await waitText(page, '#op-screens-hint', 'Настройки сохранены');
  assert.equal((await get('operator/settings')).screenshotIntervalSec, 2);
  await page.getByRole('link', { name: /Открыть эфирный пульт/ }).click();
  assert.equal(new URL(page.url()).pathname, '/operator');
});

test('published state and first pair actions fit all four target viewports', async t => {
  const roster = [
    [101, 'Антон Ветров'], [102, 'Алина Чехова'], [103, 'Борис Ланской'],
    [104, 'Дарья Мирная'], [105, 'Виктор Горин'], [106, 'Елена Сова'],
    [107, 'Глеб Озеров'], [108, 'Ирина Белова'], [109, 'Денис Полин'], [110, 'Лидия Зорина']
  ];
  const { url, post } = await startFixture(t, {
    contests: [{ id: 'novice', type: 'finals', name: 'Jack & Jill Novice · Финал' },
      { id: 'open', type: 'finals', name: 'Jack & Jill Open · Финал' }, { id: 'rounds', type: 'rounds', name: 'Jack & Jill Intermediate · Отбор' }],
    participants: roster.map(([number, fullName]) => ({ number, fullName, role: number % 2 ? 'lead' : 'follow' })),
    'contest-participants': { novice: roster.map(([number]) => number), open: [103, 104, 105, 106] }
  });
  await post('next', { contestId: 'rounds', heatLabel: 'Heat 2' });
  for (const [width, height] of [[1920, 1080], [1440, 900], [1024, 768], [768, 1024]]) {
    await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
    const page = await openPage(t, url + '/operator', { width, height });
    await waitText(page, '#op-current-pair', 'Алина Чехова');
    await waitText(page, '#op-obs-state', 'не подключён');
    const before = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      bottom: document.querySelector('#op-apply-both').getBoundingClientRect().bottom
    }));
    assert.ok(before.width <= width, `horizontal overflow at ${width}×${height}`);
    assert.ok(before.bottom <= height, `Publish is below the fold at ${width}×${height}: ${before.bottom}`);
    const tap = async selector => width <= 1024 ? page.tap(selector) : page.click(selector);
    await tap('[data-number="103"]');
    await tap('[data-number="104"]');
    assert.equal(await page.evaluate(() => scrollY), 0);
    if (process.env.OPERATOR_SCREENSHOTS && width !== 1920) {
      await page.screenshot({ path: path.join(process.env.OPERATOR_SCREENSHOTS, `operator-${width}x${height}.png`), fullPage: true });
    }
    await tap('#op-apply-both');
    await waitText(page, '#op-current-pair', 'Борис Ланской — Дарья Мирная');
    assert.equal(await page.evaluate(() => scrollY), 0);
  }
});

test('OBS controls show studio scenes and frames using fixture HTTP responses', async t => {
  const { url } = await startFixture(t);
  const sceneCommands = [];
  const page = await openPage(t, url + '/operator', undefined, async page => {
    await page.route('**/api/operator/obs-status', route => route.fulfill({ json: {
      connected: true, obsAvailable: true, stale: false, studioModeEnabled: true
    } }));
    await page.route('**/api/operator/scenes', route => route.fulfill({ json: {
      ok: true, studioModeEnabled: true, currentProgramSceneName: 'Камера 1',
      currentPreviewSceneName: 'Камера 2', scenes: [{ sceneName: 'Камера 1' }, { sceneName: 'Камера 2' }]
    } }));
    await page.route('**/api/operator/settings', route => route.fulfill({ json: {
      screenshotIntervalSec: 1, autoRefreshScreenshots: true
    } }));
    await page.route(/\/api\/operator\/(program|preview)\.jpg$/, route => {
      const scene = route.request().url().endsWith('program.jpg') ? 'Камера 1' : 'Камера 2';
      return route.fulfill({
        contentType: 'image/gif',
        headers: { 'x-obs-scene': encodeURIComponent(scene) },
        body: Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64')
      });
    });
    await page.route('**/api/operator/switch-scene', route => {
      sceneCommands.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/operator/transition', route => route.fulfill({ json: { ok: true } }));
  });
  await waitText(page, '#op-studio', 'вкл.');
  await waitText(page, '#op-program-scene', 'Камера 1');
  await waitText(page, '#op-preview-scene', 'Камера 2');
  assert.match(await page.textContent('#op-program-updated'), /\d/);
  const switched = page.waitForResponse(response => response.url().endsWith('/switch-scene'));
  await page.getByRole('button', { name: /2 · Камера 2/ }).click();
  await switched;
  assert.deepEqual(sceneCommands, [{ sceneName: 'Камера 2', target: 'preview' }]);
  const transition = page.waitForResponse(response => response.url().endsWith('/transition'));
  await page.click('#op-transition');
  assert.equal((await transition).status(), 200);
});

test('ordered Heat navigation and shortcuts change only the draft; NEXT loads structured data', async t => {
  const { url, get, post } = await startFixture(t, { 'round-buttons': ['Heat 4', 'Heat 1', 'Heat 9'] },
    { legacyNext: 'NEXT: Prelims • Heat 9' });
  await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  const original = await get('overlay-state');
  const page = await openPage(t, url + '/operator', { width: 1024, height: 768 });
  await waitText(page, '#op-next-title', 'Heat 9');
  assert.equal(await page.isVisible('#op-load-published-next'), false);
  assert.equal(await page.isVisible('#op-event-queue'), false);
  await page.click('[data-mode="round"]');
  assert.equal(await page.isDisabled('#op-heat-prev'), true);
  await page.click('#op-heat-next');
  await waitText(page, '#op-heat-position', 'Heat 4 · 1 из 3');
  assert.equal(await page.isDisabled('#op-heat-prev'), true);
  await page.click('#op-heat-next');
  await waitText(page, '#op-heat-position', 'Heat 1 · 2 из 3');
  await page.click('#op-round-heats [data-heat="Heat 9"]');
  assert.equal(await page.isDisabled('#op-heat-next'), true);
  await page.click('#op-heat-prev');
  await waitText(page, '#op-heat-position', 'Heat 1 · 2 из 3');
  await page.focus('#op-round-contest');
  await page.keyboard.press('Alt+Shift+ArrowUp');
  assert.match(await page.textContent('#op-heat-position'), /Heat 1/);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Alt+Shift+ArrowUp');
  await waitText(page, '#op-heat-position', 'Heat 4 · 1 из 3');
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'ArrowDown', altKey: true, shiftKey: true, repeat: true, bubbles: true
  })));
  assert.match(await page.textContent('#op-heat-position'), /Heat 4/);
  assert.deepEqual(await get('overlay-state'), original);

  await page.selectOption('#op-next-contest', 'rounds');
  await page.click('#op-next-heats [data-heat="Heat 9"]');
  await page.click('#op-apply-next');
  await waitText(page, '#op-command-status', 'NEXT опубликован');
  await page.click('[data-mode="final"]');
  await page.fill('#op-search', 'Ada');
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await page.click('#op-load-published-next');
  assert.equal(await page.inputValue('#op-round-contest'), 'rounds');
  await waitText(page, '#op-heat-position', 'Heat 9 · 3 из 3');
  assert.deepEqual(await get('overlay-state'), original);
  assert.equal((await get('state')).nextTitle, 'NEXT: Prelims • Heat 9');
  await page.click('#op-heat-prev');
  await page.click('#op-apply-round');
  await waitText(page, '#op-current-title', 'Heat 1');
  assert.equal((await get('state')).nextTitle, 'NEXT: Prelims • Heat 9');
});

test('preparation edits the optional queue; using it on the portrait pult does not publish', async t => {
  const fixture = await startFixture(t, { 'round-buttons': ['Heat 4', 'Heat 1', 'Heat 9'] });
  const { url, get } = fixture;
  const prep = await openPage(t, url + '/prepare#event');
  await prep.selectOption('#event-block', 'finals:novice');
  await prep.getByRole('button', { name: 'Добавить в очередь' }).click();
  await prep.selectOption('#event-block', 'rounds:rounds');
  await prep.selectOption('#event-detail', 'Heat 4');
  await prep.getByRole('button', { name: 'Добавить в очередь' }).click();
  await prep.selectOption('#event-block', 'special:show');
  await prep.selectOption('#event-detail', 'Demo Crew');
  await prep.getByRole('button', { name: 'Добавить в очередь' }).click();
  await prep.getByRole('button', { name: 'Выше: Prelims • Heat 4' }).click();
  await prep.click('#event-save-queue');
  await waitText(prep, '#event-queue-status', 'Очередь сохранена');
  await waitText(prep, '#event-readiness-results', 'OBS WebSocket не подключён');
  assert.deepEqual((await get('event-queue')).entries.map(entry => entry.block.type), ['rounds', 'finals', 'special']);

  const page = await openPage(t, url + '/operator', { width: 768, height: 1024 });
  const original = await get('overlay-state');
  await page.tap('#op-event-queue summary');
  await waitText(page, '#op-queue-selected', 'Prelims • Heat 4');
  await waitText(page, '#op-queue-next-block', 'Novice Finals');
  assert.equal(await page.isDisabled('#op-queue-prev'), true);
  await page.tap('#op-queue-next');
  await waitText(page, '#op-queue-selected', 'Novice Finals');
  await page.tap('#op-queue-prev');
  await page.tap('#op-queue-current');
  await waitText(page, '#op-selected-pair', 'Prelims • Heat 4');
  await page.tap('#op-queue-next');
  await page.tap('#op-queue-next');
  assert.equal(await page.isDisabled('#op-queue-next'), true);
  await page.tap('#op-queue-announcement');
  await waitText(page, '#op-next-draft', 'Showcase · Demo Crew');
  assert.deepEqual(await get('overlay-state'), original);
  assert.equal((await get('state')).nextTitle, '');

  await page.tap('#op-apply-next');
  await waitText(page, '#op-next-title', 'Demo Crew');
  await page.tap('#op-load-published-next');
  await waitText(page, '#op-selected-pair', 'Showcase · Demo Crew');
  assert.equal(await page.inputValue('#op-special-item'), 'Demo Crew');
  assert.deepEqual(await get('overlay-state'), original);
  assert.equal((await get('state')).nextTitle, 'NEXT: Showcase · Demo Crew');

  assert.ok((await fetch(url + '/api/specials/show', { method: 'DELETE' })).ok);
  await prep.click('[data-tab="event"]');
  await waitText(prep, '#event-queue-list', 'Тип Special удалён');
  await waitText(prep, '#event-readiness-results', 'Очередь, блок 3');
  await prep.getByRole('button', { name: 'Удалить: show · Demo Crew' }).click();
  await prep.click('#event-save-queue');
  await waitText(prep, '#event-queue-status', 'Очередь сохранена');
  assert.equal((await get('event-queue')).entries.length, 2);
  assert.equal((await get('state')).nextTitle, 'NEXT: Showcase · Demo Crew');
});

test('project manager separates preparation, active sources and stale operator tabs', async t => {
  const { url, post } = await startFixture(t);
  await post('onair/finals', { contestId: 'novice', firstNumber: 101, secondNumber: 102 });
  await post('next', { contestId: 'open' });
  const old = await openPage(t, url + '/operator', { width: 1024, height: 768 });
  await waitText(old, '#op-current-pair', 'Ada Test — Bea Test');
  const currentSource = await openPage(t, url + '/overlay.html?mode=current&interval=100');
  const nextSource = await openPage(t, url + '/overlay.html?mode=next&interval=100');
  await waitText(currentSource, '#title', 'Novice Finals');
  await waitText(nextSource, '#title', 'NEXT: Open Finals');
  const manager = await openPage(t, url, { width: 1440, height: 900 });
  await waitText(manager, '#projects-live', 'Исходное мероприятие');
  await manager.click('#project-new');
  await manager.locator('[name=name]').fill('Festival B Browser');
  await manager.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await manager.waitForURL(/\/prepare\?project=/);
  const preparationUrl = manager.url();
  const prep = await openPage(t, preparationUrl, { width: 768, height: 1024 });
  await waitText(prep, '#project-name', 'Festival B Browser');
  await prep.click('[data-tab="admin"]');
  await prep.locator('#new-contest-name').fill('Browser B Finals');
  await prep.locator('#new-contest-type').selectOption('finals');
  await prep.click('#add-contest-btn');
  await waitText(prep, '#contest-list', 'Browser B Finals');
  assert.equal(await currentSource.textContent('#title'), 'Novice Finals');
  assert.equal(await nextSource.textContent('#title'), 'NEXT: Open Finals');
  assert.match(await old.textContent('#op-current-title'), /Novice Finals/);
  assert.equal(await prep.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await manager.getByRole('link', { name: 'Проекты', exact: true }).click();
  const row = manager.locator('.project-card').filter({ hasText: 'Festival B Browser' });
  manager.once('dialog', dialog => dialog.dismiss());
  await row.getByRole('button', { name: 'Назначить эфирным' }).click();
  assert.match(await manager.textContent('#projects-live'), /Исходное мероприятие/);
  manager.once('dialog', dialog => dialog.accept());
  await row.getByRole('button', { name: 'Назначить эфирным' }).click();
  await waitText(manager, '#projects-live', 'Festival B Browser');
  await waitText(old, '#project-notice', 'Этот пульт больше не управляет эфиром');
  await currentSource.waitForFunction(() => document.querySelector('#title').classList.contains('hidden'));
  await nextSource.waitForFunction(() => document.querySelector('#title').classList.contains('hidden'));
  await old.click('#op-clear');
  await waitText(old, '#op-command-status', 'Команда отклонена');
  assert.match(await old.textContent('#op-current-title'), /Novice Finals/);

  await manager.click('#projects-operator');
  await waitText(manager, '#project-name', 'Festival B Browser');
  await waitText(manager, '#op-division-select', 'Browser B Finals');
  await manager.click('#op-apply-title');
  await waitText(currentSource, '#title', 'Browser B Finals');

  await prep.getByRole('link', { name: 'Проекты', exact: true }).click();
  const original = prep.locator('.project-card').filter({ hasText: 'Исходное мероприятие' });
  prep.once('dialog', dialog => dialog.accept());
  await original.getByRole('button', { name: 'Назначить эфирным' }).click();
  await waitText(prep, '#projects-live', 'Исходное мероприятие');
  await waitText(currentSource, '#title', 'Novice Finals');
  await waitText(nextSource, '#title', 'NEXT: Open Finals');
  await waitText(manager, '#project-notice', 'Этот пульт больше не управляет эфиром');
  await old.click('#op-clear');
  await waitText(old, '#op-command-status', 'Команда отклонена');
  assert.match(await currentSource.textContent('#title'), /Novice Finals/);
});

test('manager can edit, archive, duplicate and restore a project on a portrait viewport', async t => {
  const { url, post } = await startFixture(t);
  await post('projects', { name: 'Editable Browser Fixture' });
  const page = await openPage(t, url, { width: 768, height: 1024 });
  const card = page.locator('.project-card').filter({ hasText: 'Editable Browser Fixture' });
  await card.getByRole('button', { name: 'Изменить' }).click();
  await page.locator('[name=description]').fill('Описание фестиваля');
  await page.locator('[name=startDate]').fill('2027-04-04');
  await page.locator('[name=status]').selectOption('prepared');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await card.getByText('Подготовлено', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Архивировать' }).click();
  await page.locator('#projects-archive summary').click();
  const archived = page.locator('#archived-list .project-card').filter({ hasText: 'Editable Browser Fixture' });
  await archived.getByRole('button', { name: 'Дублировать' }).click();
  await waitText(page, '#project-list', 'Editable Browser Fixture (копия)');
  await archived.getByRole('button', { name: 'Восстановить' }).click();
  await page.locator('#project-list .project-card').getByText('Editable Browser Fixture', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await waitText(page, '#projects-live', 'Исходное мероприятие');
});
