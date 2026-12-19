/*
  OBS Browser Source overlay.

  Polls:
    - /api/overlay-settings (font/size/color + animation settings)
    - /api/overlay-state (current texts + applyId)

  URL params:
    - mode=current|next   (currently only current is used by operator UI)
    - interval=...ms      (default 250)
    - hideEmpty=1         (default 1)
    - preview=1           (demo text)

  Animation:
    Each field (title / leader / follower) animates only when its text changes.
*/

(function () {
  const qs = new URLSearchParams(window.location.search);
  const mode = (qs.get('mode') || 'current').toLowerCase();
  const interval = Number(qs.get('interval') || 250);
  const hideEmpty = (qs.get('hideEmpty') ?? '1') !== '0';
  const preview = (qs.get('preview') ?? '0') === '1';
  const controls = (qs.get('controls') ?? '0') === '1';

  if (preview) document.body.classList.add('preview');
  if (controls) {
    document.body.classList.add('controls-on');
    const controlsEl = document.getElementById('controls');
    if (controlsEl) controlsEl.classList.remove('hidden');

    // Allow overriding operator URL (useful if you proxy /operator somewhere else)
    const operatorUrl = qs.get('operator') || '/operator';
    const frame = document.getElementById('controls-frame');
    if (frame && operatorUrl) frame.setAttribute('src', operatorUrl);
  }

  const elTitle = document.getElementById('title');
  const elPair = document.getElementById('pair');
  const elPairLeader = document.getElementById('pair-leader');
  const elPairTail = document.getElementById('pair-tail');
  const elPairFollower = document.getElementById('pair-follower');

  const previewProject = preview ? qs.get('project') : '';
  let styleProject;
  let styledAt = 0;
  let settings = null;
  let lastApplyId = null;
  let reading = false;
  const last = { title: null, leader: null, follower: null, withoutPair: false };
  if (mode === 'next') elPair.classList.add('hidden');

  function setVisible(el, isVisible) {
    if (!hideEmpty) return;
    // Special case: when clearing the pair we don't want the title to jump down.
    // So we keep the pair line's height reserved.
    if (el && el.id === 'pair') {
      el.classList.toggle('reserve', !isVisible);
      el.classList.remove('hidden');
      return;
    }
    el.classList.toggle('hidden', !isVisible);
  }

  function applyAnim(el, type, ms) {
    const t = String(type || 'none');
    const dur = Math.max(0, Number(ms || 0));

    // Store duration as a CSS custom prop
    el.style.setProperty('--anim-ms', `${dur}ms`);

    // Normalize animation class (CSS expects .anim-<type> + .play)
    // Remove any existing anim-* classes
    for (const cls of Array.from(el.classList)) {
      if (cls.startsWith('anim-')) el.classList.remove(cls);
    }
    el.classList.add(`anim-${t}`);

    // Restart animation
    el.classList.remove('play');
    // force reflow
    void el.offsetWidth;
    el.classList.add('play');
  }

  function render(state) {
    const hidden = Boolean(state.hidden);
    const title = hidden ? '' : String(state.title || '');
    const leader = hidden ? '' : String(state.leader || '');
    const follower = hidden ? '' : String(state.follower || '');
    const withoutPair = Boolean(state.withoutPair);

    const titleChanged = title !== last.title;
    const leaderChanged = leader !== last.leader;
    const followerChanged = follower !== last.follower;
    const withoutPairChanged = withoutPair !== last.withoutPair;

    if (titleChanged) {
      elTitle.textContent = title;
      if (settings && settings.titleAnimType && settings.titleAnimType !== 'none') {
        applyAnim(elTitle, settings.titleAnimType, settings.titleAnimMs);
      }
      last.title = title;
    }

    // Pair line: show "Leader" first, then when follower appears show " — Follower".
    // If withoutPair is enabled, show only the single name.
    // If follower is set but leader is empty, show follower as a single name (no dash).
    if (leaderChanged || followerChanged || withoutPairChanged) {
      const leaderHas = Boolean(leader && leader.trim().length > 0);
      const followerHas = Boolean(follower && follower.trim().length > 0);

      // Prevent the preview from showing " — Name" when leader is not set.
      // In that case we render the follower as the single visible name.
      const effectiveLeader = leader || follower;
      const effectiveFollower = leaderHas && followerHas && !withoutPair ? follower : '';

      if (elPairLeader) elPairLeader.textContent = effectiveLeader;

      const showTail = Boolean(effectiveFollower && effectiveFollower.trim().length > 0);
      if (elPairTail) {
        elPairTail.classList.toggle('hidden', !showTail);
      }
      if (elPairFollower) elPairFollower.textContent = showTail ? effectiveFollower : '';

      // Animate only the changed part.
      if (leaderChanged && effectiveLeader && settings && settings.leaderAnimType && settings.leaderAnimType !== 'none') {
        applyAnim(elPairLeader, settings.leaderAnimType, settings.leaderAnimMs);
      }
      if (followerChanged && showTail && settings && settings.followerAnimType && settings.followerAnimType !== 'none') {
        applyAnim(elPairTail, settings.followerAnimType, settings.followerAnimMs);
      }

      last.leader = leader;
      last.follower = follower;
      last.withoutPair = withoutPair;
    }

    setVisible(elTitle, Boolean(title.trim()));
    if (mode !== 'next') setVisible(elPair, Boolean(leader || follower));
  }

  async function loadOverlaySettings(project, signal) {
    const suffix = project ? '?project=' + encodeURIComponent(project) : '';

    try {
      const res = await fetch('/api/overlay-settings' + suffix, { cache: 'no-store', signal });
      if (!res.ok) return;
      const s = await res.json();
      if (project !== styleProject) {
        for (const property of ['title-font-family', 'pair-font-family', 'title-size', 'pair-size', 'title-pair-gap', 'title-color', 'pair-color']) {
          document.documentElement.style.removeProperty('--' + property);
        }
        document.getElementById('overlay-fonts').href = '/fonts/fonts.css' + suffix;
        styleProject = project;
        lastApplyId = null;
      }
      settings = s;
      styledAt = Date.now();

      if (s && typeof s === 'object') {
        if (s.titleFontFamily) document.documentElement.style.setProperty('--title-font-family', String(s.titleFontFamily));
        if (s.pairFontFamily) document.documentElement.style.setProperty('--pair-font-family', String(s.pairFontFamily));
        if (Number.isFinite(Number(s.titleSizePx))) document.documentElement.style.setProperty('--title-size', `${Number(s.titleSizePx)}px`);
        if (Number.isFinite(Number(s.pairSizePx))) document.documentElement.style.setProperty('--pair-size', `${Number(s.pairSizePx)}px`);
        if (Number.isFinite(Number(s.titlePairGapPx))) document.documentElement.style.setProperty('--title-pair-gap', `${Number(s.titlePairGapPx)}px`);
        if (s.titleColor) document.documentElement.style.setProperty('--title-color', String(s.titleColor));
        if (s.pairColor) document.documentElement.style.setProperty('--pair-color', String(s.pairColor));
      }
    } catch {
      // ignore
    }
  }

  async function tick() {
    if (reading) return;
    reading = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      if (preview) {
        if (Date.now() - styledAt >= 1000) await loadOverlaySettings(previewProject || '', controller.signal);
        render({
          hidden: false,
          title: mode === 'next' ? 'NEXT' : 'Jack & Jill All Star Finals',
          leader: 'Vasya Ivanov',
          follower: 'Masha Ivanova',
          withoutPair: false
        });
        return;
      }

      const res = await fetch(mode === 'next' ? '/api/state' : '/api/overlay-state', {
        cache: 'no-store', signal: controller.signal
      });
      if (!res.ok) return;
      const state = await res.json();
      if (!state || typeof state !== 'object') return;

      const project = res.headers.get('X-Event-Project') || '';
      if (project !== styleProject || Date.now() - styledAt >= 1000) {
        await loadOverlaySettings(project, controller.signal);
      }
      // A project switch can arrive with the same local publication revision.
      if (project !== styleProject) return;
      if (mode === 'next') {
        render({ title: state.nextTitle });
        return;
      }

      const applyId = Number(state.applyId || 0);
      if (lastApplyId === null || applyId !== lastApplyId) {
        render(state);
        lastApplyId = applyId;
      }
    } catch {
      // ignore temporary network errors
    } finally {
      clearTimeout(timeout);
      reading = false;
    }
  }

  function start() {
    tick();
    setInterval(tick, Math.max(100, Math.min(2000, interval)));
  }

  start();
})();
