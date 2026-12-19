(() => {
  const $ = id => document.getElementById(id);
  const commands = OverlayCommands.createRunner(() => document.querySelectorAll('[data-lock]'));
  const status = $('op-command-status');
  const finalSelect = $('op-division-select');
  const roundSelect = $('op-round-contest');
  const specialSelect = $('op-special-type');
  const nextSelect = $('op-next-contest');
  const search = $('op-search');
  const solo = $('op-without-pair');
  const allRoles = $('op-all-roles');
  const specialItem = $('op-special-item');
  const nextSpecial = $('op-next-special');
  const nextTransfer = $('op-load-published-next');
  const queuePanel = $('op-event-queue');
  const draft = { leader: null, follower: null, roundHeat: '', nextHeat: '' };
  let mode = 'final';
  let finals = [];
  let contests = [];
  let specials = [];
  let heats = [];
  let current = null;
  let publishedNext = null;
  let queue = [];
  let queueIndex = 0;
  let queueRequest = 0;
  let reading = false;
  let publishedRequest = 0;

  function fillSelect(select, items, placeholder, initial = '') {
    select.replaceChildren(new Option(placeholder, ''), ...items.map(item => new Option(item.name, item.id)));
    select.value = items.some(item => item.id === initial) ? initial : '';
  }

  function renderSpecial(select, id) {
    const special = specials.find(item => item.id === id);
    select.replaceChildren(new Option('Только заголовок', ''), ...(special?.items || []).map(name => new Option(name, name)));
  }

  function specialNextId() {
    return nextSelect.value.startsWith('special:') ? nextSelect.value.slice('special:'.length) : '';
  }

  function renderNextSpecial() {
    const id = specialNextId();
    $('op-next-special-row').hidden = !id;
    renderSpecial(nextSpecial, id);
  }

  async function loadCatalogs() {
    const responses = await Promise.allSettled([
      OverlayCommands.request('/api/operator/finals'),
      OverlayCommands.request('/api/contests'),
      OverlayCommands.request('/api/round-buttons'),
      OverlayCommands.request('/api/specials')
    ]);
    const [finalData, contestData, roundData, specialData] = responses.map(response => response.value);
    finals = finalData?.finals || [];
    contests = contestData || [];
    heats = Array.isArray(roundData) ? [...new Set(roundData.filter(heat => typeof heat === 'string' && heat.trim()))] : [];
    specials = specialData || [];
    const rounds = contests.filter(contest => contest.type === 'rounds');
    fillSelect(finalSelect, finals, 'Выберите финал', finals[0]?.id);
    fillSelect(roundSelect, rounds, 'Выберите отбор', rounds[0]?.id);
    fillSelect(nextSelect, [
      ...contests,
      ...specials.map(item => ({ id: 'special:' + item.id, name: item.name }))
    ], 'Выберите номинацию или Special');
    fillSelect(specialSelect, specials, 'Выберите тип Special', specials[0]?.id);
    renderSpecial(specialItem, specialSelect.value);
    renderNextSpecial();
    renderParticipants();
    renderHeats();
    renderDraft();
    if (responses.some(response => response.status === 'rejected')) {
      $('op-catalog-status').hidden = false;
      OverlayCommands.setStatus($('op-catalog-status'), 'Не все списки доступны. Обновите страницу для повторной загрузки.', 'error');
    }
  }

  function filterKey(value) {
    return String(value).normalize('NFC').toLocaleLowerCase().replaceAll('ё', 'е');
  }

  function renderParticipants() {
    const final = finals.find(item => item.id === finalSelect.value);
    const groups = { leader: final?.leaders || [], follower: final?.followers || [] };
    const tokens = filterKey(search.value).trim().split(/\s+/).filter(Boolean);
    for (const [role, roster] of Object.entries(groups)) {
      const list = $(`op-${role}-list`);
      const candidates = allRoles.checked ? [...groups.leader, ...groups.follower] : roster;
      const matches = candidates.filter(person => {
        const label = filterKey(`${person.number} ${person.fullName}`);
        return tokens.every(token => label.includes(token));
      });
      list.replaceChildren(...matches.map(person => {
        const button = document.createElement('button');
        const number = document.createElement('span');
        number.className = 'bib';
        number.textContent = person.number;
        const name = document.createElement('span');
        name.textContent = person.fullName;
        button.type = 'button';
        button.dataset.number = person.number;
        button.dataset.role = role;
        button.dataset.lock = '';
        button.setAttribute('aria-pressed', draft[role]?.number === person.number);
        button.append(number, name);
        return button;
      }));
      if (!matches.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = tokens.length ? 'Совпадений нет' : (final ? 'Список пуст' : 'Выберите финал');
        list.append(empty);
      }
    }
  }

  function renderHeats() {
    const nextIsRound = contests.some(item => item.id === nextSelect.value && item.type === 'rounds');
    $('op-next-heat-row').hidden = !nextIsRound;
    for (const [id, key] of [['op-round-heats', 'roundHeat'], ['op-next-heats', 'nextHeat']]) {
      $(id).replaceChildren(...['', ...heats].map(heat => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.lock = '';
        button.dataset.heat = heat;
        button.setAttribute('aria-pressed', draft[key] === heat);
        button.textContent = heat || 'Без Heat';
        button.disabled = key === 'roundHeat' ? !roundSelect.value : !nextIsRound;
        return button;
      }));
    }
    renderHeatNavigation();
  }

  function renderHeatNavigation() {
    const index = heats.indexOf(draft.roundHeat);
    $('op-heat-prev').disabled = !roundSelect.value || index <= 0;
    $('op-heat-next').disabled = !roundSelect.value || index >= heats.length - 1;
    $('op-heat-position').textContent = !roundSelect.value ? 'Выберите отбор' :
      index >= 0 ? `${draft.roundHeat} · ${index + 1} из ${heats.length}` :
      heats.length ? `Без Heat · в списке ${heats.length}` : 'Heat не настроены';
  }

  function chooseHeat(group, key, heat) {
    draft[key] = heat;
    for (const choice of group.querySelectorAll('button')) choice.setAttribute('aria-pressed', choice.dataset.heat === heat);
    renderHeatNavigation();
    renderDraft();
  }

  function stepHeat(direction) {
    if (commands.pending || mode !== 'round' || !roundSelect.value) return;
    const index = heats.indexOf(draft.roundHeat) + direction;
    if (index >= 0 && index < heats.length) chooseHeat($('op-round-heats'), 'roundHeat', heats[index]);
  }

  function renderDraft() {
    let title = 'Выберите номинацию';
    if (mode === 'final' && finalSelect.value) {
      const names = [draft.leader?.fullName, draft.follower?.fullName].filter(Boolean);
      title = [finalSelect.selectedOptions[0].textContent, (solo.checked ? names.slice(0, 1) : names).join(' — ')].filter(Boolean).join(': ');
    } else if (mode === 'round' && roundSelect.value) {
      title = [roundSelect.selectedOptions[0].textContent, draft.roundHeat].filter(Boolean).join(' • ');
    } else if (mode === 'special' && specialSelect.value) {
      title = [specialSelect.selectedOptions[0].textContent, specialItem.value].filter(Boolean).join(' · ');
    }
    $('op-selected-pair').textContent = title;
    $('op-apply-both').textContent = solo.checked ? 'Опубликовать соло' : 'Опубликовать пару';
    const name = nextSelect.value && nextSelect.selectedOptions[0].textContent;
    const specialId = specialNextId();
    $('op-next-draft').textContent = name ? 'NEXT: ' + [name, specialId ? nextSpecial.value : draft.nextHeat]
      .filter(Boolean).join(specialId ? ' · ' : ' • ') : 'Выберите номинацию или Special';
  }

  function clearPicks() {
    draft.leader = null;
    draft.follower = null;
    solo.checked = false;
    search.value = '';
    renderParticipants();
  }

  function setMode(nextMode) {
    mode = nextMode;
    document.querySelector('[data-final-tools]').hidden = mode !== 'final';
    for (const button of document.querySelectorAll('[data-mode]')) {
      const active = button.dataset.mode === mode;
      button.setAttribute('aria-pressed', active);
      $('draft-' + button.dataset.mode).hidden = !active;
      document.querySelector(`[data-actions="${button.dataset.mode}"]`).hidden = !active;
    }
    renderDraft();
  }

  function loadBlock(block, target) {
    if (!block || commands.pending) return;
    const { type, id, heat = '', item = '' } = block;
    const valid = type === 'special'
      ? specials.some(special => special.id === id && (!item || special.items.includes(item)))
      : contests.some(contest => contest.id === id && contest.type === type) &&
        (type !== 'rounds' || !heat || heats.includes(heat));
    if (!valid) return warning('Блок недоступен в текущих каталогах. Выберите данные вручную или обновите страницу.');
    if (target === 'next') {
      nextSelect.value = type === 'special' ? 'special:' + id : id;
      draft.nextHeat = type === 'rounds' ? heat : '';
      renderNextSpecial();
      nextSpecial.value = item;
      renderHeats();
      renderDraft();
    } else if (type === 'finals') {
      finalSelect.value = id;
      clearPicks();
      setMode('final');
    } else if (type === 'rounds') {
      roundSelect.value = id;
      draft.roundHeat = heat;
      renderHeats();
      setMode('round');
    } else {
      specialSelect.value = id;
      renderSpecial(specialItem, id);
      specialItem.value = item;
      setMode('special');
    }
    OverlayCommands.setStatus(status, target === 'next' ? 'Подготовлен черновик NEXT.' : 'Подготовлен черновик Current.', 'neutral');
    // Keep the draft in view when the action was reached further down the portrait layout.
    const editor = $(target === 'next' ? 'next-editor' : 'draft');
    const bounds = editor.getBoundingClientRect();
    const barBottom = document.querySelector('.published').getBoundingClientRect().bottom;
    if (bounds.top < barBottom || bounds.top > innerHeight - 100) editor.scrollIntoView({ block: 'start' });
  }

  function renderQueue() {
    const selected = queue[queueIndex];
    const next = queue[queueIndex + 1];
    queuePanel.hidden = !queue.length;
    if (!selected) return;
    $('op-queue-selected').textContent = `${queueIndex + 1} из ${queue.length} · ${selected.title}${selected.issue ? ' · ' + selected.issue : ''}`;
    $('op-queue-next-block').textContent = next ? `Далее: ${next.title}${next.issue ? ' · ' + next.issue : ''}` : 'Последний блок';
    $('op-queue-prev').disabled = queueIndex === 0;
    $('op-queue-next').disabled = !next;
    $('op-queue-current').disabled = Boolean(selected.issue);
    $('op-queue-announcement').disabled = Boolean(selected.issue);
  }

  async function loadQueue() {
    const requestId = ++queueRequest;
    try {
      const { entries } = await OverlayCommands.request('/api/event-queue');
      if (requestId !== queueRequest) return;
      const former = queue[queueIndex]?.block;
      const identity = JSON.stringify(former);
      const unchanged = JSON.stringify(entries[queueIndex]?.block) === identity;
      queue = entries;
      if (!unchanged) {
        const previousIndex = entries.findIndex(entry => JSON.stringify(entry.block) === identity);
        queueIndex = previousIndex === -1 ? 0 : previousIndex;
      }
      renderQueue();
    } catch {
      if (requestId !== queueRequest) return;
      queue = [];
      renderQueue();
    }
  }

  function stepQueue(direction) {
    const index = queueIndex + direction;
    if (commands.pending || !queue[index]) return;
    queueIndex = index;
    renderQueue();
  }

  function showStateBadge(id, text, state) {
    OverlayCommands.setStatus($(id), text, state);
  }

  async function refreshPublished(channel) {
    const requestId = ++publishedRequest;
    const [currentResponse, nextResponse] = await Promise.allSettled([
      OverlayCommands.request('/api/overlay-state'),
      OverlayCommands.request('/api/state')
    ]);
    if (requestId !== publishedRequest) return false;
    current = currentResponse.value || null;
    const pair = current ? OverlayCommands.pairText(current) : '';
    $('op-current-title').textContent = current ? (current.title || 'Титр отсутствует') : 'Состояние недоступно';
    $('op-current-pair').hidden = !pair;
    $('op-current-pair').textContent = pair;
    showStateBadge('op-current-visibility',
      !current ? 'Нет данных' : current.hidden ? 'Скрыт' : current.title || pair ? 'Опубликован' : 'Пусто',
      !current || current.hidden ? 'warning' : current.title || pair ? 'success' : 'neutral');
    const next = nextResponse.value;
    publishedNext = next?.nextIssue ? null : next?.nextBlock;
    nextTransfer.hidden = !publishedNext;
    $('op-next-legacy').hidden = !next?.nextTitle || Boolean(publishedNext);
    $('op-next-legacy').textContent = next?.nextIssue
      ? `Анонс нельзя перенести. ${next.nextIssue}`
      : 'У опубликованного анонса есть только текст. Опубликуйте его заново из номинации для переноса в Current.';
    $('op-next-title').textContent = next ? (next.nextTitle.replace(/^NEXT: /, '') || 'Анонс отсутствует') : 'Состояние недоступно';
    showStateBadge('op-next-visibility', !next ? 'Нет данных' : next.nextTitle ? 'Опубликован' : 'Пусто',
      !next ? 'warning' : next.nextTitle ? 'success' : 'neutral');
    const available = Boolean(current && next);
    showStateBadge('op-server', available ? 'Сервер · на связи' : current || next ? 'Сервер · часть данных недоступна' : 'Сервер · нет связи',
      available ? 'success' : 'warning');
    $('op-hide').textContent = current?.hidden ? 'Показать титр' : 'Скрыть титр';
    return channel === 'next' ? Boolean(next) : Boolean(current);
  }

  async function refreshHistory() {
    if (!$('op-history-panel').open) return;
    try {
      const { items, index } = await OverlayCommands.request('/api/operator/history');
      const start = Math.max(0, items.length - 25);
      $('op-history').replaceChildren(...items.slice(start).map((snapshot, offset) => {
        const row = document.createElement('li');
        row.textContent = OverlayCommands.currentText(snapshot);
        if (start + offset === index) row.setAttribute('aria-current', 'true');
        return row;
      }).reverse());
    } catch {
      const row = document.createElement('li');
      row.textContent = 'История недоступна.';
      $('op-history').replaceChildren(row);
    }
  }

  function publish(endpoint, success, { payload, onSuccess, channel } = {}) {
    return commands.run('/api/' + endpoint, {
      payload, onSuccess, status, success,
      refresh: async () => {
        const result = await refreshPublished(channel);
        if (channel !== 'next') refreshHistory();
        return result;
      }
    });
  }

  function warning(message) {
    OverlayCommands.setStatus(status, message, 'warning');
  }

  function applyFinal(action) {
    if (!finalSelect.value) return warning('Выберите финал.');
    if (action === 'setBoth' && !solo.checked && !(draft.leader && draft.follower)) {
      return warning('Выберите пару или опубликуйте одно имя.');
    }
    publish('operator/set', 'Current опубликован.', { payload: {
      action, divisionId: finalSelect.value, withoutPair: solo.checked,
      leaderNumber: draft.leader?.number ?? null, followerNumber: draft.follower?.number ?? null
    } });
  }

  for (const button of document.querySelectorAll('[data-mode]')) {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  }
  for (const role of ['leader', 'follower']) {
    $(`op-${role}-list`).addEventListener('click', event => {
      const button = event.target.closest('button[data-number]');
      if (!button || commands.pending) return;
      const final = finals.find(item => item.id === finalSelect.value);
      draft[role] = [...final.leaders, ...final.followers].find(person => person.number === Number(button.dataset.number));
      for (const choice of button.parentElement.querySelectorAll('button')) choice.setAttribute('aria-pressed', choice === button);
      renderDraft();
    });
  }
  for (const [id, key] of [['op-round-heats', 'roundHeat'], ['op-next-heats', 'nextHeat']]) {
    $(id).addEventListener('click', event => {
      const button = event.target.closest('button[data-heat]');
      if (!button || commands.pending) return;
      chooseHeat(button.parentElement, key, button.dataset.heat);
    });
  }

  finalSelect.addEventListener('change', () => { clearPicks(); renderDraft(); });
  roundSelect.addEventListener('change', () => { draft.roundHeat = ''; renderHeats(); renderDraft(); });
  nextSelect.addEventListener('change', () => { draft.nextHeat = ''; renderNextSpecial(); renderHeats(); renderDraft(); });
  specialSelect.addEventListener('change', () => { renderSpecial(specialItem, specialSelect.value); renderDraft(); });
  specialItem.addEventListener('change', renderDraft);
  nextSpecial.addEventListener('change', renderDraft);
  search.addEventListener('input', renderParticipants);
  allRoles.addEventListener('change', renderParticipants);
  solo.addEventListener('change', renderDraft);
  $('op-swap').addEventListener('click', () => {
    [draft.leader, draft.follower] = [draft.follower, draft.leader];
    renderParticipants();
    renderDraft();
  });

  $('op-apply-both').addEventListener('click', () => applyFinal('setBoth'));
  $('op-apply-leader').addEventListener('click', () => applyFinal('setLeader'));
  $('op-apply-follower').addEventListener('click', () => applyFinal('setFollower'));
  $('op-apply-title').addEventListener('click', () => applyFinal('setTitle'));
  $('op-apply-round').addEventListener('click', () => {
    if (!roundSelect.value) return warning('Выберите отбор.');
    publish('onair/rounds', 'Отбор опубликован.', { payload: { contestId: roundSelect.value, heatLabel: draft.roundHeat } });
  });
  $('op-apply-special').addEventListener('click', () => {
    if (!specialSelect.value) return warning('Выберите тип Special.');
    publish('onair/special', 'Special опубликован.', { payload: {
      specialId: specialSelect.value, itemText: specialItem.value, noPair: !specialItem.value
    } });
  });
  $('op-apply-next').addEventListener('click', () => {
    if (!nextSelect.value) return warning('Выберите номинацию или Special для NEXT.');
    const specialId = specialNextId();
    const payload = specialId ? { specialId, itemText: nextSpecial.value } : { contestId: nextSelect.value, heatLabel: draft.nextHeat };
    publish('next', 'NEXT опубликован.', { channel: 'next', payload });
  });
  $('op-clear-next').addEventListener('click', () => publish('reset/next', 'NEXT очищен.', { channel: 'next' }));

  $('op-modal-cancel').addEventListener('click', () => {
    if (mode === 'final') { finalSelect.value = ''; clearPicks(); }
    else if (mode === 'round') { roundSelect.value = ''; draft.roundHeat = ''; renderHeats(); }
    else { specialSelect.value = ''; renderSpecial(specialItem, ''); }
    renderDraft();
    OverlayCommands.setStatus(status, 'Черновик сброшен.', 'neutral');
  });
  $('op-clear').addEventListener('click', () => publish('operator/clear', 'Пара очищена.', {
    onSuccess: mode === 'final' && finalSelect.value === current?.divisionId ? () => { clearPicks(); renderDraft(); } : undefined
  }));
  $('op-prev').addEventListener('click', () => publish('operator/undo', 'Изменение отменено.'));
  $('op-next').addEventListener('click', () => publish('operator/redo', 'Изменение повторено.'));
  $('op-hide').addEventListener('click', () => {
    if (!current) return warning('Состояние недоступно. Дождитесь обновления.');
    publish(current.hidden ? 'operator/show' : 'operator/hide', current.hidden ? 'Титр показан.' : 'Титр скрыт.');
  });

  const dialog = $('op-reset-dialog');
  $('op-clean-pair').addEventListener('click', () => {
    dialog.returnValue = '';
    dialog.showModal();
  });
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'reset') publish('operator/reset-all', 'Current очищен.');
  });
  $('op-history-panel').addEventListener('toggle', refreshHistory);
  $('op-heat-prev').addEventListener('click', () => stepHeat(-1));
  $('op-heat-next').addEventListener('click', () => stepHeat(1));
  nextTransfer.addEventListener('click', () => loadBlock(publishedNext, 'current'));
  $('op-queue-prev').addEventListener('click', () => stepQueue(-1));
  $('op-queue-next').addEventListener('click', () => stepQueue(1));
  for (const [id, target] of [['op-queue-current', 'current'], ['op-queue-announcement', 'next']]) {
    $(id).addEventListener('click', () => {
      const entry = queue[queueIndex];
      if (entry && !entry.issue) loadBlock(entry.block, target);
    });
  }
  queuePanel.addEventListener('toggle', () => { if (queuePanel.open) loadQueue(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadQueue(); });
  document.addEventListener('keydown', event => {
    if (mode !== 'round' || commands.pending || event.defaultPrevented || event.repeat || event.isComposing ||
        !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
        event.target.closest?.('input, textarea, select, button, [contenteditable], [role="textbox"]') ||
        document.querySelector('dialog[open]')) return;
    const direction = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    stepHeat(direction);
  });

  async function poll() {
    if (commands.pending || reading || document.hidden) return;
    reading = true;
    try { await refreshPublished(); } finally { reading = false; }
  }

  loadCatalogs();
  loadQueue();
  poll();
  setInterval(poll, 1500);
})();
