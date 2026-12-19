// Shared by the two overlay control screens.
const OverlayCommands = (() => {
  async function request(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(url, { cache: 'no-store', ...options, signal: controller.signal });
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

  function currentText(state) {
    if (!state) return 'Состояние недоступно';
    const pair = state.withoutPair ? (state.leader || state.follower) : [state.leader, state.follower].filter(Boolean).join(' — ');
    const text = [state.title, pair].filter(Boolean).join(' · ');
    return state.hidden ? `Скрыт${text ? ' · ' + text : ''}` : (text || 'Пусто');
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
        status.textContent = 'Выполняется…';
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
              status.textContent = `Команда отклонена. ${error.message}`;
              return;
            }
            const detail = error.status ? ` (${error.message})` : '';
            status.textContent = `Результат не подтверждён${detail}. Проверяем опубликованное состояние…`;
            const refreshed = await refresh();
            status.textContent = refreshed
              ? `Результат не подтверждён${detail}. Состояние перечитано. Сверьте его перед повтором.`
              : `Результат не подтверждён${detail}. Восстановите связь и проверьте состояние перед повтором.`;
            return;
          }

          onSuccess?.();
          const refreshed = await refresh();
          const message = result.changed === false ? 'Нет изменений.' : success;
          status.textContent = refreshed ? message : `${message} Текущее состояние недоступно.`;
        } finally {
          enabled.forEach(control => { control.disabled = false; });
          pending = false;
        }
      }
    };
  }

  return { request, currentText, createRunner };
})();
