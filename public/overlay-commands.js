// Overlay publication requests and feedback.
const OverlayCommands = (() => {
  async function request(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const fetchForPage = typeof EventContext === 'undefined' ? fetch : EventContext.fetch;
      const response = await fetchForPage(url, { cache: 'no-store', ...options, signal: controller.signal });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const error = new Error(body?.error || `HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  function pairText(state) {
    return state.withoutPair ? (state.leader || state.follower || '') : [state.leader, state.follower].filter(Boolean).join(' — ');
  }

  function currentText(state) {
    const text = [state.title, pairText(state)].filter(Boolean).join(' · ');
    return state.hidden ? `Скрыт${text ? ' · ' + text : ''}` : (text || 'Пусто');
  }

  function setStatus(element, text, state) {
    if (element.textContent !== text) element.textContent = text;
    element.dataset.state = state;
  }

  function createRunner(controls) {
    let pending = false;
    return {
      get pending() { return pending; },
      async run(endpoint, { payload = {}, status, success, refresh, onSuccess }) {
        if (pending) return;
        pending = true;
        const enabled = Array.from(controls()).filter(control => !control.disabled);
        enabled.forEach(control => { control.disabled = true; });
        setStatus(status, 'Выполняется…', 'progress');
        try {
          let result;
          try {
            result = await request(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            if (result?.ok !== true) throw new Error(result?.error || 'Нет подтверждения от сервера.');
          } catch (error) {
            if (error.status >= 400 && error.status < 500) {
              setStatus(status, `Команда отклонена. ${error.message}`, 'error');
              return;
            }
            const detail = error.status ? ` (${error.message})` : '';
            setStatus(status, `Результат не подтверждён${detail}. Проверяем опубликованное состояние…`, 'progress');
            const refreshed = await refresh();
            setStatus(status, refreshed
              ? `Результат не подтверждён${detail}. Состояние перечитано. Сверьте его перед повтором.`
              : `Результат не подтверждён${detail}. Восстановите связь и проверьте состояние перед повтором.`, 'warning');
            return;
          }

          onSuccess?.();
          const refreshed = await refresh();
          const message = result.changed === false ? 'Нет изменений.' : success;
          setStatus(status, refreshed ? message : `${message} Текущее состояние недоступно.`,
            !refreshed ? 'warning' : result.changed === false ? 'neutral' : 'success');
        } finally {
          enabled.forEach(control => { control.disabled = false; });
          pending = false;
        }
      }
    };
  }

  return { request, currentText, pairText, setStatus, createRunner };
})();
