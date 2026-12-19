/* ==========================================================================
 * CSDC Qualifying Admin Control Panel (admin.html tab: "qualifying")
 * Pure DOM creation (textContent only). Supports real Supabase RPC mode
 * and isolated ?demo=1 sandbox preview mode.
 * ========================================================================== */
(() => {
  'use strict';

  const core = window.CSDCQualifying;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function adminNotify(text, isError = false) {
    const box = document.getElementById('admin-message');
    if (!box) return;
    box.textContent = text || '';
    box.className = 'auth-message ' + (isError ? 'auth-error' : 'auth-success');
    box.hidden = !text;
  }

  function downloadCSV(filename, content) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function render(root, client, options) {
    if (!root || !core) {
      if (root) root.replaceChildren(el('p', 'admin-empty', '排位打分核心模块未加载，请刷新页面。'));
      return;
    }

    const demo = Boolean(options && options.demo);
    const adapter = core.createAdapter({ demo, client });

    let eventsData = null;
    let activeEventId = null;
    let overview = null;
    let manualTieOrder = null;
    let busy = false;

    async function loadEventsAndOverview(keepEvent) {
      root.replaceChildren(el('p', 'qual-loading', '正在读取排位赛配置与打分数据…'));
      try {
        eventsData = await adapter.adminListEvents();
        const events = Array.isArray(eventsData?.events) ? eventsData.events : [];
        if (!events.length) {
          const box = el('section', 'qual-empty-box');
          box.append(
            el('h2', '', '尚无可配置的分站赛事'),
            el('p', '', '请先在「分站赛事管理」创建分站赛事后，再回来配置排位赛打分与裁判名单。')
          );
          root.replaceChildren(box);
          return;
        }
        if (!keepEvent || !activeEventId || !events.some(ev => ev.event_id === activeEventId)) {
          activeEventId = events[0].event_id;
        }
        overview = await adapter.adminGetOverview(activeEventId);
        manualTieOrder = null;
        draw();
      } catch (err) {
        const box = el('section', 'qual-empty-box');
        box.append(
          el('h2', '', '无法读取排位打分数据'),
          el('p', '', err.message || '请确认已执行 sql/2026-12-19-qualifying-scoring.sql。')
        );
        if (err.suggestDemo && !demo) {
          const demoLink = el('a', 'qual-submit-btn', '打开免数据库演示沙箱');
          demoLink.href = 'admin.html?demo=1&tab=qualifying';
          demoLink.style.textDecoration = 'none';
          demoLink.style.display = 'inline-flex';
          demoLink.style.alignItems = 'center';
          box.append(demoLink);
        }
        root.replaceChildren(box);
      }
    }

    async function runAction(fn, okMsg) {
      if (busy) return;
      busy = true;
      try {
        await fn();
        if (okMsg) adminNotify(okMsg, false);
        overview = await adapter.adminGetOverview(activeEventId);
        eventsData = await adapter.adminListEvents();
        draw();
      } catch (err) {
        adminNotify('操作失败：' + (err.message || err), true);
      } finally {
        busy = false;
      }
    }

    function draw() {
      if (!overview) return;
      const s = overview.session;
      const judges = overview.judges || [];
      const entries = overview.entries || [];
      const scores = overview.scores || [];
      const approvedUsers = Array.isArray(eventsData?.approved_users) ? eventsData.approved_users : [];
      const runCount = Math.max(1, Math.min(4, Number(s.run_count) || 2));

      const effectiveEntries = manualTieOrder
        ? entries.map(e => {
            const pos = manualTieOrder.indexOf(e.id);
            return pos === -1 ? e : Object.assign({}, e, { manual_tiebreak_order: pos + 1 });
          })
        : entries;

      const board = core.aggregateQualifyingBoard(s, effectiveEntries, scores);
      const sum = board.summary;
      const panel = el('div', 'qual-admin-panel');

      // Demo banner when ?demo=1
      if (demo) {
        const banner = el('div', 'qual-demo-banner');
        const info = el('div', 'qual-demo-info');
        const t = el('div');
        t.append(el('strong', '', '演示沙箱模式 · 未连接线上库 · 仅展示排位打分总控模块'));
        info.append(t, el('span', '', '可体验：先去裁判台补齐 #09/#10 漏打分 → 回此页点击「锁定打分」→ 调整同分顺位 → 「正式发布」→ 前往赛程页看公开榜。'));

        const actions = el('div', 'qual-demo-actions');
        const judgeLink = el('a', 'qual-demo-pill', '前往裁判打分台 ↗');
        judgeLink.href = 'judge.html?demo=1';
        const schedLink = el('a', 'qual-demo-pill', '查看公开排位榜 ↗');
        schedLink.href = 'schedule.html?demo=1';
        const resetBtn = el('button', 'qual-demo-pill', '重置演示数据');
        resetBtn.type = 'button';
        resetBtn.addEventListener('click', async () => {
          if (!window.confirm('确定重置本地演示数据为初始状态？')) return;
          adapter.resetDemoState();
          manualTieOrder = null;
          await loadEventsAndOverview(false);
          adminNotify('演示数据已恢复初始状态。', false);
        });
        actions.append(judgeLink, schedLink, resetBtn);
        banner.append(info, actions);
        panel.append(banner);
      }

      // Top KPI summary
      const kpiCard = el('section', 'qual-admin-card');
      const kpiHead = el('div', 'qual-admin-card-head');
      const titleBox = el('div', 'qual-topbar-title');
      if ((eventsData?.events || []).length > 1) {
        const evSelect = el('select', 'qual-session-select');
        evSelect.setAttribute('aria-label', '选择分站赛事');
        for (const ev of eventsData.events) {
          evSelect.append(new Option(ev.title, ev.event_id));
        }
        evSelect.value = activeEventId;
        evSelect.addEventListener('change', async () => {
          activeEventId = evSelect.value;
          manualTieOrder = null;
          await loadEventsAndOverview(true);
        });
        titleBox.append(evSelect);
      } else {
        titleBox.append(el('h2', '', `${s.round_label ? s.round_label + ' · ' : ''}${s.event_title || '排位赛'}`));
      }
      titleBox.append(el('span', `qual-status-pill is-${s.status}`, core.STATUS_LABELS[s.status] || s.status));

      const refreshBtn = el('button', 'qual-secondary-btn', '刷新进度');
      refreshBtn.type = 'button';
      refreshBtn.addEventListener('click', () => runAction(async () => {}, '已刷新最新打分进度。'));
      kpiHead.append(titleBox, refreshBtn);

      const kpiGrid = el('div', 'qual-kpi-grid');
      const makeKpi = (val, label, cls) => {
        const k = el('div', 'qual-kpi' + (cls ? ' ' + cls : ''));
        k.append(el('strong', '', String(val)), el('span', '', label));
        return k;
      };
      kpiGrid.append(
        makeKpi(sum.activeEntries, '正式发车车手'),
        makeKpi(`${sum.submittedScoreSlots} / ${sum.expectedScoreSlots}`, '已收裁判打分槽位', sum.missingSlotCount === 0 && sum.expectedScoreSlots > 0 ? 'is-ok' : ''),
        makeKpi(sum.missingSlotCount, '漏打待补数量', sum.missingSlotCount > 0 ? 'is-warn' : 'is-ok'),
        makeKpi(sum.warningCount, `分歧预警（≥${core.SPREAD_WARNING_THRESHOLD} 分）`, sum.warningCount > 0 ? 'is-warn' : ''),
        makeKpi(sum.tiedCount, '完全同分待裁人数', sum.tiedCount > 0 ? 'is-warn' : '')
      );
      kpiCard.append(kpiHead, kpiGrid);
      panel.append(kpiCard);

      // Section 1: Pre-event config & judge assignment
      const cfgCard = el('section', 'qual-admin-card');
      cfgCard.append(el('h2', '', '① 赛前配置与裁判指派'));
      const cfgGrid = el('div', 'qual-config-grid');

      const runField = el('label', 'qual-config-field');
      runField.append(el('span', '', '排位趟数（1–4）'));
      const runSel = el('select');
      for (const n of [1, 2, 3, 4]) runSel.append(new Option(`${n} 趟`, String(n)));
      runSel.value = String(runCount);
      runField.append(runSel);

      const modeField = el('label', 'qual-config-field');
      modeField.append(el('span', '', '打分模式'));
      const modeSel = el('select');
      modeSel.append(new Option('分项人工打分', 'breakdown'));
      modeSel.append(new Option('直接人工总分', 'total_only'));
      modeSel.value = s.scoring_mode || 'breakdown';
      modeField.append(modeSel);

      const cutField = el('label', 'qual-config-field');
      cutField.append(el('span', '', '追走晋级名额（Top N）'));
      const cutInput = el('input');
      cutInput.type = 'number';
      cutInput.min = '2';
      cutInput.max = '128';
      cutInput.value = String(s.cut_size || 16);
      cutField.append(cutInput);

      const blindField = el('label', 'qual-config-field');
      blindField.append(el('span', '', '盲打防干扰'));
      const blindSel = el('select');
      blindSel.append(new Option('开启（盲打防干扰）', 'true'));
      blindSel.append(new Option('关闭（实时可见）', 'false'));
      blindSel.value = s.blind_judging === false ? 'false' : 'true';
      blindField.append(blindSel);

      const chiefField = el('label', 'qual-config-field');
      chiefField.append(el('span', '', '本场主裁'));
      const chiefSel = el('select');
      chiefSel.append(new Option('未指定', ''));
      for (const u of approvedUsers) {
        chiefSel.append(new Option(u.display_name || u.username, u.id));
      }
      chiefSel.value = s.chief_judge_id || '';
      chiefField.append(chiefSel);

      cfgGrid.append(runField, modeField, cutField, blindField, chiefField);
      cfgCard.append(cfgGrid);

      // Judge checkbox picker (limit nicely to keep UI crisp)
      const judgeWrap = el('div', 'qual-config-field');
      judgeWrap.append(el('span', '', '本场授权裁判（仅选中账号可在 judge.html 打分，且不授予其他后台权限）'));
      const judgeChecks = el('div', 'qual-judge-checks');
      const selectedJudgeSet = new Set(Array.isArray(s.judge_user_ids) ? s.judge_user_ids : []);
      const candidateList = approvedUsers.slice(0, 40);
      for (const u of candidateList) {
        const lbl = el('label', 'qual-judge-check');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.value = u.id;
        cb.checked = selectedJudgeSet.has(u.id);
        cb.addEventListener('change', () => {
          if (cb.checked) selectedJudgeSet.add(u.id);
          else selectedJudgeSet.delete(u.id);
        });
        lbl.append(cb, document.createTextNode(u.display_name || u.username));
        judgeChecks.append(lbl);
      }
      judgeWrap.append(judgeChecks);
      cfgCard.append(judgeWrap);

      const buildConfigPayload = nextStatus => ({
        p_event_id: activeEventId,
        p_status: nextStatus || s.status,
        p_run_count: Number(runSel.value),
        p_scoring_mode: modeSel.value,
        p_criteria_schema: s.criteria_schema || core.DEFAULT_CRITERIA,
        p_blind_judging: blindSel.value === 'true',
        p_require_vehicle_approved: s.require_vehicle_approved !== false,
        p_cut_size: Math.max(2, Math.min(128, Number(cutInput.value) || 16)),
        p_judge_user_ids: Array.from(selectedJudgeSet),
        p_chief_judge_id: chiefSel.value ? chiefSel.value : null
      });

      const cfgActions = el('div', 'qual-action-bar');
      const saveBtn = el('button', 'qual-secondary-btn', '保存配置');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => runAction(
        () => adapter.adminUpsertSession(buildConfigPayload(s.status)),
        '排位赛配置已保存。'
      ));

      const syncBtn = el('button', 'qual-secondary-btn', '同步过审报名名单');
      syncBtn.type = 'button';
      syncBtn.addEventListener('click', () => runAction(
        () => adapter.adminSyncEntries(activeEventId, s.require_vehicle_approved !== false),
        '已同步发车名单（已有打分记录均完整保留）。'
      ));
      cfgActions.append(saveBtn, syncBtn);

      if (s.status === 'draft') {
        const openBtn = el('button', 'qual-submit-btn', '开放裁判打分');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => runAction(
          () => adapter.adminUpsertSession(buildConfigPayload('open')),
          '已开放打分，授权裁判现在可进入 judge.html 提交评分。'
        ));
        cfgActions.append(openBtn);
      } else if (s.status === 'open') {
        const lockBtn = el('button', 'qual-submit-btn', '锁定打分进入核验');
        lockBtn.type = 'button';
        lockBtn.addEventListener('click', () => {
          if (!window.confirm('锁定后所有裁判将暂停修改打分，方便你核对平均分并发布。确认锁定？')) return;
          runAction(
            () => adapter.adminUpsertSession(buildConfigPayload('locked')),
            '已锁定打分，请核对下方汇总与排名后确认正式发布。'
          );
        });
        cfgActions.append(lockBtn);
      } else if (s.status === 'locked' || s.status === 'published') {
        const unlockBtn = el('button', 'qual-secondary-btn', '解锁重新打分');
        unlockBtn.type = 'button';
        unlockBtn.addEventListener('click', () => {
          let reason = null;
          if (s.status === 'published') {
            reason = window.prompt('该分站已正式发布，解锁重评必须填写原因（至少 3 字）：');
            if (reason === null) return;
            reason = reason.trim();
            if (reason.length < 3) {
              adminNotify('解锁已发布分站请至少填写 3 个字的原因。', true);
              return;
            }
          }
          const payload = buildConfigPayload('open');
          payload.p_reason = reason;
          runAction(
            () => adapter.adminUpsertSession(payload),
            '已解锁恢复打分状态。'
          );
        });
        cfgActions.append(unlockBtn);
      }
      cfgCard.append(cfgActions);
      panel.append(cfgCard);

      // Section 2: Real-time Summary Matrix
      const sumCard = el('section', 'qual-admin-card');
      sumCard.append(el('h2', '', '② 裁判打分汇总核对表'));
      const sumWrap = el('div', 'qual-table-wrap');
      const sumTable = el('table', 'qual-table');
      const sHead = el('tr');
      const sCols = ['发车序', '车号 / 车手', '车型'];
      for (let r = 1; r <= runCount; r++) sCols.push(`Run ${r}（各裁判 / 均分）`);
      sCols.push('最高均分', '核对提示');
      for (const c of sCols) sHead.append(el('th', '', c));
      const sThead = el('thead');
      sThead.append(sHead);
      const sTbody = el('tbody');

      for (const row of board.rowsByOrder) {
        const tr = el('tr', row.hasAnyWarning ? 'is-warn-row' : '');
        tr.append(el('td', '', `#${String(row.entry.run_order).padStart(2, '0')}`));

        const nameCell = el('div', 'qual-cell-stack');
        nameCell.append(
          el('strong', '', `#${row.entry.driver_number || '—'} · ${row.entry.display_name || row.entry.username}`),
          el('span', 'qual-cell-sub', row.entry.entry_status === 'active' ? '参赛中' : row.entry.entry_status)
        );
        const nameTd = el('td');
        nameTd.append(nameCell);
        tr.append(nameTd);
        tr.append(el('td', '', row.entry.car_model || '—'));

        for (const runInfo of row.runs) {
          const td = el('td');
          const stack = el('div', 'qual-cell-stack');
          stack.append(el('span', 'qual-cell-avg', runInfo.average == null ? '待收齐' : runInfo.average.toFixed(2)));
          const parts = judges
            .filter(j => j.id !== row.entry.user_id)
            .map(j => {
              const sc = runInfo.scoresByJudge[j.id];
              if (!sc) return `${j.display_name}:待打`;
              if (sc.run_flag !== 'normal') return `${j.display_name}:0(旗标)`;
              return `${j.display_name}:${Number(sc.total_score).toFixed(1)}`;
            });
          const sub = el('span', 'qual-cell-sub' + (runInfo.missingJudgeIds.length ? ' qual-cell-missing' : ''), parts.join(' · '));
          stack.append(sub);
          td.append(stack);
          tr.append(td);
        }

        tr.append(el('td', '', row.hasAnyScore ? row.bestScore.toFixed(2) : '—'));

        const noteTd = el('td');
        const badges = [];
        if (row.runs.some(r => r.missingJudgeIds.length > 0)) {
          badges.push(el('span', 'qual-status-pill is-danger', '漏打未齐'));
        }
        if (row.hasAnyWarning) {
          badges.push(el('span', 'qual-status-pill is-warn', '分歧 ≥10 分'));
        }
        if (row.isTied) {
          badges.push(el('span', 'qual-status-pill is-warn', '同分待裁'));
        }
        if (!badges.length) {
          badges.push(el('span', 'qual-status-pill is-ok', '核对正常'));
        }
        const bWrap = el('div', 'qual-action-bar');
        bWrap.style.gap = '6px';
        for (const b of badges) bWrap.append(b);
        noteTd.append(bWrap);
        tr.append(noteTd);

        sTbody.append(tr);
      }

      sumTable.append(sThead, sTbody);
      sumWrap.append(sumTable);
      sumCard.append(sumWrap);
      panel.append(sumCard);

      // Section 3: Manual verification, tie-break reorder & publish
      const pubCard = el('section', 'qual-admin-card');
      pubCard.append(el('h2', '', '③ 人工核对排名与正式发布'));

      const checklist = el('ul', 'qual-checklist');
      const addCheck = (cls, text) => checklist.append(el('li', cls, text));
      addCheck(s.status === 'locked' || s.status === 'published' ? 'is-ok' : 'is-bad',
        s.status === 'locked' ? '✓ 已锁定打分（裁判端冻结）' :
        s.status === 'published' ? `✓ 已正式发布（版本 v${s.published_version}）` :
        '× 需先点击「锁定打分进入核验」，才能正式发布');
      addCheck(sum.missingSlotCount === 0 && sum.expectedScoreSlots > 0 ? 'is-ok' : 'is-bad',
        sum.missingSlotCount === 0 && sum.expectedScoreSlots > 0
          ? '✓ 全部授权裁判打分已收齐'
          : `× 尚有 ${sum.missingSlotCount} 项裁判打分未完成（漏打阻止发布）`);
      if (sum.warningCount > 0) {
        addCheck('is-warn', `! 有 ${sum.warningCount} 趟存在 ≥${core.SPREAD_WARNING_THRESHOLD} 分分歧或 0 分冲突，请人工复核后再发布`);
      }
      if (sum.tiedCount > 0) {
        addCheck('is-warn', `! 有 ${sum.tiedCount} 位车手出现完全同分，可使用下方「上移 / 下移」按钮人工确认先后顺位`);
      }
      pubCard.append(checklist);

      const rankWrap = el('div', 'qual-table-wrap');
      const rankTable = el('table', 'qual-table');
      const rHead = el('tr');
      const rCols = ['暂定排名', '车号 / 车手'];
      for (let r = 1; r <= runCount; r++) rCols.push(`Run ${r} 均分`);
      rCols.push('最高分', '次高分', `晋级追走（Top ${s.cut_size}）`, '同分人工裁定');
      for (const c of rCols) rHead.append(el('th', '', c));
      const rThead = el('thead');
      rThead.append(rHead);
      const rTbody = el('tbody');

      const standings = board.standings.filter(r => r.active);
      standings.forEach((row, idx) => {
        const isCutLine = (idx + 1) === Number(s.cut_size) && idx + 1 < standings.length;
        const tr = el('tr', isCutLine ? 'is-cut-line' : (row.isTied ? 'is-warn-row' : ''));
        tr.append(el('td', '', `#${idx + 1}`));
        tr.append(el('td', '', `#${row.entry.driver_number || '—'} · ${row.entry.display_name || row.entry.username}`));
        for (const runInfo of row.runs) {
          tr.append(el('td', '', runInfo.average == null ? '—' : runInfo.average.toFixed(2)));
        }
        tr.append(el('td', '', row.hasAnyScore ? row.bestScore.toFixed(2) : '—'));
        tr.append(el('td', '', row.hasAnyScore ? row.secondScore.toFixed(2) : '—'));
        tr.append(el('td', '', row.qualified ? '晋级' : '未晋级'));

        const orderTd = el('td');
        if (row.isTied) {
          const btns = el('div', 'qual-order-btns');
          const prev = standings[idx - 1];
          const next = standings[idx + 1];
          const canUp = prev && prev.tieGroupKey === row.tieGroupKey;
          const canDown = next && next.tieGroupKey === row.tieGroupKey;

          const moveRow = targetIdx => {
            const ids = standings.map(x => x.entryId);
            const tmp = ids[idx];
            ids[idx] = ids[targetIdx];
            ids[targetIdx] = tmp;
            manualTieOrder = ids;
            draw();
          };

          const up = el('button', 'qual-mini-btn', '上移 ↑');
          up.type = 'button';
          up.disabled = !canUp || s.status === 'published';
          up.addEventListener('click', () => moveRow(idx - 1));

          const down = el('button', 'qual-mini-btn', '下移 ↓');
          down.type = 'button';
          down.disabled = !canDown || s.status === 'published';
          down.addEventListener('click', () => moveRow(idx + 1));

          btns.append(up, down);
          orderTd.append(btns);
        } else {
          orderTd.append(el('span', 'qual-cell-sub', '—'));
        }
        tr.append(orderTd);
        rTbody.append(tr);
      });

      rankTable.append(rThead, rTbody);
      rankWrap.append(rankTable);
      pubCard.append(rankWrap);

      const pubActions = el('div', 'qual-action-bar');
      const publishBtn = el('button', 'qual-submit-btn',
        s.status === 'published' ? '已正式发布' : '确认核对无误并正式发布');
      publishBtn.type = 'button';
      publishBtn.disabled = !sum.readyToPublish || s.status === 'published';
      publishBtn.addEventListener('click', () => {
        if (!window.confirm(`确认正式发布「${s.event_title || '当前分站'}」排位赛成绩？发布后公开赛程页与车手个人中心将立即展示最终排名。`)) return;
        const orderToPersist = manualTieOrder || standings.map(x => x.entryId);
        runAction(
          () => adapter.adminPublishResults(activeEventId, s.published_version || 0, orderToPersist, '人工核对确认发布'),
          '排位成绩已正式发布！'
        );
      });

      const csvBtn = el('button', 'qual-secondary-btn', '导出 CSV 成绩表');
      csvBtn.type = 'button';
      csvBtn.addEventListener('click', () => {
        const exportRows = core.buildPublishedRows(s, board, manualTieOrder || standings.map(x => x.entryId));
        const csv = core.exportResultsCSV(s, exportRows);
        const safeName = String(s.event_title || 'qualifying').replace(/[\\/:*?"<>|]/g, '_');
        downloadCSV(`${safeName}-排位成绩.csv`, csv);
      });

      pubActions.append(publishBtn, csvBtn);
      if (demo && s.status === 'published') {
        const viewPub = el('a', 'qual-secondary-btn', '前往赛程页查看公开榜 ↗');
        viewPub.href = 'schedule.html?demo=1';
        viewPub.style.textDecoration = 'none';
        viewPub.style.display = 'inline-flex';
        viewPub.style.alignItems = 'center';
        pubActions.append(viewPub);
      }
      pubCard.append(pubActions);
      panel.append(pubCard);

      root.replaceChildren(panel);
    }

    await loadEventsAndOverview(false);
  }

  window.CSDCQualifyingAdmin = { render };
})();
