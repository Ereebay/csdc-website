/* CSDC Public Pages & Homepage Hydration (uses js/data.js) */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  document.querySelectorAll('.year').forEach(el => {
    el.textContent = String(new Date().getFullYear());
  });

  const driverList = typeof drivers !== 'undefined' && Array.isArray(drivers) ? drivers : [];
  const scheduleListData = typeof schedule !== 'undefined' && Array.isArray(schedule) ? schedule : [];
  const newsListData = typeof news !== 'undefined' && Array.isArray(news) ? news : [];
  const sponsorListData = typeof sponsors !== 'undefined' && Array.isArray(sponsors) ? sponsors : [];
  const podiumGalleryData = typeof podiumGallery !== 'undefined' && Array.isArray(podiumGallery) ? podiumGallery : [];
  const config = typeof scheduleConfig !== 'undefined' && scheduleConfig ? scheduleConfig : { currentSeason: 2026 };

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nf = new Intl.NumberFormat('en-US');

  function attachCardTilt(el, maxDeg = 6) {
    if (!el || reducedMotion || (window.matchMedia && !window.matchMedia('(hover: hover)').matches)) return;
    el.addEventListener('pointermove', ev => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (ev.clientX - rect.left) / rect.width - 0.5;
      const py = (ev.clientY - rect.top) / rect.height - 0.5;
      el.style.setProperty('--rx', (-py * maxDeg).toFixed(2) + 'deg');
      el.style.setProperty('--ry', (px * maxDeg).toFixed(2) + 'deg');
      el.style.setProperty('--mx', (ev.clientX - rect.left).toFixed(1) + 'px');
      el.style.setProperty('--my', (ev.clientY - rect.top).toFixed(1) + 'px');
    });
    el.addEventListener('pointerleave', () => {
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
    });
  }

  function animateFigure(el, targetValue, suffix = '') {
    if (!el) return;
    const value = Number(targetValue) || 0;
    if (reducedMotion) {
      el.textContent = `${nf.format(value)}${suffix}`;
      return;
    }
    const start = performance.now();
    const dur = 520;
    const step = now => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = `${nf.format(Math.round(eased * value))}${suffix}`;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function moveSlidingIndicator(container, activeEl, selector, varPrefix) {
    if (!container || !activeEl) return;
    const ind = container.querySelector(selector);
    if (!ind) return;
    const x = activeEl.offsetLeft;
    const sx = activeEl.offsetWidth / 100;
    ind.style.setProperty(`--${varPrefix}-x`, x.toFixed(1) + 'px');
    ind.style.setProperty(`--${varPrefix}-sx`, sx.toFixed(4));
  }

  const cleanDriverName = raw => {
    const base = String(raw || '').replace(/\s*#\S+$/, '').trim();
    return base || String(raw || '').trim();
  };

  const driverCard = driver => `
    <article class="driver-card">
      <span class="driver-12-slash" aria-hidden="true"></span>
      <span class="driver-number">#${escapeHTML(driver.number || '—')}</span>
      <div class="driver-info">
        <p class="card-kicker">${escapeHTML(driver.team || '个人车手')}</p>
        <h3>${escapeHTML(cleanDriverName(driver.name))}</h3>
      </div>
      ${driver.car ? `<p class="driver-car">${escapeHTML(driver.car)}</p>` : ''}
    </article>`;

  const newsCard = item => `
    <article class="news-card ${item.pinned ? 'news-pinned' : ''}">
      <div class="news-card-top">
        <span class="pill">${escapeHTML(item.type)}</span>
        ${item.pinned ? '<span class="pinned-label">置顶</span>' : ''}
      </div>
      <p class="news-date">${escapeHTML(item.date)}</p>
      <h3>${escapeHTML(item.title)}</h3>
      <p class="news-summary">${escapeHTML(item.summary)}</p>
    </article>`;

  /* ---------------- 1. Homepage Hero & Counters ---------------- */
  const heroNotice = document.getElementById('hero-notice');
  const heroLead = document.getElementById('hero-lead');
  const nextRoundBox = document.getElementById('home-next-round');
  const driverCountEl = document.getElementById('driver-count');
  const seasonYear = Number(config.currentSeason) || 2026;

  if (driverCountEl) {
    driverCountEl.textContent = `${driverList.length} 位`;
  }

  function parseRoundEntries() {
    const map = new Map();
    for (const item of scheduleListData) {
      const m = /^\s*(\d{4})\s+ROUND\s+(\d+)\s*$/i.exec(String(item.round || ''));
      if (!m || Number(m[1]) !== seasonYear) continue;
      const r = Number(m[2]);
      if (!map.has(r)) {
        map.set(r, {
          round: r,
          venue: String(item.title || '').replace(/(?:排位赛|追走赛)\s*$/, '').trim() || '赛站待公布',
          qualifying: null,
          tandem: null,
          status: item.status || '待公布',
          statusType: item.statusType || 'upcoming'
        });
      }
      const entry = map.get(r);
      if (item.format === '排位赛') entry.qualifying = item;
      else if (item.format === '追走赛') entry.tandem = item;
      if (item.statusType === 'ongoing' || item.statusType === 'upcoming') {
        entry.status = item.status;
        entry.statusType = item.statusType;
      }
    }
    return [...map.values()].sort((a, b) => a.round - b.round);
  }

  const seasonRounds = parseRoundEntries();
  const featuredRound = seasonRounds.find(r => r.statusType === 'ongoing' || r.statusType === 'upcoming')
    || seasonRounds[seasonRounds.length - 1]
    || null;

  if (heroNotice && featuredRound) {
    const qDate = (featuredRound.qualifying?.date || featuredRound.tandem?.date || '').replace(/^\d{4}\./, '').replace('.', ' 月 ') + ' 日';
    heroNotice.textContent = `${seasonYear} 赛季 · 第 ${featuredRound.round} 站 ${qDate}${featuredRound.status === '即将开始' ? '开赛' : ' · ' + featuredRound.status}`;
  }

  if (heroLead && driverList.length) {
    heroLead.textContent = `始于 2022 年的中国 Assetto Corsa 社区漂移联赛。现役 ${driverList.length} 位认证车手，实行单车排位与双车追走赛制。`;
  }

  if (nextRoundBox && featuredRound) {
    const qShort = featuredRound.qualifying?.date ? featuredRound.qualifying.date.replace(/^\d{4}\./, '') : '';
    const tShort = featuredRound.tandem?.date ? featuredRound.tandem.date.replace(/^\d{4}\./, '') : '';
    const scheduleParts = [qShort ? `${qShort} 排位` : '', tShort ? `${tShort} 追走` : ''].filter(Boolean).join(' / ');
    nextRoundBox.innerHTML = `<small>${featuredRound.status === '即将开始' ? '下一站' : '焦点分站'} · 第 ${featuredRound.round} 站（${featuredRound.status}）</small><strong>${escapeHTML(featuredRound.venue)}${scheduleParts ? ' · ' + escapeHTML(scheduleParts) : ''}</strong>`;
  }

  /* ---------------- 2. Homepage Screen 2 Schedule Ledger + Inline Phase Toggle ---------------- */
  const homeSchedule = document.getElementById('home-schedule');
  if (homeSchedule) {
    const subtitleEl = document.getElementById('home-schedule-subtitle');
    if (subtitleEl) {
      subtitleEl.textContent = `全年 ${seasonRounds.length} 站，排位与追走分日进行。`;
    }

    if (seasonRounds.length) {
      homeSchedule.innerHTML = seasonRounds.map(st => {
        const isFeatured = featuredRound && st.round === featuredRound.round && st.qualifying && st.tandem;
        const qDate = st.qualifying?.date ? st.qualifying.date.replace(/^\d{4}\./, '') : '待定';
        const tDate = st.tandem?.date ? st.tandem.date.replace(/^\d{4}\./, '') : '待定';
        const stateCls = st.statusType === 'upcoming' ? ' is-upcoming' : st.statusType === 'ongoing' ? ' is-ongoing' : '';
        if (isFeatured) {
          return `
            <div class="ts-row">
              <span class="ts-row-round">ROUND ${st.round}</span>
              <span class="ts-row-title">
                <span>${escapeHTML(st.venue)}</span>
                <span class="r5-phase-switch" role="group" aria-label="第 ${st.round} 站赛段切换">
                  <span class="phase-indicator" aria-hidden="true"></span>
                  <button class="phase-tab" type="button" data-phase="qual" aria-pressed="true">排位赛</button>
                  <button class="phase-tab" type="button" data-phase="tandem" aria-pressed="false">追走赛</button>
                </span>
              </span>
              <span class="ts-row-date" id="r5-phase-detail">${escapeHTML(st.qualifying.date)} · 单车走线评分</span>
              <span class="ts-row-state${stateCls}">${escapeHTML(st.status)}</span>
            </div>`;
        }
        return `
          <div class="ts-row">
            <span class="ts-row-round">ROUND ${st.round}</span>
            <span class="ts-row-title">${escapeHTML(st.venue)}</span>
            <span class="ts-row-date">排位 ${escapeHTML(qDate)} · 追走 ${escapeHTML(tDate)}</span>
            <span class="ts-row-state${stateCls}">${escapeHTML(st.status)}</span>
          </div>`;
      }).join('');

      const phaseDetail = document.getElementById('r5-phase-detail');
      const phaseSwitch = homeSchedule.querySelector('.r5-phase-switch');
      const phaseButtons = Array.from(homeSchedule.querySelectorAll('.phase-tab[data-phase]'));
      const syncPhaseIndicator = btn => {
        if (!phaseSwitch || !btn) return;
        const ind = phaseSwitch.querySelector('.phase-indicator');
        if (!ind) return;
        ind.style.setProperty('--px', btn.offsetLeft.toFixed(1) + 'px');
        ind.style.setProperty('--psx', (btn.offsetWidth / 100).toFixed(4));
      };
      if (featuredRound && phaseDetail && phaseButtons.length) {
        syncPhaseIndicator(phaseButtons.find(b => b.getAttribute('aria-pressed') === 'true') || phaseButtons[0]);
        window.addEventListener('resize', () => {
          syncPhaseIndicator(phaseButtons.find(b => b.getAttribute('aria-pressed') === 'true') || phaseButtons[0]);
        });
        phaseButtons.forEach(btn => btn.addEventListener('click', () => {
          const isTandem = btn.dataset.phase === 'tandem';
          phaseButtons.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
          syncPhaseIndicator(btn);
          const chosen = isTandem ? featuredRound.tandem : featuredRound.qualifying;
          phaseDetail.classList.remove('is-swapping');
          void phaseDetail.offsetWidth;
          phaseDetail.textContent = isTandem
            ? `${chosen.date} · 双车 Lead/Chase 淘汰对抗`
            : `${chosen.date} · 单车走线评分`;
          phaseDetail.classList.add('is-swapping');
        }));
      }
    }
  }

  /* ---------------- 2.2 Homepage S3 Podium Showcase Gallery & Lightbox ---------------- */
  const homePodiumGallery = document.getElementById('home-podium-gallery');
  const homePodiumShowcase = document.getElementById('home-podium-showcase');
  if (homePodiumGallery) {
    if (!podiumGalleryData.length) {
      if (homePodiumShowcase) homePodiumShowcase.hidden = true;
    } else {
      homePodiumGallery.textContent = '';
      const lightbox = document.getElementById('podium-lightbox');
      const lbImg = document.getElementById('podium-lightbox-img');
      const lbRound = document.getElementById('podium-lightbox-round');
      const lbTitle = document.getElementById('podium-lightbox-title');
      const lbCaption = document.getElementById('podium-lightbox-caption');
      const lbCounter = document.getElementById('podium-lightbox-counter');
      const lbPrev = document.getElementById('podium-lightbox-prev');
      const lbNext = document.getElementById('podium-lightbox-next');
      const lbClose = document.getElementById('podium-lightbox-close');
      let activeIndex = 0;
      let lastTrigger = null;

      const renderLightbox = idx => {
        if (!lightbox || !lbImg || !podiumGalleryData.length) return;
        activeIndex = (idx + podiumGalleryData.length) % podiumGalleryData.length;
        const item = podiumGalleryData[activeIndex];
        lbImg.src = item.image;
        lbImg.alt = item.alt || `${item.round} ${item.station}`;
        if (lbRound) lbRound.textContent = item.round || '';
        if (lbTitle) lbTitle.textContent = item.station || '';
        if (lbCaption) lbCaption.textContent = [item.subtitle, item.date].filter(Boolean).join(' · ');
        if (lbCounter) lbCounter.textContent = `${activeIndex + 1} / ${podiumGalleryData.length}`;
      };

      const openLightbox = (idx, triggerEl) => {
        if (!lightbox) return;
        lastTrigger = triggerEl || null;
        renderLightbox(idx);
        lightbox.hidden = false;
        document.body.style.overflow = 'hidden';
        if (lbClose) lbClose.focus();
      };

      const closeLightbox = () => {
        if (!lightbox || lightbox.hidden) return;
        lightbox.hidden = true;
        document.body.style.overflow = '';
        if (lastTrigger && typeof lastTrigger.focus === 'function') lastTrigger.focus();
      };

      podiumGalleryData.forEach((item, idx) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'podium-gallery-card';
        card.setAttribute('aria-label', `放大查看 ${item.round} ${item.station} 官方领奖台合影`);

        const frame = document.createElement('div');
        frame.className = 'podium-gallery-media';

        const img = document.createElement('img');
        img.src = item.image;
        img.alt = item.alt || `${item.round} ${item.station}`;
        img.width = 1280;
        img.height = 720;
        img.loading = 'lazy';
        img.decoding = 'async';

        frame.append(img);

        const meta = document.createElement('div');
        meta.className = 'podium-gallery-meta';

        const top = document.createElement('div');
        top.className = 'podium-gallery-meta-top';
        const roundEl = document.createElement('span');
        roundEl.className = 'podium-gallery-round';
        roundEl.textContent = item.round || '';
        const dateEl = document.createElement('span');
        dateEl.className = 'podium-gallery-date';
        dateEl.textContent = item.date || '';
        top.append(roundEl, dateEl);

        const titleEl = document.createElement('strong');
        titleEl.className = 'podium-gallery-station';
        titleEl.textContent = item.station || '';

        const bottom = document.createElement('div');
        bottom.className = 'podium-gallery-meta-bottom';
        const subEl = document.createElement('span');
        subEl.className = 'podium-gallery-sub';
        subEl.textContent = item.subtitle || '';
        const zoomEl = document.createElement('span');
        zoomEl.className = 'podium-gallery-zoom';
        zoomEl.setAttribute('aria-hidden', 'true');
        zoomEl.textContent = '查看大图 ↗';
        bottom.append(subEl, zoomEl);

        meta.append(top, titleEl, bottom);
        card.append(frame, meta);

        card.addEventListener('click', () => openLightbox(idx, card));
        homePodiumGallery.appendChild(card);
      });

      if (lightbox) {
        lightbox.querySelectorAll('[data-lightbox-close]').forEach(el => {
          el.addEventListener('click', closeLightbox);
        });
        if (lbClose) lbClose.addEventListener('click', closeLightbox);
        if (lbPrev) lbPrev.addEventListener('click', () => renderLightbox(activeIndex - 1));
        if (lbNext) lbNext.addEventListener('click', () => renderLightbox(activeIndex + 1));
        document.addEventListener('keydown', ev => {
          if (lightbox.hidden) return;
          if (ev.key === 'Escape') closeLightbox();
          else if (ev.key === 'ArrowLeft') renderLightbox(activeIndex - 1);
          else if (ev.key === 'ArrowRight') renderLightbox(activeIndex + 1);
        });
      }
    }
  }

  /* ---------------- 2.5 Homepage Annual Championship TOP 10 ---------------- */
  const homeTop10Tabs = document.getElementById('home-top10-tabs');
  const homeTop10Podium = document.getElementById('home-top10-podium');
  const homeTop10List = document.getElementById('home-top10-list');
  const homeTop10Note = document.getElementById('home-top10-note');
  if (homeTop10Tabs && homeTop10Podium && homeTop10List && Array.isArray(window.CSDCTop10Data)) {
    const top10Seasons = window.CSDCTop10Data;
    const tabs = Array.from(homeTop10Tabs.querySelectorAll('.tab-btn[data-year]'));
    const podiumTitles = { 1: '年度总冠军 CHAMPION', 2: '年度亚军 RUNNER-UP', 3: '年度季军 THIRD PLACE' };

    const renderHomeTop10 = yearNum => {
      const season = top10Seasons.find(s => Number(s.year) === Number(yearNum)) || top10Seasons[0];
      if (!season || !Array.isArray(season.drivers)) return;
      const sorted = [...season.drivers].sort((a, b) => a.rank - b.rank).slice(0, 10);
      const topScore = Math.max(1, ...sorted.map(d => Number(d.points) || 0));

      if (homeTop10Note) {
        homeTop10Note.textContent = `${season.year} 赛季官方积分终榜 · 点击完整榜单查看设备配置档案`;
      }

      homeTop10Podium.textContent = '';
      [sorted[1], sorted[0], sorted[2]].filter(Boolean).forEach(d => {
        const card = document.createElement('article');
        card.className = `podium-card${d.rank === 1 ? ' podium-card--first' : ''}`;

        const head = document.createElement('div');
        head.className = 'podium-head';
        const rank = document.createElement('span');
        rank.className = 'podium-rank';
        rank.textContent = String(d.rank).padStart(2, '0');
        const tag = document.createElement('span');
        tag.className = 'podium-tag';
        tag.textContent = podiumTitles[d.rank] || `TOP ${d.rank}`;
        head.append(rank, tag);

        const name = document.createElement('strong');
        name.className = 'podium-name';
        name.textContent = d.name;

        const pts = document.createElement('span');
        pts.className = 'podium-pts';
        animateFigure(pts, d.points, ' 分');

        card.append(head, name, pts);
        attachCardTilt(card, 6);
        homeTop10Podium.appendChild(card);
      });

      homeTop10List.textContent = '';
      sorted.slice(3).forEach((d, idx) => {
        const row = document.createElement('a');
        row.className = 'top10-row';
        row.href = `top10.html`;

        const rk = document.createElement('span');
        rk.className = 'top10-row-rank';
        rk.textContent = String(d.rank).padStart(2, '0');

        const nm = document.createElement('span');
        nm.className = 'top10-row-name';
        nm.textContent = d.name;

        const bar = document.createElement('div');
        bar.className = 'score-bar';
        const fill = document.createElement('div');
        fill.className = 'score-bar-fill';
        const ratio = Math.max(0.08, (Number(d.points) || 0) / topScore);
        fill.style.setProperty('--ratio', reducedMotion ? ratio.toFixed(4) : '0');
        bar.appendChild(fill);
        if (!reducedMotion) {
          requestAnimationFrame(() => {
            setTimeout(() => fill.style.setProperty('--ratio', ratio.toFixed(4)), idx * 45);
          });
        }

        const pts = document.createElement('span');
        pts.className = 'top10-row-pts';
        pts.textContent = `${nf.format(Number(d.points) || 0)} 分`;

        row.append(rk, nm, bar, pts);
        homeTop10List.appendChild(row);
      });
    };

    tabs.forEach(btn => {
      btn.addEventListener('click', () => {
        tabs.forEach(b => b.setAttribute('aria-selected', String(b === btn)));
        moveSlidingIndicator(homeTop10Tabs, btn, '.tab-indicator', 'ind');
        renderHomeTop10(Number(btn.dataset.year));
      });
    });

    const initialTab = tabs.find(b => b.getAttribute('aria-selected') === 'true') || tabs[0];
    moveSlidingIndicator(homeTop10Tabs, initialTab, '.tab-indicator', 'ind');
    renderHomeTop10(Number(initialTab?.dataset.year || 2025));
    window.addEventListener('resize', () => {
      const currentTab = tabs.find(b => b.getAttribute('aria-selected') === 'true') || tabs[0];
      moveSlidingIndicator(homeTop10Tabs, currentTab, '.tab-indicator', 'ind');
    });
  }

  /* ---------------- 3. Homepage Screen 4 Onboarding & Participation Workflow ---------------- */
  const chaptersHost = document.getElementById('home-chapters');
  if (chaptersHost) {
    const stepData = [
      {
        k: '步骤 01 · 注册入籍',
        title: '注册账号与车手资格',
        lead: '先注册你的 CSDC 官网账号并完成邮箱验证，随后由赛会审核开启正式车手资格。',
        href: 'register.html',
        action: '立即注册账号',
        secondary: { text: '已有账号？查看个人中心', href: 'account.html' },
        rows: [
          ['如何完成', '使用常用邮箱注册并点击验证邮件激活，提交后等待赛会管理员审核。'],
          ['资格区分', '官网账号审核通过即可登录使用；正式参赛车手资格由赛会单独核实授予。'],
          ['进度查询', '随时在「个人中心」查看审核状态，如需补充资料可按原因修改后重新提交。']
        ]
      },
      {
        k: '步骤 02 · 赛季车号',
        title: '选定赛季专属车号',
        lead: '获得正式车手资格后，可在个人中心申领你的本赛季专属比赛号码。',
        href: 'account.html',
        action: '前往个人中心选号',
        rows: [
          ['号码规则', '支持 1–4 位数字（可带前导零，如 007），审核锁定后本赛季内不可更改。'],
          ['老车手优先', '上赛季参赛车手享有原号码优先保留权，新号码按申请顺序人工确认。'],
          ['入籍核验', '首次入籍车手需按赛会指引完成会费核验，老车手新赛季续选无需重复缴费。']
        ]
      },
      {
        k: '步骤 03 · 分站报名',
        title: '报名即将开赛的分站',
        lead: '每站比赛开赛前会在分站报名页开放通道，确认出战即可锁定参赛席位。',
        href: 'registration.html',
        action: '查看开放中的分站',
        rows: [
          ['报名条件', '官网账号与正式车手资格均已审核通过后，即可在线提交分站申请。'],
          ['开放周期', '请在各分站公布的报名起止时间内完成提交，截止后通道将自动关闭。'],
          ['通过之后', '管理员批准报名后，你将正式进入该站出战名单并自动解锁该站车检入口。']
        ]
      },
      {
        k: '步骤 04 · 车辆核验',
        title: '提交车辆数据与车检',
        lead: '每场分站均需单独申报车辆参数，确保所有参赛车辆物理合规、公平竞技。',
        href: 'inspection.html',
        action: '前往车辆数据申报',
        rows: [
          ['在线填报', '填写本场车型、车辆文件夹名及 AERO、Drivetrains、Engines、Fuel Placement、Physics 五项参数。'],
          ['发送车包', '网站不接收车辆压缩包，请按车检页公示的 QQ / 微信发给指定车检员并备注昵称与车号。'],
          ['审核与重提', '审核期间资料暂时锁定；若车检未通过，可直接查看退回原因修改后重提。']
        ]
      }
    ];

    const buttons = Array.from(chaptersHost.querySelectorAll('.ts-chapter-btn[data-step]'));
    const stepPanel = chaptersHost.querySelector('.ts-pinned-panel');
    const stepProgress = document.getElementById('step-progress-fill');
    const stepK = document.getElementById('step-k');
    const stepTitle = document.getElementById('step-title');
    const stepLead = document.getElementById('step-lead');
    const stepDl = document.getElementById('step-dl');
    const stepAction = document.getElementById('step-action');
    const stepSecondary = document.getElementById('step-secondary');

    function activateStep(index, animate = true) {
      const item = stepData[index];
      if (!item || !stepK || !stepTitle || !stepDl) return;
      buttons.forEach((b, i) => b.setAttribute('aria-selected', String(i === index)));
      if (stepProgress) {
        stepProgress.style.setProperty('--step-p', ((index + 1) / stepData.length).toFixed(4));
      }
      if (stepPanel && animate) {
        stepPanel.classList.remove('is-switching');
        void stepPanel.offsetWidth;
        stepPanel.classList.add('is-switching');
      }
      stepK.textContent = item.k;
      stepTitle.textContent = item.title;
      if (stepLead) stepLead.textContent = item.lead;
      stepDl.replaceChildren();
      for (const [k, v] of item.rows) {
        const row = document.createElement('div');
        row.className = 'ts-spec-item';
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        row.append(dt, dd);
        stepDl.appendChild(row);
      }
      if (stepSecondary) {
        if (item.secondary) {
          stepSecondary.hidden = false;
          stepSecondary.href = item.secondary.href;
          stepSecondary.textContent = item.secondary.text;
        } else {
          stepSecondary.hidden = true;
        }
      }
      if (stepAction) {
        stepAction.href = item.href;
        stepAction.firstChild.textContent = item.action + ' ';
      }
    }

    activateStep(0, false);

    buttons.forEach((btn, idx) => {
      btn.addEventListener('click', () => activateStep(idx, true));
      btn.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          const next = (idx + 1) % buttons.length;
          buttons[next].focus();
          activateStep(next, true);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const prev = (idx - 1 + buttons.length) % buttons.length;
          buttons[prev].focus();
          activateStep(prev, true);
        }
      });
    });
  }

  /* ---------------- 4. Homepage Screen 4 News (Asymmetric) & Drivers ---------------- */
  const homeNews = document.getElementById('home-news');
  if (homeNews && newsListData.length) {
    const sorted = [...newsListData].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
    const lead = sorted[0];
    const side = sorted.slice(1, 3);
    homeNews.innerHTML = `
      <article class="news-lead-card">
        <div>
          <div class="news-lead-meta">
            ${lead.pinned ? '<span class="news-pin-tag">置顶公告</span>' : `<span class="pill">${escapeHTML(lead.type)}</span>`}
            <span>${escapeHTML(lead.date)}</span>
          </div>
          <h3>${escapeHTML(lead.title)}</h3>
          <p>${escapeHTML(lead.summary)}</p>
        </div>
        <a class="text-link" href="news.html" style="align-self:flex-start">
          查看全部公告
          <svg class="m-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>
        </a>
      </article>
      <div class="news-side-rows">
        ${side.map(item => `
          <article class="news-side-item">
            <small>${escapeHTML(item.type)} · ${escapeHTML(item.date)}</small>
            <strong>${escapeHTML(item.title)}</strong>
            <p>${escapeHTML(item.summary)}</p>
          </article>
        `).join('')}
      </div>`;
  }

  const homeDrivers = document.getElementById('home-drivers');
  const homeDriversCaption = document.getElementById('home-drivers-caption');
  const homeDriversShuffleBtn = document.getElementById('home-drivers-shuffle');
  if (homeDrivers && driverList.length) {
    const renderHomeDrivers = (animated = false) => {
      const shuffledDrivers = [...driverList];
      for (let i = shuffledDrivers.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffledDrivers[i], shuffledDrivers[j]] = [shuffledDrivers[j], shuffledDrivers[i]];
      }
      homeDrivers.innerHTML = shuffledDrivers.slice(0, 4).map(driverCard).join('');
      const cards = homeDrivers.querySelectorAll('.driver-card');
      cards.forEach((card, idx) => {
        attachCardTilt(card, 6);
        if (animated && !reducedMotion) {
          card.style.animationDelay = `${idx * 50}ms`;
          card.classList.add('is-shuffling');
        }
      });
      if (homeDriversCaption) {
        homeDriversCaption.textContent = `现役 ${driverList.length} 位认证车手 · 随机展示 4 位`;
      }
    };
    renderHomeDrivers(false);
    if (homeDriversShuffleBtn) {
      homeDriversShuffleBtn.addEventListener('click', () => renderHomeDrivers(true));
    }
  }

  /* ---------------- 5. Full Drivers Roster (drivers.html) ---------------- */
  const allDrivers = document.getElementById('drivers-list');
  if (allDrivers) {
    const driverCollator = new Intl.Collator('zh-CN-u-co-pinyin', {
      numeric: true,
      sensitivity: 'base'
    });
    const sortedDrivers = [...driverList].sort((a, b) =>
      driverCollator.compare(String(a.name || '').trim(), String(b.name || '').trim())
    );
    allDrivers.innerHTML = sortedDrivers.map(driverCard).join('');
    const totalElement = document.getElementById('drivers-total');
    if (totalElement) totalElement.textContent = `${driverList.length} 位车手`;
  }

  /* ---------------- 6. Full News & Sponsors ---------------- */
  const allNews = document.getElementById('news-list');
  if (allNews) {
    allNews.innerHTML = newsListData.map(newsCard).join('');
  }

  const sponsorCard = item => `
    <article class="sponsor-card">
      <div class="sponsor-logo-wrap">${item.logo ? `<img class="sponsor-logo" src="${escapeHTML(item.logo)}" alt="${escapeHTML(item.name)} Logo" loading="lazy">` : `<span class="sponsor-logo-placeholder">${escapeHTML((item.name || 'CSDC').slice(0, 2))}</span>`}</div>
      <div class="sponsor-info">
        <span class="sponsor-level">${escapeHTML(item.level || '官方合作伙伴')}</span>
        <h3>${escapeHTML(item.name)}</h3>
        ${item.description ? `<p>${escapeHTML(item.description)}</p>` : ''}
        ${item.url ? `<a class="text-link" href="${escapeHTML(item.url)}" target="_blank" rel="noopener noreferrer">访问品牌网站 <span>↗</span></a>` : ''}
      </div>
    </article>`;

  const homeSponsorsTrack = document.getElementById('home-sponsors-track');
  const homeSponsorsMarquee = document.getElementById('home-sponsors-marquee');
  const homeSponsorsPauseBtn = document.getElementById('home-sponsors-pause');
  if (homeSponsorsTrack) {
    if (sponsorListData.length > 0) {
      homeSponsorsTrack.textContent = '';
      [...sponsorListData, ...sponsorListData].forEach(s => {
        const item = document.createElement('a');
        item.className = 'sponsor-marquee-item';
        item.href = 'sponsors.html';

        const plate = document.createElement('div');
        plate.className = 'sponsor-marquee-plate';
        if (s.logo) {
          const img = document.createElement('img');
          img.src = s.logo;
          img.alt = `${s.name} Logo`;
          plate.appendChild(img);
        }

        const name = document.createElement('span');
        name.className = 'sponsor-marquee-name';
        name.textContent = s.name;

        const level = document.createElement('span');
        level.className = 'sponsor-marquee-level';
        level.textContent = s.level || '官方合作伙伴';

        item.append(plate, name, level);
        homeSponsorsTrack.appendChild(item);
      });
    }
    if (homeSponsorsPauseBtn && homeSponsorsMarquee) {
      homeSponsorsPauseBtn.addEventListener('click', () => {
        const paused = homeSponsorsMarquee.classList.toggle('is-paused');
        homeSponsorsPauseBtn.setAttribute('aria-pressed', String(paused));
        homeSponsorsPauseBtn.textContent = paused ? '恢复滚动' : '暂停滚动';
      });
    }
  }

  const allSponsors = document.getElementById('sponsors-list');
  if (allSponsors) {
    allSponsors.innerHTML = sponsorListData.length
      ? sponsorListData.map(sponsorCard).join('')
      : emptyState('合作伙伴即将公布', '官方合作伙伴信息正在整理中，欢迎赛事硬件与场地品牌洽谈合作。', 'empty-state-wide');
    const total = document.getElementById('sponsors-total');
    if (total) total.textContent = `${sponsorListData.length} 家合作伙伴`;
  }

  if (typeof window.CSDCRevealRefresh === 'function') {
    window.CSDCRevealRefresh();
  }
});

function emptyState(title, description, extraClass = '') {
  return `<div class="empty-state ${extraClass}"><span class="empty-state-mark">CSDC</span><h3>${escapeHTML(title)}</h3><p>${escapeHTML(description)}</p></div>`;
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}
