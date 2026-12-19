const EventContext = (() => {
  const view = document.currentScript.dataset.view;
  const requested = new URLSearchParams(location.search).get('project');
  let context;
  let stale = false;

  function markStale() {
    stale = true;
    const notice = document.getElementById('project-notice');
    notice.hidden = false;
    notice.textContent = 'Этот пульт больше не управляет эфиром. Откройте пульт активного проекта.';
  }

  const ready = (async () => {
    const query = new URLSearchParams({ view });
    if (requested) query.set('project', requested);
    try {
      const response = await fetch('/api/projects/context?' + query, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (!result.project) {
        location.replace('/');
        return null;
      }
      context = result;
      const { project } = context;
      const url = new URL(location.href);
      url.searchParams.set('project', project.id);
      history.replaceState(null, '', url);
      document.getElementById('project-name').textContent = project.name;
      const logo = document.getElementById('project-logo');
      if (project.logo) {
        logo.src = '/api/project-assets/' + project.id + '/' + encodeURIComponent(project.logo);
        logo.hidden = false;
      }
      document.documentElement.style.setProperty('--event-brand', project.primaryColor);
      document.documentElement.style.setProperty('--event-brand-secondary', project.secondaryColor);
      for (const link of document.querySelectorAll('[data-project-prep]')) {
        link.href = '/prepare?project=' + project.id + link.hash;
      }
      if (view === 'operator' && project.id !== result.liveId) markStale();
      return result;
    } catch (error) {
      const notice = document.getElementById('project-notice');
      notice.hidden = false;
      notice.textContent = error.message || 'Не удалось открыть проект.';
      return null;
    }
  })();

  async function request(url, options = {}) {
    const event = context || await ready;
    if (!event) throw new Error('Проект недоступен.');
    if (stale && options.method && !['GET', 'HEAD'].includes(options.method)) {
      return new Response(JSON.stringify({ error: 'Эфирный проект сменился. Откройте активный пульт.' }), { status: 409 });
    }
    const headers = new Headers(options.headers);
    headers.set('X-Event-Project', event.project.id);
    headers.set('X-Event-Air', String(event.airRevision));
    const response = await fetch(url, { ...options, headers });
    const airRevision = response.headers.get('X-Event-Air');
    if (view === 'operator' && airRevision !== null && airRevision !== String(event.airRevision)) markStale();
    return response;
  }

  return { ready, fetch: request };
})();
