/* ==========================================================================
 * CSDC Qualifying Judge Workbench (judge.html)
 * Pure DOM creation (textContent only, zero unsafe innerHTML).
 * Supports both real Supabase RPC mode and explicit ?demo=1 sandbox mode.
 * ========================================================================== */
(() => {
  'use strict';

  const core = window.CSDCQualifying;
  const $ = id => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showMessage(text, isError = false) {
    const box = $('judge-message');
    if (!box) return;
    box.textContent = text || '';
    box.className = 'auth-message ' + (isError ? 'auth-error' : 'auth-success');
    box.hidden = !text;
  }

  function isDemoMode() {
    try {
      return new URLSearchParams(window.location.search).get('demo') === '1';
    } catch (_) {
      return false;
    }
  }

  let adapter = null;
  let sessions = [];
  let activeEventId = null;
  let sheet = null;
  let selectedEntryId = null;
  let selectedRun = 1;
  let searchQuery = '';
  let onlyPending = false;
  let saving = false;

  // Editable draft form state for the currently selected (entry, run)
  let draftFlag = 'normal';
  let draftCriteria = {};
  let draftTotal = '';
  let draftComment = '';

  function findMyScore(entryId, runNum) {
    if (!sheet) return null;
    return (sheet.scores || []).find(
      s => s.entry_id === entryId && Number(s.run_number) === Number(runNum) && s.judge_user_id === sheet.current_user_id
    ) || null;
  }

  function loadDraftFromScore() {
    if (!sheet || !selectedEntryId) return;
    const existing = findMyScore(selectedEntryId, selectedRun);
    const criteria = core.normalizeCriteria(sheet.session.criteria_schema);
    if (existing) {
      draftFlag = existing.run_flag || 'normal';
      draftCriteria = {};
      for (const c of criteria) {
        const v = existing.criteria_scores ? existing.criteria_scores[c.key] : '';
        draftCriteria[c.key] = v === undefined || v === null ? '' : String(v);
      }
      draftTotal = existing.total_score == null ? '' : String(existing.total_score);
      draftComment = existing.comment || '';
    } else {
      draftFlag = 'normal';
      draftCriteria = {};
      for (const c of criteria) draftCriteria[c.key] = '';
      draftTotal = '';
      draftComment = '';
    }
  }

  function renderDemoBanner() {
    const host = $('judge-demo-bar');
    if (!host) return;
    if (!adapter?.isDemo) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    host.hidden = false;
    const bar = el('div', 'qual-demo-banner');
    const info = el('div', 'qual-demo-info');
    const title = el('div');
    title.append(el('strong', '', '演示沙箱模式（未连接线上数据库）'), document.createTextNode(' · 所有打分仅保存在浏览器本地'));
    info.append(
      title,
      el('span', '', '可一键切换裁判身份体验「盲打 → 提交后解锁他人打分 → 补齐漏打」，或前往总控台锁分发布。')
    );

    const actions = el('div', 'qual-demo-actions');
    const actor = adapter.demoGetActor();
    for (const judge of adapter.demoGetJudges()) {
      const btn = el('button', 'qual-demo-pill' + (judge.id === actor ? ' is-active' : ''),
        `裁判：${judge.display_name}${judge.is_chief ? '（主裁）' : ''}`);
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        adapter.demoSetActor(judge.id);
        await reloadAll(false);
        showMessage(`已切换演示身份为「${judge.display_name}」。`);
      });
      actions.append(btn);
    }

    const adminLink = el('a', 'qual-demo-pill', '前往总控台 ↗');
    adminLink.href = 'admin.html?demo=1&tab=qualifying';
    const schedLink = el('a', 'qual-demo-pill', '公开榜预览 ↗');
    schedLink.href = 'schedule.html?demo=1';
    const resetBtn = el('button', 'qual-demo-pill', '重置演示数据');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', async () => {
      if (!window.confirm('确定重置本地演示数据为初始状态？')) return;
      adapter.resetDemoState();
      await reloadAll(false);
      showMessage('演示数据已恢复初始状态。');
    });

    actions.append(adminLink, schedLink, resetBtn);
    bar.append(info, actions);
    host.replaceChildren(bar);
  }

  function renderUnauthorized(messageText, suggestDemo) {
    $('judge-loading').hidden = true;
    const app = $('judge-app');
    app.hidden = false;
    const box = el('section', 'qual-empty-box');
    box.append(el('h2', '', '暂无法进入裁判打分台'));
    box.append(el('p', '', messageText));
    const actions = el('div', 'qual-action-bar');
    if (suggestDemo) {
      const demoBtn = el('a', 'qual-submit-btn', '进入免数据库演示沙箱');
      demoBtn.href = 'judge.html?demo=1';
      demoBtn.style.textDecoration = 'none';
      demoBtn.style.display = 'inline-flex';
      demoBtn.style.alignItems = 'center';
      actions.append(demoBtn);
    }
    const back = el('a', 'qual-secondary-btn', '返回个人中心');
    back.href = 'account.html';
    back.style.textDecoration = 'none';
    back.style.display = 'inline-flex';
    back.style.alignItems = 'center';
    actions.append(back);
    box.append(actions);
    app.replaceChildren(box);
  }

  function computeDraftPreviewTotal() {
    if (!sheet) return null;
    if (draftFlag !== 'normal') return 0;
    const s = sheet.session;
    if (s.scoring_mode === 'total_only') {
      if (draftTotal === '') return null;
      const n = Number(draftTotal);
      return Number.isFinite(n) ? core.round2(n) : null;
    }
    const criteria = core.normalizeCriteria(s.criteria_schema);
    let hasAny = false;
    let sum = 0;
    for (const c of criteria) {
      const v = draftCriteria[c.key];
      if (v !== '' && v !== undefined && v !== null) {
        const n = Number(v);
        if (Number.isFinite(n)) {
          hasAny = true;
          sum += n;
        }
      }
    }
    return hasAny ? core.round2(sum) : null;
  }

  function updateTotalPreviewDOM() {
    const elTotal = $('judge-live-total');
    if (!elTotal) return;
    const preview = computeDraftPreviewTotal();
    elTotal.textContent = preview === null ? '—' : preview.toFixed(2);
  }

  function stepValue(current, delta, max) {
    const base = current === '' || Number.isNaN(Number(current)) ? 0 : Number(current);
    const next = Math.max(0, Math.min(max, core.round2(base + delta)));
    return String(next);
  }

  function renderWorkbench() {
    const app = $('judge-app');
    if (!sheet) return;
    const s = sheet.session;
    const runCount = Math.max(1, Math.min(4, Number(s.run_count) || 2));
    const entries = sheet.entries || [];
    const activeEntries = entries.filter(e => e.entry_status === 'active' && !e.is_self);
    const expectedSlots = activeEntries.length * runCount;
    const myDoneSlots = (sheet.scores || []).filter(sc => sc.judge_user_id === sheet.current_user_id).length;
    const pct = expectedSlots ? Math.min(100, Math.round((myDoneSlots / expectedSlots) * 100)) : 0;

    if (!selectedEntryId || !entries.some(e => e.id === selectedEntryId)) {
      const firstPending = activeEntries.find(e => {
        for (let r = 1; r <= runCount; r++) {
          if (!findMyScore(e.id, r)) return true;
        }
        return false;
      });
      selectedEntryId = (firstPending || entries[0])?.id || null;
      selectedRun = 1;
      loadDraftFromScore();
    }

    const wrap = el('div');

    // Top bar
    const topbar = el('section', 'qual-topbar');
    const main = el('div', 'qual-topbar-main');
    const titleRow = el('div', 'qual-topbar-title');
    if (sessions.length > 1) {
      const sel = el('select', 'qual-session-select');
      sel.setAttribute('aria-label', '选择分站排位场次');
      for (const item of sessions) {
        sel.append(new Option(item.event_title || item.event_id, item.event_id));
      }
      sel.value = activeEventId;
      sel.addEventListener('change', async () => {
        activeEventId = sel.value;
        selectedEntryId = null;
        await loadSheet();
      });
      titleRow.append(sel);
    } else {
      titleRow.append(el('strong', '', `${s.round_label ? s.round_label + ' · ' : ''}${s.event_title || '排位赛'}`));
    }
    titleRow.append(el('span', `qual-status-pill is-${s.status}`, core.STATUS_LABELS[s.status] || s.status));
    if (s.blind_judging) {
      titleRow.append(el('span', 'qual-status-pill', '盲打保护已开启'));
    }

    const meta = el('div', 'qual-topbar-meta');
    meta.append(
      el('span', '', `赛道：${s.track_name || '—'}`),
      el('span', '', `趟数：${runCount} 趟`),
      el('span', '', `模式：${s.scoring_mode === 'total_only' ? '直接总分' : '分项人工打分'}`),
      el('span', '', `在场裁判：${(sheet.judges || []).length} 位`)
    );
    main.append(titleRow, meta);

    const progress = el('div', 'qual-progress-wrap');
    const pLabel = el('div', 'qual-progress-label');
    pLabel.append(el('span', '', '我的打分进度'), el('span', '', `${myDoneSlots} / ${expectedSlots} 趟（${pct}%）`));
    const pBar = el('div', 'qual-progress-bar');
    const pFill = el('span', 'qual-progress-fill');
    pFill.style.width = `${pct}%`;
    pBar.append(pFill);
    progress.append(pLabel, pBar);

    topbar.append(main, progress);
    wrap.append(topbar);

    // 2-column workbench
    const bench = el('div', 'qual-workbench');

    // Left column: Driver roster
    const roster = el('aside', 'qual-roster-card');
    const rHead = el('div', 'qual-roster-head');
    const searchInput = el('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索车号 / 车手昵称 / 车型';
    searchInput.setAttribute('aria-label', '搜索发车车手');
    searchInput.value = searchQuery;

    const filterRow = el('div', 'qual-filter-row');
    const toggleLabel = el('label', 'qual-filter-toggle');
    const toggleCb = el('input');
    toggleCb.type = 'checkbox';
    toggleCb.checked = onlyPending;
    toggleLabel.append(toggleCb, document.createTextNode('只看未打完'));

    const refreshBtn = el('button', 'qual-mini-btn', '刷新');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => loadSheet());
    filterRow.append(toggleLabel, refreshBtn);
    rHead.append(searchInput, filterRow);

    const listHost = el('div', 'qual-roster-list');

    function drawRosterList() {
      listHost.replaceChildren();
      const kw = searchQuery.trim().toLowerCase();
      let shown = 0;
      for (const entry of entries) {
        const hay = `${entry.driver_number || ''} ${entry.display_name || ''} ${entry.username || ''} ${entry.car_model || ''}`.toLowerCase();
        if (kw && !hay.includes(kw)) continue;
        let hasMissing = false;
        for (let r = 1; r <= runCount; r++) {
          if (!entry.is_self && entry.entry_status === 'active' && !findMyScore(entry.id, r)) hasMissing = true;
        }
        if (onlyPending && !hasMissing) continue;
        shown++;

        const btn = el('button', 'qual-entry-btn' + (entry.id === selectedEntryId ? ' is-selected' : ''));
        btn.type = 'button';
        btn.append(el('span', 'qual-order-badge', String(entry.run_order).padStart(2, '0')));

        const info = el('div', 'qual-entry-info');
        info.append(
          el('strong', '', `#${entry.driver_number || '—'} · ${entry.display_name || entry.username}`),
          el('small', '', entry.is_self ? '本人参赛记录（不可自评）' : (entry.car_model || '车型未登记'))
        );

        const dots = el('div', 'qual-run-dots');
        for (let r = 1; r <= runCount; r++) {
          const sc = findMyScore(entry.id, r);
          const chipCls = !sc ? 'qual-run-chip' : (sc.run_flag !== 'normal' ? 'qual-run-chip is-zero' : 'qual-run-chip is-done');
          const chipText = !sc ? `R${r} 待打` : (sc.run_flag !== 'normal' ? `R${r} 0分` : `R${r} ${Number(sc.total_score).toFixed(1)}`);
          dots.append(el('span', chipCls, chipText));
        }
        btn.append(info, dots);
        btn.addEventListener('click', () => {
          selectedEntryId = entry.id;
          selectedRun = 1;
          loadDraftFromScore();
          renderWorkbench();
        });
        listHost.append(btn);
      }
      if (!shown) {
        const empty = el('p', 'qual-blind-note', onlyPending ? '当前没有待打分车手。' : '没有匹配的发车车手。');
        empty.style.padding = '16px';
        listHost.append(empty);
      }
    }

    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      drawRosterList();
    });
    toggleCb.addEventListener('change', () => {
      onlyPending = toggleCb.checked;
      drawRosterList();
    });

    drawRosterList();
    roster.append(rHead, listHost);

    // Right column: Manual scoring panel
    const panel = el('section', 'qual-score-card');
    const currentEntry = entries.find(e => e.id === selectedEntryId);
    if (!currentEntry) {
      panel.append(el('p', 'qual-blind-note', '当前分站暂无排位发车名单。请等待管理员同步名单。'));
    } else {
      const head = el('div', 'qual-driver-header');
      const nameBox = el('div');
      nameBox.append(
        el('h2', '', currentEntry.display_name || currentEntry.username),
        el('p', '', `发车顺位 #${currentEntry.run_order} · ${currentEntry.car_model || '车型未登记'}`)
      );
      head.append(nameBox, el('span', 'qual-driver-num', `#${currentEntry.driver_number || '—'}`));
      panel.append(head);

      // Run switcher tabs
      const runTabs = el('div', 'qual-run-tabs');
      runTabs.setAttribute('role', 'tablist');
      for (let r = 1; r <= runCount; r++) {
        const sc = findMyScore(currentEntry.id, r);
        const tabBtn = el('button', 'qual-run-tab' + (selectedRun === r ? ' is-active' : ''),
          `Run ${r}${sc ? ` · ${Number(sc.total_score).toFixed(2)}` : ' · 未打分'}`);
        tabBtn.type = 'button';
        tabBtn.setAttribute('role', 'tab');
        tabBtn.setAttribute('aria-selected', String(selectedRun === r));
        tabBtn.addEventListener('click', () => {
          selectedRun = r;
          loadDraftFromScore();
          renderWorkbench();
        });
        runTabs.append(tabBtn);
      }
      panel.append(runTabs);

      const isReadOnly = s.status !== 'open' || currentEntry.is_self || currentEntry.entry_status !== 'active';
      if (currentEntry.is_self) {
        panel.append(el('p', 'auth-message auth-error', '防回避规则：裁判不能给自己本人参赛的记录打分。'));
      } else if (s.status !== 'open') {
        panel.append(el('p', 'qual-blind-note',
          `当前场次状态为「${core.STATUS_LABELS[s.status] || s.status}」，打分表单已冻结为只读。`));
      }

      // Status flag buttons (Normal / Zero-point flags)
      const flagWrap = el('div', 'qual-flag-group');
      for (const flagItem of core.RUN_FLAGS) {
        const fb = el('button',
          'qual-flag-btn' + (flagItem.forcesZero ? ' is-zero' : '') + (draftFlag === flagItem.value ? ' is-active' : ''),
          flagItem.label
        );
        fb.type = 'button';
        fb.disabled = isReadOnly || saving;
        fb.addEventListener('click', () => {
          draftFlag = flagItem.value;
          renderWorkbench();
        });
        flagWrap.append(fb);
      }
      panel.append(flagWrap);

      // Manual inputs
      if (draftFlag === 'normal') {
        if (s.scoring_mode === 'total_only') {
          const box = el('div', 'qual-criterion-box');
          const lbl = el('div', 'qual-criterion-label', '本趟人工总分');
          lbl.append(el('span', '', '0–100'));
          const stepper = el('div', 'qual-stepper');
          const minus = el('button', 'qual-step-btn', '−');
          minus.type = 'button';
          minus.disabled = isReadOnly || saving;
          const inp = el('input', 'qual-score-input');
          inp.type = 'number';
          inp.min = '0';
          inp.max = '100';
          inp.step = '0.5';
          inp.inputMode = 'decimal';
          inp.value = draftTotal;
          inp.disabled = isReadOnly || saving;
          const plus = el('button', 'qual-step-btn', '+');
          plus.type = 'button';
          plus.disabled = isReadOnly || saving;
          minus.addEventListener('click', () => { draftTotal = stepValue(draftTotal, -0.5, 100); inp.value = draftTotal; updateTotalPreviewDOM(); });
          plus.addEventListener('click', () => { draftTotal = stepValue(draftTotal, 0.5, 100); inp.value = draftTotal; updateTotalPreviewDOM(); });
          inp.addEventListener('input', () => { draftTotal = inp.value; updateTotalPreviewDOM(); });
          stepper.append(minus, inp, plus);
          box.append(lbl, stepper);
          panel.append(box);
        } else {
          const criteria = core.normalizeCriteria(s.criteria_schema);
          const grid = el('div', 'qual-criteria-grid');
          for (const c of criteria) {
            const box = el('div', 'qual-criterion-box');
            const lbl = el('div', 'qual-criterion-label');
            lbl.append(document.createTextNode(c.label), el('span', '', `满分 ${c.max}`));
            const stepper = el('div', 'qual-stepper');
            const minus = el('button', 'qual-step-btn', '−');
            minus.type = 'button';
            minus.disabled = isReadOnly || saving;
            const inp = el('input', 'qual-score-input');
            inp.type = 'number';
            inp.min = '0';
            inp.max = String(c.max);
            inp.step = '0.5';
            inp.inputMode = 'decimal';
            inp.setAttribute('aria-label', `${c.label} 分数`);
            inp.value = draftCriteria[c.key] ?? '';
            inp.disabled = isReadOnly || saving;
            const plus = el('button', 'qual-step-btn', '+');
            plus.type = 'button';
            plus.disabled = isReadOnly || saving;

            minus.addEventListener('click', () => {
              draftCriteria[c.key] = stepValue(draftCriteria[c.key], -0.5, c.max);
              inp.value = draftCriteria[c.key];
              updateTotalPreviewDOM();
            });
            plus.addEventListener('click', () => {
              draftCriteria[c.key] = stepValue(draftCriteria[c.key], 0.5, c.max);
              inp.value = draftCriteria[c.key];
              updateTotalPreviewDOM();
            });
            inp.addEventListener('input', () => {
              draftCriteria[c.key] = inp.value;
              updateTotalPreviewDOM();
            });

            stepper.append(minus, inp, plus);
            box.append(lbl, stepper);
            grid.append(box);
          }
          panel.append(grid);
        }
      } else {
        panel.append(el('p', 'qual-blind-note',
          `已选择「${core.RUN_FLAG_LABELS[draftFlag]}」，提交后服务端将强制记为 0.00 分并保留原因标记。`));
      }

      // Live total preview
      const totalBar = el('div', 'qual-total-bar');
      const previewLabel = el('span', '', `本趟人工总分预览（${s.blind_judging ? '提交后解锁其他裁判打分' : '公开协同模式'}）`);
      const totalVal = el('strong', '', '—');
      totalVal.id = 'judge-live-total';
      totalBar.append(previewLabel, totalVal);
      panel.append(totalBar);

      // Optional comment
      const commentWrap = el('label', 'qual-comment-field');
      commentWrap.append(el('span', '', '裁判简评（选填，最多 500 字）'));
      const ta = el('textarea');
      ta.maxLength = 500;
      ta.placeholder = '例如：入弯角度饱满，外侧贴线稳定…';
      ta.value = draftComment;
      ta.disabled = isReadOnly || saving;
      ta.addEventListener('input', () => { draftComment = ta.value; });
      commentWrap.append(ta);
      panel.append(commentWrap);

      // Submit actions
      const submitRow = el('div', 'qual-submit-row');
      const existingMine = findMyScore(currentEntry.id, selectedRun);
      const submitBtn = el('button', 'qual-submit-btn',
        saving ? '正在提交…' : (existingMine ? `更新 Run ${selectedRun} 打分` : `提交 Run ${selectedRun} 打分`));
      submitBtn.type = 'button';
      submitBtn.disabled = isReadOnly || saving;
      submitBtn.addEventListener('click', () => handleSubmit(currentEntry));

      submitRow.append(submitBtn);
      if (existingMine) {
        submitRow.append(el('span', 'qual-blind-note',
          `已提交第 ${existingMine.revision || 1} 版（${Number(existingMine.total_score).toFixed(2)} 分）`));
      }
      panel.append(submitRow);

      // Peer scores reveal box (enforced by server/adapter blind filter)
      const peerBox = el('section', 'qual-peer-box');
      const mySubmitted = Boolean(existingMine);
      const blindLocked = s.blind_judging && s.status === 'open' && !mySubmitted;
      const peerHeading = el('h3');
      peerHeading.append(document.createTextNode(`本趟裁判打分与均分（Run ${selectedRun}）`));

      if (blindLocked) {
        peerHeading.append(el('span', 'qual-status-pill', '盲打隐藏中'));
        peerBox.append(peerHeading, el('p', 'qual-blind-note',
          '为避免裁判相互干扰，请先提交你对本趟的人工打分，提交后系统将自动解锁显示其他裁判分数及当前平均分。'));
      } else {
        const eligibleJudges = (sheet.judges || []).filter(j => j.id !== currentEntry.user_id);
        const runScores = (sheet.scores || []).filter(
          sc => sc.entry_id === currentEntry.id && Number(sc.run_number) === Number(selectedRun)
        );
        if (runScores.length) {
          const avg = core.round2(runScores.reduce((sum, sc) => sum + Number(sc.total_score || 0), 0) / runScores.length);
          peerHeading.append(el('span', 'qual-status-pill is-ok', `当前均分 ${avg.toFixed(2)}`));
        } else {
          peerHeading.append(el('span', 'qual-status-pill', '暂无提交'));
        }
        const pGrid = el('div', 'qual-peer-list');
        for (const j of eligibleJudges) {
          const sc = runScores.find(item => item.judge_user_id === j.id);
          const card = el('div', 'qual-peer-item');
          card.append(
            el('small', '', `${j.display_name}${j.id === sheet.current_user_id ? '（我）' : ''}`),
            el('strong', '', sc ? Number(sc.total_score).toFixed(2) : '待打分'),
            el('small', '', sc ? (sc.run_flag === 'normal' ? '正常完赛' : (core.RUN_FLAG_LABELS[sc.run_flag] || sc.run_flag)) : '尚未提交')
          );
          pGrid.append(card);
        }
        peerBox.append(peerHeading, pGrid);
      }
      panel.append(peerBox);
    }

    bench.append(roster, panel);
    wrap.append(bench);

    $('judge-loading').hidden = true;
    app.hidden = false;
    app.replaceChildren(wrap);
    updateTotalPreviewDOM();
  }

  async function handleSubmit(entry) {
    if (!sheet || saving) return;
    const s = sheet.session;
    const check = core.validateAndComputeScore({
      criteriaSchema: s.criteria_schema,
      scoringMode: s.scoring_mode,
      runFlag: draftFlag,
      criteriaScores: draftCriteria,
      totalScore: draftTotal,
      comment: draftComment
    });
    if (!check.valid) {
      showMessage(check.error, true);
      return;
    }

    saving = true;
    showMessage('');
    renderWorkbench();
    try {
      await adapter.judgeSubmitScore({
        p_entry_id: entry.id,
        p_run_number: selectedRun,
        p_run_flag: check.runFlag,
        p_criteria_scores: check.criteriaScores,
        p_total_score: check.total,
        p_comment: check.comment
      });
      await loadSheet();
      showMessage(`已提交「${entry.display_name || entry.username}」Run ${selectedRun}：${check.total.toFixed(2)} 分。`);
    } catch (err) {
      showMessage(`提交失败：${err.message || err}`, true);
    } finally {
      saving = false;
      renderWorkbench();
    }
  }

  async function loadSheet() {
    if (!activeEventId) return;
    try {
      sheet = await adapter.judgeGetSessionSheet(activeEventId);
      loadDraftFromScore();
      renderWorkbench();
    } catch (err) {
      showMessage(err.message || '读取打分名单失败。', true);
      renderUnauthorized(err.message || '读取打分名单失败。', Boolean(err.suggestDemo));
    }
  }

  async function reloadAll(clearMsg = true) {
    if (clearMsg) showMessage('');
    renderDemoBanner();
    try {
      sessions = await adapter.judgeListMySessions();
      if (!Array.isArray(sessions) || !sessions.length) {
        renderUnauthorized('当前账号暂未被指派为任何分站的排位赛裁判。如需授权，请联系管理员在后台「排位赛打分管理」中添加。', true);
        return;
      }
      if (!activeEventId || !sessions.some(s => s.event_id === activeEventId)) {
        activeEventId = sessions[0].event_id;
      }
      await loadSheet();
    } catch (err) {
      renderUnauthorized(err.message || '无法加载裁判打分场次。', Boolean(err.suggestDemo));
    }
  }

  async function init() {
    if (!core) {
      renderUnauthorized('排位打分核心脚本未加载，请刷新页面重试。', false);
      return;
    }

    if (isDemoMode()) {
      adapter = core.createAdapter({ demo: true });
      await reloadAll(true);
      return;
    }

    const client = window.getCSDCSupabaseClient?.() || window.CSDCAuth?.client || null;
    if (!client) {
      renderUnauthorized('Supabase 未配置或未加载，暂时无法连接真实数据库。', true);
      return;
    }

    try {
      const { data, error } = await client.auth.getUser();
      if (error) {
        const mapped = core.normalizeRpcError(error);
        renderUnauthorized(mapped.message, Boolean(mapped.suggestDemo));
        return;
      }
      if (!data?.user) {
        renderUnauthorized('请先登录 CSDC 账号后再进入裁判打分台；或点击下方按钮直接体验免数据库演示沙箱。', true);
        return;
      }
      adapter = core.createAdapter({ demo: false, client });
      await reloadAll(true);
    } catch (err) {
      const mapped = core.normalizeRpcError(err);
      renderUnauthorized(mapped.message, Boolean(mapped.suggestDemo));
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
