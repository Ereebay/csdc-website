/*
 * CSDC Schedule v1.1
 * Reads scheduleConfig and schedule from js/data.js.
 * All public season metadata lives in data.js; does not modify Supabase.
 */
(() => {
  'use strict';

  const settings = (typeof scheduleConfig !== 'undefined' && scheduleConfig && typeof scheduleConfig === 'object')
    ? scheduleConfig : { currentSeason: 2026, seasons: {} };
  const seasonMeta = (settings.seasons && typeof settings.seasons === 'object') ? settings.seasons : {};
  const configuredCurrent = Number(settings.currentSeason);
  const root = document.getElementById('csdc-calendar');
  if (!root) return;

  const yearsHost = document.getElementById('cal-year-buttons');
  const stationHost = document.getElementById('cal-station-list');
  const yearSummary = document.getElementById('cal-year-summary');
  const currentLabel = document.getElementById('cal-current-year');
  const currentState = document.getElementById('cal-current-state');
  const currentBadge = document.querySelector('.cal-current-season');
  const records = (typeof schedule !== 'undefined' && Array.isArray(schedule)) ? schedule : [];

  const escapeHTML = value => String(value == null ? '' : value).replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));

  function parseRound(round) {
    const match = /^\s*(\d{4})\s+ROUND\s+(\d+)\s*$/i.exec(String(round || ''));
    return match ? {year:Number(match[1]), round:Number(match[2])} : null;
  }

  function stationLabel(round) {
    const digits = ['零','一','二','三','四','五','六','七','八','九'];
    if (round >= 1 && round <= 9) return `第${digits[round]}站`;
    if (round === 10) return '第十站';
    if (round >= 11 && round <= 19) return `第十${digits[round % 10]}站`;
    if (round >= 20 && round <= 99) {
      const tens = digits[Math.floor(round / 10)] + '十';
      return `第${tens}${round % 10 ? digits[round % 10] : ''}站`;
    }
    return `第${round}站`;
  }

  function stationBadge(round) {
    return String(round).padStart(2, '0');
  }

  function displayDate(raw) {
    const text = String(raw || '').trim();
    const m = /^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/.exec(text);
    return m ? `${m[1]}年${m[2].padStart(2,'0')}月${m[3].padStart(2,'0')}日` : (text || '待公布');
  }

  function extractVenue(item) {
    if (item.location || item.venue) return String(item.location || item.venue).trim();
    // Original schedule title already contains the official venue description.
    return String(item.title || '').replace(/(?:排位赛|追走赛)\s*$/, '').replace(/站\s*$/, '').trim() || '待公布';
  }

  function trackDetails(item) {
    const raw = String(item.track || '');
    const match = raw.match(/https?:\/\/[^\s，,<>"']+/i);
    const url = match ? match[0] : '';
    if (!url) return {url:'', code:''};
    let code = '';
    const byText = raw.match(/提取码\s*[:：]\s*([a-zA-Z0-9]+)/);
    if (byText) code = byText[1];
    if (!code) {
      try { code = new URL(url).searchParams.get('pwd') || ''; } catch (_) { /* no query code */ }
    }
    return {url, code};
  }

  function buildSeasons() {
    const byYear = new Map();
    for (const item of records) {
      const meta = parseRound(item.round);
      if (!meta || !Number.isInteger(meta.round) || meta.round < 1) continue;
      if (!byYear.has(meta.year)) byYear.set(meta.year,new Map());
      const byRound = byYear.get(meta.year);
      if (!byRound.has(meta.round)) {
        byRound.set(meta.round,{year:meta.year,round:meta.round,label:stationLabel(meta.round),badge:stationBadge(meta.round),name:'',phases:{}});
      }
      const station = byRound.get(meta.round);
      const phase = item.format === '排位赛' ? 'qualifying' : item.format === '追走赛' ? 'tandem' : null;
      if (!phase) continue;
      station.phases[phase] = item;
      if (!station.name) station.name = String(item.title || '').replace(/(?:排位赛|追走赛)\s*$/, '').trim();
    }
    return new Map([...byYear].map(([year,stationMap]) => [year,[...stationMap.values()].sort((a,b) => a.round-b.round)]));
  }

  const seasons = buildSeasons();
  const availableYears = [...new Set([
    ...seasons.keys(),
    ...Object.keys(seasonMeta).map(Number).filter(year => Number.isInteger(year) && year >= 2000 && year <= 2200),
    ...(Number.isInteger(configuredCurrent) && configuredCurrent >= 2000 && configuredCurrent <= 2200 ? [configuredCurrent] : [])
  ])].sort((a,b) => a-b);
  const currentSeasonYear = availableYears.includes(configuredCurrent)
    ? configuredCurrent : (availableYears[availableYears.length-1] || 2026);
  let activeYear = currentSeasonYear;
  let expandedRound = null;
  let activePhase = 'qualifying';

  function seasonStatus(year) {
    const status = seasonMeta[year] && seasonMeta[year].status;
    return ['筹备中', '进行中', '已结束'].includes(status) ? status : '待公布';
  }

  currentLabel.textContent = `${currentSeasonYear} 赛季`;
  const officialStatus = seasonStatus(currentSeasonYear);
  if (currentState) {
    currentState.textContent = officialStatus;
    currentState.dataset.state = officialStatus;
  }
  if (currentBadge) currentBadge.dataset.state = officialStatus;

  function getStatus(station) {
    const statuses = [station.phases.qualifying,station.phases.tandem].filter(Boolean).map(x=>x.status).filter(Boolean);
    if (statuses.length === 0) return '待公布';
    if (statuses.every(x=>x===statuses[0])) return statuses[0];
    return '分阶段进行';
  }

  function formatStationDates(station) {
    const dates = [...new Set([station.phases.qualifying,station.phases.tandem].filter(Boolean).map(x => String(x.date || '').trim()).filter(Boolean))];
    return dates.length ? dates.map(displayDate).join(' — ') : '时间待公布';
  }

  function renderPhaseDetails(station) {
    const item = station.phases[activePhase];
    if (!item) return '<div class="cal-empty"><h3>赛程待公布</h3><p>该比赛阶段暂无官方资料。</p></div>';
    const track = trackDetails(item);
    const matchTime = String(item.startTime || item.time || '').trim();
    const date = displayDate(item.date);
    const venue = extractVenue(item);
    const phaseName = activePhase==='qualifying' ? '排位赛' : '追走赛';
    const status = String(item.status || '待公布');
    return `
      <dl class="cal-phase-info">
        <div class="cal-detail"><dt>赛事日期 / DATE</dt><dd>${escapeHTML(date)}</dd></div>
        <div class="cal-detail"><dt>开赛时间 / TIME</dt><dd>${escapeHTML(matchTime || '待公布')}</dd></div>
        <div class="cal-detail"><dt>比赛地点 / LOCATION</dt><dd>${escapeHTML(venue)}</dd></div>
        <div class="cal-detail"><dt>赛事阶段 / FORMAT</dt><dd>${escapeHTML(phaseName)} <small>· ${escapeHTML(status)}</small></dd></div>
      </dl>
      <div class="cal-track">
        <div>
          <p class="cal-track-title">赛道资源 / TRACK DOWNLOAD</p>
          <p class="cal-track-note">${track.url ? `提取码：${escapeHTML(track.code || '请查看下载页面')}` : '暂未公布赛道资源'}</p>
        </div>
        ${track.url ? `<a class="cal-link" href="${escapeHTML(track.url)}" target="_blank" rel="noopener noreferrer">前往下载赛道 ↗</a>` : ''}
      </div>`;
  }

  function renderYears() {
    yearsHost.innerHTML = availableYears.map(year => `
      <button type="button" class="cal-year-button" data-year="${year}" aria-label="${year}赛季，${escapeHTML(seasonStatus(year))}" aria-pressed="${year===activeYear}">${year}</button>`).join('');
  }

  function renderStations() {
    const stations = seasons.get(activeYear) || [];
    const status = seasonStatus(activeYear);
    yearSummary.textContent = `${activeYear} 赛季 · ${status} · 已公布 ${stations.length} 个分站`;
    if (!stations.length) {
      const notice = (seasonMeta[activeYear] && seasonMeta[activeYear].notice) || '待官方确认分站安排后将在这里公布。';
      const headline = status === '筹备中' ? `${activeYear} 赛季正在筹备中` : `${activeYear} 赛季赛程暂未公布`;
      stationHost.innerHTML = `<div class="cal-empty cal-season-placeholder"><span class="cal-empty-kicker">${escapeHTML(status)} · ${activeYear} SEASON</span><h3>${escapeHTML(headline)}</h3><p>${escapeHTML(notice)}</p></div>`;
      return;
    }
    stationHost.innerHTML = stations.map(station => {
      const isOpen = expandedRound===station.round;
      const name = station.name || '赛事详情待公布';
      return `<article class="cal-station${isOpen ? ' is-open' : ''}">
        <button type="button" class="cal-station-toggle" data-round="${station.round}" aria-expanded="${isOpen}" aria-controls="cal-panel-${station.year}-${station.round}">
          <span class="cal-letter" aria-hidden="true">${escapeHTML(station.badge)}</span>
          <span class="cal-station-info">
            <span class="cal-station-name">${escapeHTML(station.label)} · ${escapeHTML(name)}</span>
            <span class="cal-station-meta">ROUND ${String(station.round).padStart(2,'0')} · ${escapeHTML(formatStationDates(station))}</span>
          </span>
          <span class="cal-station-status">${escapeHTML(getStatus(station))}</span>
          <span class="cal-station-chevron" aria-hidden="true">⌄</span>
        </button>
        ${isOpen ? `<div class="cal-panel" id="cal-panel-${station.year}-${station.round}">
          <div class="cal-panel-heading">
            <p>选择赛事阶段 / EVENT SESSION</p>
            <div class="cal-phase-buttons" role="group" aria-label="选择比赛阶段">
              <button type="button" class="cal-phase-button" data-phase="qualifying" aria-pressed="${activePhase==='qualifying'}" ${station.phases.qualifying ? '' : 'disabled'}>排位赛</button>
              <button type="button" class="cal-phase-button" data-phase="tandem" aria-pressed="${activePhase==='tandem'}" ${station.phases.tandem ? '' : 'disabled'}>追走赛</button>
            </div>
          </div>
          <div class="cal-phase-content" aria-live="polite">${renderPhaseDetails(station)}</div>
        </div>` : ''}
      </article>`;
    }).join('');
  }

  yearsHost.addEventListener('click', event => {
    const target = event.target.closest('button[data-year]');
    if (!target) return;
    const year = Number(target.dataset.year);
    if (!availableYears.includes(year)) return;
    activeYear = year;
    expandedRound = null;
    activePhase = 'qualifying';
    renderYears();
    renderStations();
  });

  stationHost.addEventListener('click', event => {
    const phaseButton = event.target.closest('button[data-phase]');
    if (phaseButton) {
      const station = (seasons.get(activeYear)||[]).find(s=>s.round===expandedRound);
      if (!station || !station.phases[phaseButton.dataset.phase]) return;
      activePhase = phaseButton.dataset.phase;
      renderStations();
      const toFocus = stationHost.querySelector(`.cal-phase-button[data-phase="${activePhase}"]`);
      if (toFocus) toFocus.focus({preventScroll:true});
      return;
    }
    const toggle = event.target.closest('button[data-round]');
    if (!toggle) return;
    const round = Number(toggle.dataset.round);
    const station = (seasons.get(activeYear)||[]).find(s=>s.round===round);
    if (!station) return;
    expandedRound = expandedRound===round ? null : round;
    activePhase = station.phases.qualifying ? 'qualifying' : 'tandem';
    renderStations();
    const toFocus = stationHost.querySelector(`.cal-station-toggle[data-round="${round}"]`);
    if (toFocus) toFocus.focus({preventScroll:true});
  });

  renderYears();
  renderStations();

  /* ---------------- Embedded Official Qualifying Standings ---------------- */
  const qualCore = window.CSDCQualifying;
  const isQualDemo = (() => {
    try { return new URLSearchParams(window.location.search).get('demo') === '1'; } catch (_) { return false; }
  })();
  let publishedQualEvents = [];
  const qualResultsCache = new Map();
  let qualAdapter = null;

  function qEl(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function matchPublishedEvent(station) {
    if (!publishedQualEvents.length) return null;
    const roundKey = `${station.year} ROUND ${station.round}`;
    const qItem = station.phases.qualifying;
    const qDate = qItem && qItem.date ? String(qItem.date).replace(/\./g, '-') : '';
    const venue = qItem ? extractVenue(qItem) : station.name;
    return publishedQualEvents.find(ev => {
      if (ev.round_label && String(ev.round_label).toUpperCase() === roundKey) return true;
      const evTitle = String(ev.event_title || '');
      if (venue && evTitle && (evTitle.includes(venue) || venue.includes(evTitle))) return true;
      if (qDate && ev.event_date && String(ev.event_date).slice(0, 10) === qDate) return true;
      return false;
    }) || null;
  }

  function renderDemoBannerIfNeeded() {
    if (!isQualDemo || document.getElementById('sched-qual-demo-banner')) return;
    const calWrap = root.querySelector('.wrap');
    if (!calWrap) return;
    const banner = qEl('div', 'qual-demo-banner');
    banner.id = 'sched-qual-demo-banner';
    const info = qEl('div', 'qual-demo-info');
    const title = qEl('div');
    title.append(qEl('strong', '', '排位打分演示预览（赛程页联动）'), document.createTextNode(' · 展开 2026 第五站「排位赛」即可查看发布状态'));
    info.append(title, qEl('span', '', '当总控台完成锁分并点击「正式发布」后，此处将自动展示官方排位榜。'));
    const actions = qEl('div', 'qual-demo-actions');
    const jLink = qEl('a', 'qual-demo-pill', '裁判打分台 ↗');
    jLink.href = 'judge.html?demo=1';
    const aLink = qEl('a', 'qual-demo-pill', '排位总控台 ↗');
    aLink.href = 'admin.html?demo=1&tab=qualifying';
    actions.append(jLink, aLink);
    banner.append(info, actions);
    const toolbar = calWrap.querySelector('.cal-toolbar');
    if (toolbar) toolbar.before(banner);
    else calWrap.prepend(banner);
  }

  function buildQualifyingTableBox(payload, isPendingDemo) {
    const box = qEl('section', 'cal-qual-results');
    const head = qEl('div', 'cal-qual-head');
    head.append(qEl('h4', '', '官方排位赛成绩 / QUALIFYING STANDINGS'));
    if (isPendingDemo) {
      head.append(qEl('span', 'qual-status-pill is-warn', '演示中：尚未发布'));
      box.append(head, qEl('p', 'cal-qual-meta', '演示提示：前往「排位总控台」补齐打分 → 锁定打分 → 点击「确认核对无误并正式发布」后，刷新本页即可在此查看正式排位榜。'));
      return box;
    }
    const rows = Array.isArray(payload?.rows) ? payload.rows : [];
    const sess = payload?.session || {};
    const runCount = Math.max(1, Math.min(4, Number(sess.run_count) || 2));
    head.append(qEl('span', 'qual-status-pill is-published', `已正式发布 · v${sess.published_version || 1}`));
    box.append(head);

    const wrap = qEl('div', 'qual-table-wrap');
    const table = qEl('table', 'qual-table');
    const thead = qEl('thead');
    const hr = qEl('tr');
    const cols = ['名次', '车号', '车手', '车型'];
    for (let i = 1; i <= runCount; i++) cols.push(`Run ${i} 均分`);
    cols.push('最高均分', '晋级状态');
    for (const col of cols) hr.append(qEl('th', '', col));
    thead.append(hr);

    const tbody = qEl('tbody');
    rows.forEach((row, idx) => {
      const cutLine = (idx + 1) === Number(sess.cut_size) && idx + 1 < rows.length;
      const tr = qEl('tr', cutLine ? 'is-cut-line' : '');
      tr.append(
        qEl('td', '', `#${row.rank}`),
        qEl('td', '', row.driver_number ? `#${row.driver_number}` : '—'),
        qEl('td', '', row.display_name || '—'),
        qEl('td', '', row.car_model || '—')
      );
      const summaries = Array.isArray(row.run_summaries) ? row.run_summaries : [];
      for (let i = 1; i <= runCount; i++) {
        const hit = summaries.find(item => Number(item.run_number) === i);
        tr.append(qEl('td', '', hit ? Number(hit.average).toFixed(2) : '—'));
      }
      tr.append(
        qEl('td', '', row.best_score != null ? Number(row.best_score).toFixed(2) : '—'),
        qEl('td', '', row.qualified_for_tandem ? '晋级追走' : '未晋级')
      );
      tbody.append(tr);
    });
    table.append(thead, tbody);
    wrap.append(table);
    box.append(wrap);
    return box;
  }

  async function injectQualifyingForOpenStation() {
    if (!qualCore || !qualAdapter || expandedRound == null || activePhase !== 'qualifying') return;
    const station = (seasons.get(activeYear) || []).find(s => s.round === expandedRound);
    if (!station) return;
    const panel = document.getElementById(`cal-panel-${station.year}-${station.round}`);
    const content = panel && panel.querySelector('.cal-phase-content');
    if (!content) return;
    content.querySelector('.cal-qual-results')?.remove();

    const matched = matchPublishedEvent(station);
    if (!matched) {
      if (isQualDemo && station.year === 2026 && station.round === 5) {
        content.append(buildQualifyingTableBox(null, true));
      }
      return;
    }

    try {
      let data = qualResultsCache.get(matched.event_id);
      if (!data) {
        data = await qualAdapter.getPublicResults(matched.event_id);
        qualResultsCache.set(matched.event_id, data);
      }
      if (!content.isConnected || !data?.published) return;
      content.querySelector('.cal-qual-results')?.remove();
      content.append(buildQualifyingTableBox(data, false));
    } catch (_) {
      /* fail silently on public schedule page */
    }
  }

  const origRenderStations = renderStations;
  renderStations = function () {
    origRenderStations();
    injectQualifyingForOpenStation();
  };

  // Re-wire listener hook cleanly via MutationObserver on stationHost so existing event handlers stay untouched
  const qualObserver = new MutationObserver(() => {
    if (expandedRound != null && activePhase === 'qualifying') {
      const panel = document.getElementById(`cal-panel-${activeYear}-${expandedRound}`);
      if (panel && !panel.querySelector('.cal-qual-results')) {
        injectQualifyingForOpenStation();
      }
    }
  });
  qualObserver.observe(stationHost, { childList: true });

  (async () => {
    if (!qualCore) return;
    if (isQualDemo) {
      qualAdapter = qualCore.createAdapter({ demo: true });
      renderDemoBannerIfNeeded();
      try {
        publishedQualEvents = await qualAdapter.listPublishedEvents();
      } catch (_) { publishedQualEvents = []; }
      activeYear = 2026;
      expandedRound = 5;
      activePhase = 'qualifying';
      origRenderStations();
      await injectQualifyingForOpenStation();
      return;
    }
    const client = window.getCSDCSupabaseClient?.() || window.CSDCAuth?.client || null;
    if (!client) return;
    qualAdapter = qualCore.createAdapter({ demo: false, client });
    try {
      const list = await qualAdapter.listPublishedEvents();
      if (Array.isArray(list)) {
        publishedQualEvents = list;
        injectQualifyingForOpenStation();
      }
    } catch (_) {
      /* qualifying SQL optional until deployed */
    }
  })();
})();
