(() => {
  const $ = id => document.getElementById(id);
  const form = $('project-form');
  const dialog = $('project-editor');
  const status = $('projects-status');
  const labels = { draft: 'Черновик', prepared: 'Подготовлено', completed: 'Завершено', archived: 'Архивировано' };
  const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' });
  let selection = {};
  let editing = null;
  let busy = false;

  function request(url, method = 'GET', body) {
    return OverlayCommands.request(url, { method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
  }

  function link(label, href) {
    const element = document.createElement('a');
    element.className = 'button';
    element.textContent = label;
    element.href = href;
    return element;
  }

  function button(label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action);
    return element;
  }

  function openProject(project) {
    perform(async () => {
      await request('/api/projects/' + project.id + '/open', 'POST');
      location.href = '/prepare?project=' + project.id;
    });
  }

  function displayDate(value) {
    if (!value) return '';
    const instant = new Date(value.length === 10 ? value + 'T12:00:00' : value);
    return Number.isNaN(instant.valueOf()) ? '' : date.format(instant);
  }

  function card(project) {
    const live = project.id === selection.liveId;
    const row = document.createElement('li');
    row.className = 'panel project-card';
    row.style.setProperty('--project-brand', project.primaryColor || '');
    const info = document.createElement('div');
    const heading = document.createElement('div');
    heading.className = 'project-card-heading';
    if (project.logo) {
      const logo = document.createElement('img');
      logo.alt = '';
      logo.src = '/api/project-assets/' + project.id + '/' + encodeURIComponent(project.logo);
      heading.append(logo);
    }
    const name = document.createElement('h3');
    name.textContent = project.name;
    const state = document.createElement('span');
    state.className = 'chip';
    state.textContent = project.damaged ? 'Повреждён' : labels[project.status];
    heading.append(name, state);
    if (live) {
      const liveLabel = document.createElement('span');
      liveLabel.className = 'chip';
      OverlayCommands.setStatus(liveLabel, 'Эфирный проект', 'success');
      heading.append(liveLabel);
    }
    info.append(heading);
    const dates = [displayDate(project.startDate), displayDate(project.endDate)].filter(Boolean);
    const details = document.createElement('p');
    details.className = 'muted';
    details.textContent = [dates.length ? dates.join(' → ') : 'Даты не заданы',
      project.updatedAt && 'Изменён ' + displayDate(project.updatedAt)].filter(Boolean).join(' · ');
    info.append(details);
    if (project.description) {
      const description = document.createElement('p');
      description.textContent = project.description;
      info.append(description);
    }
    row.append(info);
    if (!project.damaged) {
      const actions = document.createElement('div');
      actions.className = 'button-group';
      const endpoint = '/api/projects/' + project.id;
      const changeStatus = next => perform(() => request(endpoint, 'PATCH', { status: next }), 'Статус сохранён.');
      actions.append(button('Открыть', () => openProject(project)), link('Экспорт', endpoint + '/export'),
        button('Дублировать', () => perform(() => request(endpoint + '/duplicate', 'POST'), 'Создана независимая копия.')));
      if (project.status === 'archived') actions.append(button('Восстановить', () => changeStatus('draft')));
      else {
        actions.append(button('Изменить', () => showEditor(project)));
        if (!live) {
          actions.append(button('Архивировать', () => changeStatus('archived')));
          actions.append(button('Назначить эфирным', () => {
            if (!confirm(`Назначить «${project.name}» эфирным проектом? Current и NEXT в существующих источниках OBS сразу сменятся на титры этого проекта. Открытые пульты прежнего проекта потеряют управление.`)) return;
            perform(() => request(endpoint + '/activate', 'POST', { confirm: true, airRevision: selection.airRevision }), 'Эфирный проект назначен.');
          }));
        }
      }
      row.append(actions);
    }
    return row;
  }

  async function render() {
    selection = await request('/api/projects');
    const open = selection.projects.filter(project => project.status !== 'archived');
    const archived = selection.projects.filter(project => project.status === 'archived');
    $('project-list').replaceChildren(...open.map(card));
    if (!open.length) {
      const text = document.createElement('li');
      text.className = 'muted';
      text.textContent = 'Создайте или импортируйте мероприятие.';
      $('project-list').append(text);
    }
    $('archived-list').replaceChildren(...archived.map(card));
    $('projects-archive').hidden = !archived.length;
    const last = selection.projects.find(project => project.id === selection.lastOpenedId && !project.damaged);
    $('projects-last').hidden = !last;
    $('projects-last').href = last ? '/prepare?project=' + last.id : '/';
    const live = selection.projects.find(project => project.id === selection.liveId);
    $('projects-live').textContent = live ? 'Сейчас в эфире: ' + live.name : 'Эфирный проект ещё не назначен.';
    $('projects-operator').hidden = !live;
  }

  async function perform(action, message, feedback = status) {
    if (busy) return;
    busy = true;
    OverlayCommands.setStatus(feedback, 'Выполняется…', 'progress');
    try {
      await action();
      await render();
      OverlayCommands.setStatus(status, message || '', 'success');
    } catch (error) {
      OverlayCommands.setStatus(feedback, error.message, 'error');
      if (error.status === 409) render().catch(() => {});
    } finally { busy = false; }
  }

  function showEditor(project) {
    editing = project;
    form.reset();
    $('project-form-status').textContent = '';
    $('project-editor-title').textContent = project ? 'Сведения о мероприятии' : 'Новый проект';
    for (const key of ['name', 'description', 'startDate', 'endDate', 'status', 'primaryColor', 'secondaryColor']) {
      if (project?.[key]) form.elements[key].value = project[key];
    }
    $('remove-logo-row').hidden = !project?.logo;
    dialog.showModal();
  }

  function readLogo(file) {
    if (!file?.size) return null;
    if (file.size > 2 * 1024 * 1024) throw new Error('Логотип превышает 2 МБ.');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve({ name: file.name, data: reader.result.split(',')[1] }));
      reader.addEventListener('error', () => reject(new Error('Не удалось прочитать логотип.')));
      reader.readAsDataURL(file);
    });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    perform(async () => {
      values.logo = await readLogo(values.logo);
      const { project } = await request(editing ? '/api/projects/' + editing.id : '/api/projects', editing ? 'PATCH' : 'POST', values);
      dialog.close();
      if (!editing) {
        location.href = '/prepare?project=' + project.id;
      }
    }, 'Сведения сохранены.', $('project-form-status'));
  });
  $('project-new').addEventListener('click', () => showEditor(null));
  $('project-editor-close').addEventListener('click', () => { if (!busy) dialog.close(); });
  $('project-import').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    perform(async () => {
      if (file.size > 12 * 1024 * 1024) throw new Error('Файл превышает лимит 12 МБ.');
      let bundle;
      try { bundle = JSON.parse(await file.text()); } catch { throw new Error('Не удалось прочитать файл проекта.'); }
      await request('/api/projects/import', 'POST', bundle);
    }, 'Проект импортирован с новым идентификатором.');
  });
  render().catch(error => OverlayCommands.setStatus(status, error.message, 'error'));
})();
