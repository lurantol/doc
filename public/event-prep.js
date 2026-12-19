(() => {
  const $ = id => document.getElementById(id);
  const fields = $('event-queue-fields');
  const select = $('event-block');
  const detail = $('event-detail');
  const save = $('event-save-queue');
  const status = $('event-queue-status');
  let catalog = [];
  let heats = [];
  let entries = [];
  let loaded = false;
  let dirty = false;
  let busy = false;

  function selectedBlock() {
    return catalog.find(block => block.key === select.value);
  }

  function updatePreview() {
    const selection = selectedBlock();
    const separator = selection?.type === 'special' ? ' · ' : ' • ';
    $('event-block-preview').textContent = selection
      ? [selection.name, detail.value].filter(Boolean).join(separator)
      : '';
  }

  function updateDetail() {
    const selection = selectedBlock();
    const special = selection?.type === 'special';
    const rounds = selection?.type === 'rounds';
    $('event-detail-row').hidden = !special && !rounds;
    $('event-detail-label').textContent = special ? 'Выступающий или команда' : 'Heat';
    detail.replaceChildren(new Option(special ? 'Только заголовок' : 'Без Heat', ''),
      ...(special ? selection.items : rounds ? heats : []).map(value => new Option(value, value)));
    updatePreview();
  }

  function renderQueue() {
    $('event-queue-empty').hidden = entries.length !== 0;
    $('event-queue-list').replaceChildren(...entries.map((entry, index) => {
      const row = document.createElement('li');
      const title = document.createElement('span');
      title.textContent = entry.issue ? `${entry.title} · ${entry.issue}` : entry.title;
      if (entry.issue) title.dataset.state = 'warning';
      const actions = document.createElement('div');
      for (const [action, label, atBoundary] of [
        ['up', 'Выше', index === 0], ['down', 'Ниже', index === entries.length - 1], ['remove', 'Удалить', false]
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = action;
        button.dataset.index = index;
        button.textContent = label;
        button.setAttribute('aria-label', `${label}: ${entry.title}`);
        button.disabled = busy || atBoundary;
        actions.append(button);
      }
      row.append(title, actions);
      return row;
    }));
    fields.disabled = busy || !loaded;
    save.disabled = busy || !dirty;
  }

  function changed() {
    dirty = true;
    OverlayCommands.setStatus(status, 'Есть несохранённые изменения.', 'warning');
    renderQueue();
  }

  async function loadQueueEditor() {
    if (busy || dirty) return;
    busy = true;
    renderQueue();
    try {
      const [contests, specials, order, queue] = await Promise.all([
        OverlayCommands.request('/api/contests'),
        OverlayCommands.request('/api/specials'),
        OverlayCommands.request('/api/round-buttons'),
        OverlayCommands.request('/api/event-queue')
      ]);
      catalog = [...contests, ...specials.map(item => ({ ...item, type: 'special' }))]
        .map(block => ({ ...block, key: block.type + ':' + block.id }));
      heats = [...new Set(order)];
      select.replaceChildren(new Option('Выберите блок', ''), ...catalog.map(block => new Option(block.name, block.key)));
      updateDetail();
      entries = queue.entries;
      loaded = true;
      status.textContent = '';
    } catch {
      loaded = false;
      OverlayCommands.setStatus(status, 'Не удалось загрузить очередь. Откройте вкладку ещё раз.', 'error');
    } finally {
      busy = false;
      renderQueue();
    }
  }

  async function refreshReadiness() {
    const button = $('event-refresh-readiness');
    if (button.disabled) return;
    button.disabled = true;
    const message = $('event-readiness-status');
    const results = $('event-readiness-results');
    OverlayCommands.setStatus(message, 'Проверяем данные…', 'progress');
    try {
      const [{ issues }, obsResult] = await Promise.all([
        OverlayCommands.request('/api/event-readiness'),
        OverlayCommands.request('/api/operator/obs-status').catch(() => null)
      ]);
      const obs = obsResult?.connected
        ? obsResult.stale
          ? { level: 'warning', message: 'OBS WebSocket подключён, но данные давно не обновлялись.' }
          : { level: 'info', message: `OBS WebSocket подключён. Studio Mode ${obsResult.studioModeEnabled ? 'включён' : 'выключен'}.` }
        : { level: 'warning', message: 'OBS WebSocket не подключён или недоступен. Вывод титров может работать без него.' };
      const checks = [...issues, obs];
      const groups = [
        ['critical', 'Критические проблемы', 'error'],
        ['warning', 'Предупреждения', 'warning'],
        ['info', 'Информация', 'neutral']
      ];
      results.replaceChildren(...groups.map(([level, title, state]) => {
        const section = document.createElement('section');
        const heading = document.createElement('h4');
        heading.textContent = title;
        heading.dataset.state = state;
        const list = document.createElement('ul');
        const matches = checks.filter(check => check.level === level);
        for (const text of matches.length ? matches.map(check => check.message) : ['Нет']) {
          const li = document.createElement('li');
          li.textContent = text;
          list.append(li);
        }
        section.append(heading, list);
        return section;
      }));
      const critical = checks.some(check => check.level === 'critical');
      OverlayCommands.setStatus(message, critical ? 'Нужна проверка данных или источников.' : 'Критических проблем не обнаружено.', critical ? 'error' : 'success');
    } catch {
      results.replaceChildren();
      OverlayCommands.setStatus(message, 'Проверка готовности недоступна.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  select.addEventListener('change', updateDetail);
  detail.addEventListener('change', updatePreview);
  $('event-queue-form').addEventListener('submit', event => {
    event.preventDefault();
    const selection = selectedBlock();
    if (!selection || busy) return;
    if (entries.length >= 200) {
      OverlayCommands.setStatus(status, 'В очереди уже 200 блоков.', 'warning');
      return;
    }
    const block = { type: selection.type, id: selection.id };
    if (selection.type === 'rounds') block.heat = detail.value;
    if (selection.type === 'special') block.item = detail.value;
    entries.push({ block, title: $('event-block-preview').textContent, issue: '' });
    changed();
  });
  $('event-queue-list').addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button || busy) return;
    const index = Number(button.dataset.index);
    const action = button.dataset.action;
    if (action === 'remove') entries.splice(index, 1);
    else {
      const other = index + (action === 'up' ? -1 : 1);
      if (!entries[other]) return;
      [entries[index], entries[other]] = [entries[other], entries[index]];
    }
    changed();
  });
  save.addEventListener('click', async () => {
    if (!dirty || busy) return;
    busy = true;
    renderQueue();
    try {
      const response = await OverlayCommands.request('/api/event-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocks: entries.map(entry => entry.block) })
      });
      entries = response.entries;
      dirty = false;
      OverlayCommands.setStatus(status, 'Очередь сохранена.', 'success');
      refreshReadiness();
    } catch (error) {
      OverlayCommands.setStatus(status, error.status === 400 ? error.message : 'Сохранение не подтверждено. Черновик очереди сохранён в этой вкладке.', 'error');
    } finally {
      busy = false;
      renderQueue();
    }
  });
  $('event-refresh-readiness').addEventListener('click', refreshReadiness);
  const tab = document.querySelector('[data-tab="event"]');
  tab.addEventListener('click', () => { loadQueueEditor(); refreshReadiness(); });
  if (location.hash === '#event') tab.click();
})();
