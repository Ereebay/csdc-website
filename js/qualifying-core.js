/* ==========================================================================
 * CSDC Qualifying Scoring Core + Dual-Mode Adapter (Real Supabase / ?demo=1)
 * UMD module: works in Browser (window.CSDCQualifying) and Node.js (tests).
 * Human-in-the-loop rule: judges enter scores manually; system only validates,
 * computes arithmetic averages, raises missing/spread/tie alerts, and lets
 * the chief judge / admin manually confirm before publishing.
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CSDCQualifying = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEMO_STORAGE_KEY = 'csdc_qualifying_demo_state_v1';
  const DEMO_EVENT_ID = 'demo-r5-2026';
  const SPREAD_WARNING_THRESHOLD = 10;

  const DEFAULT_CRITERIA = Object.freeze([
    { key: 'line', label: '走线 Line', max: 35 },
    { key: 'angle', label: '角度 Angle', max: 35 },
    { key: 'style', label: '风格 Style', max: 30 }
  ]);

  const RUN_FLAGS = Object.freeze([
    { value: 'normal', label: '正常完赛', forcesZero: false },
    { value: 'zero_spin', label: '失控 (0 分)', forcesZero: true },
    { value: 'zero_offtrack', label: '出界 (0 分)', forcesZero: true },
    { value: 'zero_incomplete', label: '未完赛 (0 分)', forcesZero: true },
    { value: 'dns', label: '未发车 (0 分)', forcesZero: true }
  ]);

  const RUN_FLAG_LABELS = Object.freeze(
    RUN_FLAGS.reduce((acc, item) => { acc[item.value] = item.label; return acc; }, {})
  );

  const STATUS_LABELS = Object.freeze({
    draft: '筹备中',
    open: '打分中',
    locked: '已锁分核验',
    published: '已正式发布',
    unconfigured: '未配置'
  });

  const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  const fmtScore = value => (value === null || value === undefined || Number.isNaN(Number(value)))
    ? '—'
    : Number(value).toFixed(2);

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function normalizeCriteria(schema) {
    const list = Array.isArray(schema) && schema.length ? schema : DEFAULT_CRITERIA;
    return list.map(item => ({
      key: String(item.key || '').trim(),
      label: String(item.label || item.key || '').trim(),
      max: Number(item.max) || 0
    })).filter(item => item.key && item.max > 0);
  }

  /**
   * Validate a single judge's manual score input and compute authoritative total.
   */
  function validateAndComputeScore(input) {
    const opts = input || {};
    const scoringMode = opts.scoringMode === 'total_only' ? 'total_only' : 'breakdown';
    const criteria = normalizeCriteria(opts.criteriaSchema);
    const runFlag = String(opts.runFlag || 'normal').trim() || 'normal';
    const comment = opts.comment == null ? null : (String(opts.comment).trim() || null);

    if (!Object.prototype.hasOwnProperty.call(RUN_FLAG_LABELS, runFlag)) {
      return { valid: false, error: '无效的完赛状态标记。' };
    }
    if (comment && comment.length > 500) {
      return { valid: false, error: '裁判简评不能超过 500 个字符。' };
    }

    if (runFlag !== 'normal') {
      return {
        valid: true,
        total: 0,
        criteriaScores: {},
        runFlag,
        comment
      };
    }

    if (scoringMode === 'breakdown') {
      const raw = opts.criteriaScores && typeof opts.criteriaScores === 'object' ? opts.criteriaScores : {};
      const cleaned = {};
      let sum = 0;
      for (const c of criteria) {
        const valRaw = raw[c.key];
        if (valRaw === '' || valRaw === null || valRaw === undefined) {
          return { valid: false, error: `请填写「${c.label}」分项分数。` };
        }
        const val = Number(valRaw);
        if (!Number.isFinite(val)) {
          return { valid: false, error: `「${c.label}」必须为有效数字。` };
        }
        if (val < 0 || val > c.max) {
          return { valid: false, error: `「${c.label}」分数必须在 0–${c.max} 之间。` };
        }
        const rounded = round2(val);
        cleaned[c.key] = rounded;
        sum += rounded;
      }
      const total = round2(sum);
      if (total < 0 || total > 100) {
        return { valid: false, error: `总分（${total}）不能超过 100 分。` };
      }
      return {
        valid: true,
        total,
        criteriaScores: cleaned,
        runFlag: 'normal',
        comment
      };
    }

    if (opts.totalScore === '' || opts.totalScore === null || opts.totalScore === undefined) {
      return { valid: false, error: '请填写本趟总分（0–100）。' };
    }
    const total = Number(opts.totalScore);
    if (!Number.isFinite(total) || total < 0 || total > 100) {
      return { valid: false, error: '总分必须在 0–100 之间。' };
    }
    return {
      valid: true,
      total: round2(total),
      criteriaScores: {},
      runFlag: 'normal',
      comment
    };
  }

  /**
   * Filter scores for blind judging before the current judge submits that run.
   */
  function filterSheetForJudge(session, entries, scores, judgeUserId) {
    const blind = Boolean(session && session.blind_judging);
    const closed = session && (session.status === 'locked' || session.status === 'published');
    const allScores = Array.isArray(scores) ? scores : [];
    if (!blind || closed) {
      return clone(allScores);
    }
    const submittedKeys = new Set();
    for (const s of allScores) {
      if (s.judge_user_id === judgeUserId) {
        submittedKeys.add(`${s.entry_id}:${Number(s.run_number)}`);
      }
    }
    return allScores
      .filter(s => s.judge_user_id === judgeUserId || submittedKeys.has(`${s.entry_id}:${Number(s.run_number)}`))
      .map(s => clone(s));
  }

  /**
   * Aggregate multi-judge manual scores into averages, alerts, and tentative standings.
   */
  function aggregateQualifyingBoard(session, entries, scores, options) {
    const opts = options || {};
    const runCount = Math.max(1, Math.min(4, Number(session?.run_count) || 2));
    const cutSize = Math.max(2, Number(session?.cut_size) || 16);
    const criteria = normalizeCriteria(session?.criteria_schema);
    const judgeIds = Array.isArray(session?.judge_user_ids) ? session.judge_user_ids.slice() : [];
    const entryList = Array.isArray(entries) ? entries.slice() : [];
    const scoreList = Array.isArray(scores) ? scores : [];
    const threshold = Number(opts.spreadThreshold) || SPREAD_WARNING_THRESHOLD;

    const scoreMap = new Map();
    for (const sc of scoreList) {
      const k = `${sc.entry_id}:${Number(sc.run_number)}:${sc.judge_user_id}`;
      scoreMap.set(k, sc);
    }

    let expectedScoreSlots = 0;
    let submittedScoreSlots = 0;
    let warningCount = 0;

    const rows = entryList.map(entry => {
      const active = (entry.entry_status || 'active') === 'active';
      const eligibleJudges = judgeIds.filter(jid => jid !== entry.user_id);
      const runs = [];

      for (let runNum = 1; runNum <= runCount; runNum++) {
        const scoresByJudge = {};
        const submittedScores = [];
        const missingJudgeIds = [];
        let hasNormal = false;
        let hasZeroFlag = false;

        for (const jid of eligibleJudges) {
          const found = scoreMap.get(`${entry.id}:${runNum}:${jid}`) || null;
          scoresByJudge[jid] = found;
          if (found) {
            submittedScores.push(found);
            if (found.run_flag === 'normal') hasNormal = true;
            else hasZeroFlag = true;
          } else {
            missingJudgeIds.push(jid);
          }
        }

        if (active) {
          expectedScoreSlots += eligibleJudges.length;
          submittedScoreSlots += submittedScores.length;
        }

        let average = null;
        let spread = 0;
        const criteriaAverages = {};
        let hasZeroConflict = false;
        let hasSpreadWarning = false;

        if (submittedScores.length > 0) {
          const totals = submittedScores.map(s => Number(s.total_score) || 0);
          const sum = totals.reduce((acc, v) => acc + v, 0);
          average = round2(sum / submittedScores.length);
          const min = Math.min(...totals);
          const max = Math.max(...totals);
          spread = round2(max - min);
          hasZeroConflict = hasNormal && hasZeroFlag;
          hasSpreadWarning = spread >= threshold || hasZeroConflict;
          if (active && hasSpreadWarning) warningCount++;

          for (const c of criteria) {
            const vals = submittedScores
              .map(s => s.criteria_scores ? s.criteria_scores[c.key] : undefined)
              .filter(v => v !== undefined && v !== null && Number.isFinite(Number(v)))
              .map(Number);
            if (vals.length === submittedScores.length && vals.length > 0) {
              criteriaAverages[c.key] = round2(vals.reduce((a, b) => a + b, 0) / vals.length);
            }
          }
        }

        const zeroFlags = submittedScores.filter(s => s.run_flag && s.run_flag !== 'normal').map(s => s.run_flag);
        const flagSummary = zeroFlags.length === submittedScores.length && submittedScores.length > 0
          ? zeroFlags[0]
          : hasZeroConflict ? 'conflict' : 'normal';

        runs.push({
          runNumber: runNum,
          scoresByJudge,
          submittedCount: submittedScores.length,
          expectedCount: eligibleJudges.length,
          missingJudgeIds,
          average,
          criteriaAverages,
          spread,
          hasSpreadWarning,
          hasZeroConflict,
          flagSummary
        });
      }

      const runAverages = runs.map(r => r.average === null ? null : Number(r.average));
      const scored = runAverages.filter(v => v !== null).sort((a, b) => b - a);
      const bestScore = scored.length ? round2(scored[0]) : 0;
      const secondScore = scored.length > 1 ? round2(scored[1]) : 0;
      const allRunsComplete = active && runs.every(r => r.missingJudgeIds.length === 0 && r.expectedCount > 0);
      const isZeroOnly = active && scored.length > 0 && bestScore === 0;
      const hasAnyWarning = runs.some(r => r.hasSpreadWarning);

      return {
        entry,
        entryId: entry.id,
        active,
        runs,
        bestScore,
        secondScore,
        hasAnyScore: scored.length > 0,
        allRunsComplete,
        isZeroOnly,
        hasAnyWarning,
        isTied: false,
        tieGroupKey: null,
        tentativeRank: null,
        qualified: false
      };
    });

    const activeRows = rows.filter(r => r.active);
    const inactiveRows = rows.filter(r => !r.active);

    activeRows.sort((a, b) => {
      const aPos = a.bestScore > 0 ? 1 : 0;
      const bPos = b.bestScore > 0 ? 1 : 0;
      if (aPos !== bPos) return bPos - aPos;
      if (a.bestScore !== b.bestScore) return b.bestScore - a.bestScore;
      if (a.secondScore !== b.secondScore) return b.secondScore - a.secondScore;
      const am = a.entry.manual_tiebreak_order == null ? Number.MAX_SAFE_INTEGER : Number(a.entry.manual_tiebreak_order);
      const bm = b.entry.manual_tiebreak_order == null ? Number.MAX_SAFE_INTEGER : Number(b.entry.manual_tiebreak_order);
      if (am !== bm) return am - bm;
      return (Number(a.entry.run_order) || 0) - (Number(b.entry.run_order) || 0);
    });

    const tieCounts = new Map();
    for (const r of activeRows) {
      if (r.bestScore > 0) {
        const key = `${r.bestScore.toFixed(2)}|${r.secondScore.toFixed(2)}`;
        r.tieGroupKey = key;
        tieCounts.set(key, (tieCounts.get(key) || 0) + 1);
      }
    }

    let tiedCount = 0;
    activeRows.forEach((r, idx) => {
      r.tentativeRank = idx + 1;
      r.qualified = r.bestScore > 0 && r.tentativeRank <= cutSize;
      if (r.tieGroupKey && (tieCounts.get(r.tieGroupKey) || 0) > 1) {
        r.isTied = true;
        tiedCount++;
      }
    });

    const missingSlotCount = Math.max(0, expectedScoreSlots - submittedScoreSlots);
    const hasJudges = judgeIds.length > 0;
    const readyToPublish = Boolean(
      session &&
      session.status === 'locked' &&
      hasJudges &&
      activeRows.length > 0 &&
      missingSlotCount === 0
    );

    return {
      rowsByOrder: rows.slice().sort((a, b) => (Number(a.entry.run_order) || 0) - (Number(b.entry.run_order) || 0)),
      standings: activeRows.concat(inactiveRows),
      summary: {
        totalEntries: entryList.length,
        activeEntries: activeRows.length,
        judgeCount: judgeIds.length,
        expectedScoreSlots,
        submittedScoreSlots,
        missingSlotCount,
        warningCount,
        tiedCount,
        readyToPublish
      }
    };
  }

  function buildPublishedRows(session, board, manualOrder) {
    const orderList = Array.isArray(manualOrder) ? manualOrder : [];
    const orderIndex = new Map(orderList.map((id, idx) => [id, idx + 1]));
    const cutSize = Math.max(2, Number(session?.cut_size) || 16);

    const active = board.standings.filter(r => r.active).slice();
    if (orderIndex.size > 0) {
      active.sort((a, b) => {
        const aPos = a.bestScore > 0 ? 1 : 0;
        const bPos = b.bestScore > 0 ? 1 : 0;
        if (aPos !== bPos) return bPos - aPos;
        if (a.bestScore !== b.bestScore) return b.bestScore - a.bestScore;
        if (a.secondScore !== b.secondScore) return b.secondScore - a.secondScore;
        const am = orderIndex.has(a.entryId) ? orderIndex.get(a.entryId) : Number.MAX_SAFE_INTEGER;
        const bm = orderIndex.has(b.entryId) ? orderIndex.get(b.entryId) : Number.MAX_SAFE_INTEGER;
        if (am !== bm) return am - bm;
        return (Number(a.entry.run_order) || 0) - (Number(b.entry.run_order) || 0);
      });
    }

    return active.map((row, idx) => ({
      entry_id: row.entryId,
      rank: idx + 1,
      driver_number: row.entry.driver_number || '—',
      display_name: row.entry.display_name || row.entry.username || '—',
      car_model: row.entry.car_model || '—',
      best_score: row.bestScore,
      second_score: row.secondScore,
      run_summaries: row.runs.map(r => ({
        run_number: r.runNumber,
        average: r.average == null ? 0 : r.average
      })),
      qualified_for_tandem: row.bestScore > 0 && (idx + 1) <= cutSize,
      qualifying_points: null
    }));
  }

  function csvEscape(cell) {
    let text = cell == null ? '' : String(cell);
    // Guard against spreadsheet formula injection
    if (/^[=+\-@\t\r]/.test(text)) {
      text = "'" + text;
    }
    if (/[",\r\n]/.test(text)) {
      return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  function exportResultsCSV(session, rows) {
    const runCount = Math.max(1, Math.min(4, Number(session?.run_count) || 2));
    const headers = ['排名', '车号', '车手', '车型'];
    for (let i = 1; i <= runCount; i++) headers.push(`Run ${i} 均分`);
    headers.push('最高分', '次高分', '晋级追走');

    const lines = [headers.map(csvEscape).join(',')];
    for (const row of rows || []) {
      const summaries = Array.isArray(row.run_summaries) ? row.run_summaries : [];
      const line = [
        row.rank ?? '',
        row.driver_number ?? '',
        row.display_name ?? '',
        row.car_model ?? ''
      ];
      for (let i = 1; i <= runCount; i++) {
        const hit = summaries.find(r => Number(r.run_number) === i);
        line.push(hit ? Number(hit.average).toFixed(2) : '');
      }
      line.push(
        row.best_score != null ? Number(row.best_score).toFixed(2) : '',
        row.second_score != null ? Number(row.second_score).toFixed(2) : '',
        row.qualified_for_tandem ? '是' : '否'
      );
      lines.push(line.map(csvEscape).join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  /* ------------------------------------------------------------------------
   * Demo Sandbox Seed Data (isolated client-side only, zero network calls)
   * ------------------------------------------------------------------------ */
  function createDemoSeed() {
    const judges = [
      { id: 'judge-conon', username: 'CONON', display_name: 'CONON', is_chief: true, role: 'admin' },
      { id: 'judge-anxin', username: 'anxin', display_name: '安心', is_chief: false, role: 'admin' },
      { id: 'judge-mumu', username: 'mumu', display_name: '小木', is_chief: false, role: 'user' }
    ];

    const drivers = [
      { id: 'e-01', user_id: 'u-01', run_order: 1, driver_number: '07', display_name: '远门', username: 'yuanmen', car_model: 'BMW E92 M3' },
      { id: 'e-02', user_id: 'u-02', run_order: 2, driver_number: '23', display_name: '陈子豪', username: 'chenzh', car_model: 'Nissan S15' },
      { id: 'e-03', user_id: 'u-03', run_order: 3, driver_number: '88', display_name: '林夜', username: 'linye', car_model: 'Toyota GR86' },
      { id: 'e-04', user_id: 'u-04', run_order: 4, driver_number: '14', display_name: '小漂', username: 'xiaopiao', car_model: 'Nissan S14' },
      { id: 'e-05', user_id: 'u-05', run_order: 5, driver_number: '65', display_name: '王志龙', username: 'wangzl', car_model: 'Toyota JZX100' },
      { id: 'e-06', user_id: 'u-06', run_order: 6, driver_number: '19', display_name: '阿凯', username: 'akai', car_model: 'BMW E46' },
      { id: 'e-07', user_id: 'u-07', run_order: 7, driver_number: '52', display_name: '周扬', username: 'zhouyang', car_model: 'Mazda RX-7' },
      { id: 'e-08', user_id: 'u-08', run_order: 8, driver_number: '91', display_name: '阿哲', username: 'azhe', car_model: 'Nissan 350Z' },
      { id: 'e-09', user_id: 'u-09', run_order: 9, driver_number: '37', display_name: '陆川', username: 'luchuan', car_model: 'Toyota Supra' },
      { id: 'e-10', user_id: 'u-10', run_order: 10, driver_number: '007', display_name: 'kings007', username: 'kings007', car_model: 'BMW E36' }
    ].map(d => Object.assign({}, d, {
      event_id: DEMO_EVENT_ID,
      entry_status: 'active',
      manual_tiebreak_order: null,
      published_rank: null,
      published_best_score: null,
      published_second_score: null,
      published_run_summaries: null,
      qualified_for_tandem: null,
      qualifying_points: null
    }));

    const mk = (entryId, runNum, judgeId, line, angle, style, flag, comment) => {
      const f = flag || 'normal';
      const crit = f === 'normal' ? { line, angle, style } : {};
      const total = f === 'normal' ? round2(line + angle + style) : 0;
      return {
        id: `${entryId}-r${runNum}-${judgeId}`,
        event_id: DEMO_EVENT_ID,
        entry_id: entryId,
        run_number: runNum,
        judge_user_id: judgeId,
        criteria_scores: crit,
        total_score: total,
        run_flag: f,
        comment: comment || null,
        revision: 1,
        updated_at: '2026-12-11T13:10:00.000Z'
      };
    };

    const scores = [
      // #01 远门: Run1 avg 92.00, Run2 avg 89.00
      mk('e-01', 1, 'judge-conon', 32.5, 32.0, 27.5, 'normal', '入弯速度快，外侧贴线极稳'),
      mk('e-01', 1, 'judge-anxin', 32.0, 32.5, 27.5, 'normal', '角度饱满，过渡干脆'),
      mk('e-01', 1, 'judge-mumu', 32.5, 32.0, 27.5, 'normal', '节奏流畅'),
      mk('e-01', 2, 'judge-conon', 31.0, 31.0, 27.0),
      mk('e-01', 2, 'judge-anxin', 31.5, 30.5, 27.0),
      mk('e-01', 2, 'judge-mumu', 31.0, 31.0, 27.0),

      // #02 陈子豪: Run1 avg 87.50, Run2 avg 90.00
      mk('e-02', 1, 'judge-conon', 30.5, 31.0, 26.0),
      mk('e-02', 1, 'judge-anxin', 31.0, 30.5, 26.0),
      mk('e-02', 1, 'judge-mumu', 30.5, 30.5, 26.5),
      mk('e-02', 2, 'judge-conon', 32.0, 31.0, 27.0, 'normal', '后段大角度控车漂亮'),
      mk('e-02', 2, 'judge-anxin', 31.5, 31.5, 27.0),
      mk('e-02', 2, 'judge-mumu', 32.0, 31.0, 27.0),

      // #03 林夜: Run1 avg 88.00, Run2 zero spin
      mk('e-03', 1, 'judge-conon', 31.0, 30.5, 26.5),
      mk('e-03', 1, 'judge-anxin', 31.0, 31.0, 26.0),
      mk('e-03', 1, 'judge-mumu', 30.5, 31.0, 26.5),
      mk('e-03', 2, 'judge-conon', 0, 0, 0, 'zero_spin', 'T3 出弯反打失控'),
      mk('e-03', 2, 'judge-anxin', 0, 0, 0, 'zero_spin', 'T3 转身'),
      mk('e-03', 2, 'judge-mumu', 0, 0, 0, 'zero_spin'),

      // #04 小漂: Run1 avg 82.00; Run2 SPREAD WARNING (72 vs 86 vs 81 => spread 14.00 >= 10)
      mk('e-04', 1, 'judge-conon', 29.0, 28.5, 24.5),
      mk('e-04', 1, 'judge-anxin', 28.5, 29.0, 24.5),
      mk('e-04', 1, 'judge-mumu', 29.0, 28.5, 24.5),
      mk('e-04', 2, 'judge-conon', 24.0, 25.0, 23.0, 'normal', '内切过早，偏离外侧评分区'),
      mk('e-04', 2, 'judge-anxin', 30.0, 30.0, 26.0, 'normal', '速度不错，贴线尚可'),
      mk('e-04', 2, 'judge-mumu', 28.0, 28.5, 24.5, 'normal', '争议较大，建议主裁复看回放'),

      // #05 王志龙 & #06 阿凯: EXACT TIE (best 84.00, second 79.00) -> tests manual tie-break
      mk('e-05', 1, 'judge-conon', 29.5, 29.5, 25.0),
      mk('e-05', 1, 'judge-anxin', 29.5, 29.5, 25.0),
      mk('e-05', 1, 'judge-mumu', 29.5, 29.5, 25.0),
      mk('e-05', 2, 'judge-conon', 28.0, 27.5, 23.5),
      mk('e-05', 2, 'judge-anxin', 28.0, 27.5, 23.5),
      mk('e-05', 2, 'judge-mumu', 28.0, 27.5, 23.5),

      mk('e-06', 1, 'judge-conon', 29.5, 29.5, 25.0),
      mk('e-06', 1, 'judge-anxin', 29.5, 29.5, 25.0),
      mk('e-06', 1, 'judge-mumu', 29.5, 29.5, 25.0),
      mk('e-06', 2, 'judge-conon', 28.0, 27.5, 23.5),
      mk('e-06', 2, 'judge-anxin', 28.0, 27.5, 23.5),
      mk('e-06', 2, 'judge-mumu', 28.0, 27.5, 23.5),

      // #07 周扬: Run1 avg 76.50, Run2 avg 78.00
      mk('e-07', 1, 'judge-conon', 27.0, 26.5, 23.0),
      mk('e-07', 1, 'judge-anxin', 27.0, 26.5, 23.0),
      mk('e-07', 1, 'judge-mumu', 26.5, 27.0, 23.0),
      mk('e-07', 2, 'judge-conon', 27.5, 27.5, 23.0),
      mk('e-07', 2, 'judge-anxin', 27.5, 27.0, 23.5),
      mk('e-07', 2, 'judge-mumu', 27.5, 27.5, 23.0),

      // #08 阿哲: Run1 avg 71.00, Run2 zero offtrack
      mk('e-08', 1, 'judge-conon', 25.0, 24.5, 21.5),
      mk('e-08', 1, 'judge-anxin', 25.0, 24.5, 21.5),
      mk('e-08', 1, 'judge-mumu', 25.0, 24.5, 21.5),
      mk('e-08', 2, 'judge-conon', 0, 0, 0, 'zero_offtrack', '双轮出界'),
      mk('e-08', 2, 'judge-anxin', 0, 0, 0, 'zero_offtrack'),
      mk('e-08', 2, 'judge-mumu', 0, 0, 0, 'zero_offtrack'),

      // #09 陆川: 安心 & 小木 already scored; CONON pending (tests blind judging unlock + missing gate)
      mk('e-09', 1, 'judge-anxin', 28.0, 27.5, 23.5, 'normal', '首段走线稳'),
      mk('e-09', 1, 'judge-mumu', 27.5, 28.0, 23.0),
      mk('e-09', 2, 'judge-anxin', 29.0, 28.0, 24.0),
      mk('e-09', 2, 'judge-mumu', 28.5, 28.5, 23.5),

      // #10 kings007: 安心 & 小木 already scored; CONON pending
      mk('e-10', 1, 'judge-anxin', 26.0, 25.0, 22.0),
      mk('e-10', 1, 'judge-mumu', 26.0, 25.5, 22.0),
      mk('e-10', 2, 'judge-anxin', 0, 0, 0, 'zero_incomplete', '终点前拉直未完成'),
      mk('e-10', 2, 'judge-mumu', 0, 0, 0, 'zero_incomplete')
    ];

    return {
      version: 1,
      actorId: 'judge-conon',
      events: [
        {
          event_id: DEMO_EVENT_ID,
          title: '北京金港国际赛车场站',
          round_label: '2026 ROUND 5',
          track_name: '北京金港国际赛车场',
          event_date: '2026-12-11T12:00:00.000Z',
          event_status: 'published'
        }
      ],
      approved_users: judges.concat(drivers.map(d => ({
        id: d.user_id,
        username: d.username,
        display_name: d.display_name,
        role: 'user'
      }))),
      sessions: {
        [DEMO_EVENT_ID]: {
          event_id: DEMO_EVENT_ID,
          event_title: '北京金港国际赛车场站',
          round_label: '2026 ROUND 5',
          track_name: '北京金港国际赛车场',
          event_date: '2026-12-11T12:00:00.000Z',
          status: 'open',
          run_count: 2,
          scoring_mode: 'breakdown',
          criteria_schema: clone(DEFAULT_CRITERIA),
          blind_judging: true,
          require_vehicle_approved: true,
          cut_size: 8,
          judge_user_ids: judges.map(j => j.id),
          chief_judge_id: 'judge-conon',
          published_version: 0,
          published_at: null
        }
      },
      judges,
      entries: drivers,
      scores
    };
  }

  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: k => map.delete(k)
    };
  }

  function defaultStorage() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
      }
    } catch (_) {
      // Fallback to in-memory storage in restricted browsing contexts
    }
    return createMemoryStorage();
  }

  function normalizeRpcError(err) {
    const msg = String(err?.message || err || '未知错误');
    const code = String(err?.code || '');
    const missingRpc = code === 'PGRST202' || /could not find the function|does not exist|schema cache/i.test(msg);
    const networkErr = /failed to fetch|networkerror|load failed/i.test(msg);
    if (missingRpc) {
      return {
        code: code || 'RPC_NOT_INSTALLED',
        message: '数据库尚未安装排位打分模块 SQL（sql/2026-12-19-qualifying-scoring.sql）。',
        suggestDemo: true
      };
    }
    if (networkErr) {
      return {
        code: 'NETWORK_ERROR',
        message: '无法连接 Supabase 服务器，请检查网络环境或项目状态后重试。',
        suggestDemo: true
      };
    }
    return {
      code: code || 'RPC_ERROR',
      message: msg,
      suggestDemo: false
    };
  }

  /**
   * Dual-mode data adapter:
   * - demo: true  -> localStorage sandbox, zero Supabase requests
   * - demo: false -> Supabase RPC client
   */
  function createAdapter(options) {
    const opts = options || {};
    const demo = Boolean(opts.demo);
    const client = opts.client || null;
    const storage = opts.storage || defaultStorage();

    function readState() {
      try {
        const raw = storage.getItem(DEMO_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.sessions && Array.isArray(parsed.entries) && Array.isArray(parsed.scores)) {
            return parsed;
          }
        }
      } catch (_) {
        // Re-seed if stored payload is corrupted
      }
      const fresh = createDemoSeed();
      storage.setItem(DEMO_STORAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }

    function writeState(state) {
      storage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
      return state;
    }

    async function callRpc(name, args) {
      if (!client) {
        const e = new Error('Supabase 客户端未初始化。');
        e.code = 'NO_CLIENT';
        throw normalizeRpcError(e);
      }
      const { data, error } = await client.rpc(name, args || {});
      if (error) throw normalizeRpcError(error);
      return data;
    }

    if (demo) {
      return {
        isDemo: true,
        DEMO_EVENT_ID,
        demoGetActor() {
          const st = readState();
          return st.actorId || 'judge-conon';
        },
        demoSetActor(actorId) {
          const st = readState();
          st.actorId = actorId;
          writeState(st);
          return actorId;
        },
        demoGetJudges() {
          return clone(readState().judges);
        },
        resetDemoState() {
          const fresh = createDemoSeed();
          writeState(fresh);
          return clone(fresh);
        },
        getDemoState() {
          return clone(readState());
        },
        async judgeListMySessions() {
          const st = readState();
          const actor = st.actorId || 'judge-conon';
          return Object.values(st.sessions)
            .filter(s => s.judge_user_ids.includes(actor))
            .map(s => {
              const entries = st.entries.filter(e => e.event_id === s.event_id && e.entry_status === 'active');
              const mine = st.scores.filter(sc => sc.event_id === s.event_id && sc.judge_user_id === actor);
              return Object.assign({}, clone(s), {
                is_chief: s.chief_judge_id === actor,
                judge_count: s.judge_user_ids.length,
                total_entries: entries.length,
                my_submitted_count: mine.length
              });
            });
        },
        async judgeGetSessionSheet(eventId) {
          const st = readState();
          const session = st.sessions[eventId];
          if (!session) throw new Error('演示分站不存在。');
          const actor = st.actorId || 'judge-conon';
          if (!session.judge_user_ids.includes(actor)) {
            throw new Error('当前演示身份未指派为本分站裁判。');
          }
          const entries = st.entries
            .filter(e => e.event_id === eventId)
            .sort((a, b) => a.run_order - b.run_order)
            .map(e => Object.assign({}, clone(e), { is_self: e.user_id === actor }));
          const allScores = st.scores.filter(s => s.event_id === eventId);
          const visibleScores = filterSheetForJudge(session, entries, allScores, actor);
          const judges = st.judges.filter(j => session.judge_user_ids.includes(j.id)).map(clone);
          return {
            session: clone(session),
            judges,
            entries,
            scores: visibleScores,
            current_user_id: actor
          };
        },
        async judgeSubmitScore(payload) {
          const st = readState();
          const actor = st.actorId || 'judge-conon';
          const entry = st.entries.find(e => e.id === payload.p_entry_id);
          if (!entry) throw new Error('车手发车记录不存在。');
          const session = st.sessions[entry.event_id];
          if (!session || !session.judge_user_ids.includes(actor)) {
            throw new Error('无权给该分站打分。');
          }
          if (entry.user_id === actor) {
            throw new Error('禁止给自己参赛的记录打分。');
          }
          if (session.status !== 'open') {
            throw new Error(`当前状态为「${STATUS_LABELS[session.status] || session.status}」，不可修改分数。`);
          }
          const runNumber = Number(payload.p_run_number);
          if (runNumber < 1 || runNumber > Number(session.run_count)) {
            throw new Error('趟次超出配置范围。');
          }
          const validated = validateAndComputeScore({
            criteriaSchema: session.criteria_schema,
            scoringMode: session.scoring_mode,
            runFlag: payload.p_run_flag,
            criteriaScores: payload.p_criteria_scores,
            totalScore: payload.p_total_score,
            comment: payload.p_comment
          });
          if (!validated.valid) throw new Error(validated.error);

          const existing = st.scores.find(
            s => s.entry_id === entry.id && Number(s.run_number) === runNumber && s.judge_user_id === actor
          );
          const now = new Date().toISOString();
          let saved;
          if (existing) {
            existing.criteria_scores = validated.criteriaScores;
            existing.total_score = validated.total;
            existing.run_flag = validated.runFlag;
            existing.comment = validated.comment;
            existing.revision = (Number(existing.revision) || 1) + 1;
            existing.updated_at = now;
            saved = existing;
          } else {
            saved = {
              id: `${entry.id}-r${runNumber}-${actor}`,
              event_id: entry.event_id,
              entry_id: entry.id,
              run_number: runNumber,
              judge_user_id: actor,
              criteria_scores: validated.criteriaScores,
              total_score: validated.total,
              run_flag: validated.runFlag,
              comment: validated.comment,
              revision: 1,
              updated_at: now
            };
            st.scores.push(saved);
          }
          writeState(st);
          return { success: true, score: clone(saved) };
        },
        async adminListEvents() {
          const st = readState();
          return {
            events: st.events.map(ev => {
              const s = st.sessions[ev.event_id];
              return {
                event_id: ev.event_id,
                title: ev.title,
                round_label: ev.round_label,
                track_name: ev.track_name,
                event_date: ev.event_date,
                event_status: ev.event_status,
                has_session: Boolean(s),
                session_status: s ? s.status : 'unconfigured',
                judge_count: s ? s.judge_user_ids.length : 0,
                entry_count: st.entries.filter(e => e.event_id === ev.event_id).length,
                published_version: s ? s.published_version : 0
              };
            }),
            approved_users: clone(st.approved_users)
          };
        },
        async adminGetOverview(eventId) {
          const st = readState();
          const session = st.sessions[eventId];
          if (!session) throw new Error('演示分站不存在。');
          return {
            session: clone(session),
            judges: st.judges.filter(j => session.judge_user_ids.includes(j.id)).map(clone),
            entries: st.entries.filter(e => e.event_id === eventId).sort((a, b) => a.run_order - b.run_order).map(clone),
            scores: st.scores.filter(s => s.event_id === eventId).map(clone)
          };
        },
        async adminUpsertSession(payload) {
          const st = readState();
          const session = st.sessions[payload.p_event_id];
          if (!session) throw new Error('演示分站不存在。');
          const nextStatus = payload.p_status || session.status;
          if (nextStatus === 'published' && session.status !== 'published') {
            throw new Error('请通过「正式发布」按钮发布成绩。');
          }
          if (session.status === 'published' && (nextStatus === 'open' || nextStatus === 'locked')) {
            if (!String(payload.p_reason || '').trim() || String(payload.p_reason).trim().length < 3) {
              throw new Error('解锁已发布分站必须填写至少 3 个字的原因。');
            }
          }
          const judges = Array.isArray(payload.p_judge_user_ids) ? payload.p_judge_user_ids : session.judge_user_ids;
          if ((nextStatus === 'open' || nextStatus === 'locked') && !judges.length) {
            throw new Error('至少需要指派 1 位裁判。');
          }
          session.status = nextStatus;
          if (payload.p_run_count != null) session.run_count = Number(payload.p_run_count);
          if (payload.p_scoring_mode) session.scoring_mode = payload.p_scoring_mode;
          if (payload.p_criteria_schema) session.criteria_schema = clone(payload.p_criteria_schema);
          if (payload.p_blind_judging != null) session.blind_judging = Boolean(payload.p_blind_judging);
          if (payload.p_require_vehicle_approved != null) session.require_vehicle_approved = Boolean(payload.p_require_vehicle_approved);
          if (payload.p_cut_size != null) session.cut_size = Number(payload.p_cut_size);
          session.judge_user_ids = judges.slice();
          if (payload.p_chief_judge_id !== undefined) session.chief_judge_id = payload.p_chief_judge_id;
          writeState(st);
          return { success: true, status: session.status, event_id: session.event_id };
        },
        async adminSyncEntries(eventId) {
          const st = readState();
          const count = st.entries.filter(e => e.event_id === eventId).length;
          return { success: true, synced_count: count };
        },
        async adminReorderEntries(eventId, orderedEntryIds, mode) {
          const st = readState();
          const field = mode === 'manual_tiebreak' ? 'manual_tiebreak_order' : 'run_order';
          (orderedEntryIds || []).forEach((id, idx) => {
            const target = st.entries.find(e => e.id === id && e.event_id === eventId);
            if (target) target[field] = idx + 1;
          });
          writeState(st);
          return { success: true, updated: (orderedEntryIds || []).length };
        },
        async adminPublishResults(eventId, expectedVersion, manualOrder) {
          const st = readState();
          const session = st.sessions[eventId];
          if (!session) throw new Error('演示分站不存在。');
          if (session.published_version !== Number(expectedVersion)) {
            throw new Error('版本已变化，请刷新后再发布。');
          }
          if (session.status !== 'locked') {
            throw new Error('发布前必须先点击「锁定打分」。');
          }
          const entries = st.entries.filter(e => e.event_id === eventId);
          const scores = st.scores.filter(s => s.event_id === eventId);
          const board = aggregateQualifyingBoard(session, entries, scores);
          if (board.summary.missingSlotCount > 0) {
            throw new Error(`尚有 ${board.summary.missingSlotCount} 项裁判打分未完成，不能发布。`);
          }
          if (Array.isArray(manualOrder) && manualOrder.length) {
            manualOrder.forEach((id, idx) => {
              const target = st.entries.find(e => e.id === id && e.event_id === eventId);
              if (target) target.manual_tiebreak_order = idx + 1;
            });
          }
          const publishedRows = buildPublishedRows(session, board, manualOrder);
          const now = new Date().toISOString();
          for (const row of publishedRows) {
            const target = st.entries.find(e => e.id === row.entry_id);
            if (!target) continue;
            target.published_rank = row.rank;
            target.published_best_score = row.best_score;
            target.published_second_score = row.second_score;
            target.published_run_summaries = row.run_summaries;
            target.qualified_for_tandem = row.qualified_for_tandem;
            target.published_at = now;
          }
          session.status = 'published';
          session.published_version = (Number(session.published_version) || 0) + 1;
          session.published_at = now;
          writeState(st);
          return {
            success: true,
            published_version: session.published_version,
            ranked_count: publishedRows.length
          };
        },
        async listPublishedEvents() {
          const st = readState();
          return Object.values(st.sessions)
            .filter(s => s.status === 'published')
            .map(clone);
        },
        async getPublicResults(eventId) {
          const st = readState();
          const session = st.sessions[eventId];
          if (!session || session.status !== 'published') {
            return { published: false, rows: [] };
          }
          const rows = st.entries
            .filter(e => e.event_id === eventId && e.published_rank != null)
            .sort((a, b) => a.published_rank - b.published_rank)
            .map(e => ({
              rank: e.published_rank,
              driver_number: e.driver_number,
              display_name: e.display_name,
              car_model: e.car_model,
              best_score: e.published_best_score,
              second_score: e.published_second_score,
              run_summaries: e.published_run_summaries,
              qualified_for_tandem: e.qualified_for_tandem,
              qualifying_points: e.qualifying_points
            }));
          return { published: true, session: clone(session), rows };
        },
        async getMyResults() {
          return [];
        }
      };
    }

    return {
      isDemo: false,
      DEMO_EVENT_ID,
      async judgeListMySessions() { return callRpc('judge_list_my_sessions', {}); },
      async judgeGetSessionSheet(eventId) { return callRpc('judge_get_session_sheet', { p_event_id: eventId }); },
      async judgeSubmitScore(payload) { return callRpc('judge_submit_score', payload); },
      async adminListEvents() { return callRpc('admin_list_qualifying_events', {}); },
      async adminGetOverview(eventId) { return callRpc('admin_get_qualifying_overview', { p_event_id: eventId }); },
      async adminUpsertSession(payload) { return callRpc('admin_upsert_qualifying_session', payload); },
      async adminSyncEntries(eventId, requireVehicleApproved) {
        return callRpc('admin_sync_qualifying_entries', {
          p_event_id: eventId,
          p_require_vehicle_approved: requireVehicleApproved !== false
        });
      },
      async adminReorderEntries(eventId, orderedEntryIds, mode) {
        return callRpc('admin_reorder_qualifying_entries', {
          p_event_id: eventId,
          p_ordered_entry_ids: orderedEntryIds,
          p_mode: mode || 'run_order'
        });
      },
      async adminPublishResults(eventId, expectedVersion, manualOrder, reason) {
        return callRpc('admin_publish_qualifying_results', {
          p_event_id: eventId,
          p_expected_version: expectedVersion,
          p_manual_order: manualOrder || null,
          p_reason: reason || null
        });
      },
      async listPublishedEvents() { return callRpc('qualifying_list_published_events', {}); },
      async getPublicResults(eventId) { return callRpc('qualifying_get_public_results', { p_event_id: eventId }); },
      async getMyResults() { return callRpc('qualifying_get_my_results', {}); }
    };
  }

  return Object.freeze({
    DEMO_STORAGE_KEY,
    DEMO_EVENT_ID,
    SPREAD_WARNING_THRESHOLD,
    DEFAULT_CRITERIA,
    RUN_FLAGS,
    RUN_FLAG_LABELS,
    STATUS_LABELS,
    round2,
    fmtScore,
    normalizeCriteria,
    validateAndComputeScore,
    filterSheetForJudge,
    aggregateQualifyingBoard,
    buildPublishedRows,
    exportResultsCSV,
    createDemoSeed,
    createAdapter,
    normalizeRpcError
  });
});
