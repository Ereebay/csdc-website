/* CSDC Vehicle Inspection Submission (inspection.html) */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const client = window.getCSDCSupabaseClient?.() || window.CSDCAuth?.client || null;

  const fields = [
    ['car_model', '车型'],
    ['car_folder_name', '车辆文件名'],
    ['aero', 'AERO'],
    ['drivetrains', 'Drivetrains'],
    ['engines', 'Engines'],
    ['fuel_placement', 'Fuel Placement'],
    ['physics', 'Physics']
  ];

  let user = null;
  let events = [];
  let reviews = [];
  let numbers = [];
  let eligible = false;
  let busy = false;

  const statusMap = {
    pending: '等待管理员审核',
    approved: '已通过（不可修改）',
    rejected: '已驳回（可重新提交）'
  };

  function msg(text, ok = false) {
    const el = $('inspection-msg');
    if (!el) return;
    el.hidden = false;
    el.className = 'inspection-msg' + (ok ? ' ok' : '');
    el.textContent = text;
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value || '—';
  }

  function appendOption(select, label, value) {
    const option = document.createElement('option');
    option.textContent = label;
    option.value = value;
    select.append(option);
  }

  function selectedEvent() {
    return events.find(e => e.id === $('inspection-event').value);
  }

  function draw() {
    const ev = selectedEvent();
    const review = reviews.find(x => x.event_id === ev?.id);
    const num = numbers.find(x => x.season_id === ev?.season_id);

    setText('inspection-number', num?.driver_number || '尚无已审核车号');
    setText('inspection-status', review ? (statusMap[review.review_status] || review.review_status) : '尚未提交');

    const reasonBox = $('inspection-rejection-reason');
    if (reasonBox) {
      if (review?.review_status === 'rejected') {
        reasonBox.hidden = false;
        reasonBox.textContent = '驳回原因：' + (String(review.rejection_reason || '').trim() || '暂未读取到驳回原因，请联系管理员核实。');
      } else {
        reasonBox.hidden = true;
        reasonBox.textContent = '';
      }
    }

    for (const [key] of fields) {
      const el = $('field-' + key);
      if (!el) continue;
      el.value = review?.[key] || '';
      el.disabled = !eligible || !ev || !num || (!!review && review.review_status !== 'rejected') || busy;
    }

    const canSubmit = eligible && !!ev && !!num && (!review || review.review_status === 'rejected') && !busy;
    const submitBtn = $('inspection-submit');
    if (submitBtn) {
      submitBtn.disabled = !canSubmit;
      submitBtn.textContent = review?.review_status === 'rejected' ? '重新提交车辆数据' : '提交车辆数据';
    }
  }

  async function load() {
    if (!client) {
      msg('Supabase 初始化失败');
      return;
    }
    try {
      const { data: auth, error: authErr } = await client.auth.getUser();
      if (authErr) throw authErr;
      user = auth.user;
      if (!user) {
        msg('请先登录并获得正式车手资格。');
        location.href = 'login.html';
        return;
      }

      const [pr, dr, ev, re, nu, co] = await Promise.all([
        client.from('profiles').select('display_name,username,account_status').eq('id', user.id).maybeSingle(),
        client.from('drivers').select('driver_status').eq('user_id', user.id).maybeSingle(),
        client.from('events').select('id,title,season_id,status').in('status', ['published', 'closed', 'completed']),
        client.from('event_vehicle_reviews').select('event_id,review_status,car_model,car_folder_name,aero,drivetrains,engines,fuel_placement,physics,rejection_reason').eq('user_id', user.id),
        client.from('driver_season_numbers').select('season_id,driver_number').eq('user_id', user.id),
        client.from('inspection_contacts').select('qq_number,wechat_id,qq_contact_name,wechat_contact_name,instructions').eq('id', 1).maybeSingle()
      ]);

      for (const result of [pr, dr, ev, re, nu, co]) {
        if (result.error) throw result.error;
      }

      eligible = pr.data?.account_status === 'approved' && dr.data?.driver_status === 'approved';
      setText('inspection-driver', pr.data?.display_name || pr.data?.username || '—');
      events = ev.data || [];
      reviews = re.data || [];
      numbers = nu.data || [];

      const contacts = co.data || {};
      setText('inspection-qq', contacts.qq_number ? contacts.qq_number + (contacts.qq_contact_name ? '（' + contacts.qq_contact_name + '）' : '') : '待公布（车检员待定）');
      setText('inspection-wechat', contacts.wechat_id ? contacts.wechat_id + (contacts.wechat_contact_name ? '（' + contacts.wechat_contact_name + '）' : '') : '待公布（车检员待定）');
      setText('inspection-instructions', contacts.instructions || '');

      const sel = $('inspection-event');
      const old = sel.value;
      sel.replaceChildren();
      appendOption(sel, '请选择已通过报名的分站', '');

      const regs = await client.from('registrations').select('event_id,status').eq('user_id', user.id);
      if (regs.error) throw regs.error;
      const approved = new Set((regs.data || []).filter(r => r.status === 'approved').map(r => r.event_id));
      events = events.filter(e => approved.has(e.id));

      for (const e of events) appendOption(sel, e.title, e.id);
      if (events.some(e => e.id === old)) sel.value = old;
      else if (events.length === 1) sel.value = events[0].id;

      if (!eligible) msg('账号或正式车手资格尚未审核通过。');
      else if (!events.length) msg('暂无已通过报名的分站赛事。');
      draw();
    } catch (e) {
      msg('加载失败：' + e.message);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const reasonBox = document.createElement('p');
    reasonBox.id = 'inspection-rejection-reason';
    reasonBox.className = 'inspection-msg';
    reasonBox.hidden = true;
    reasonBox.style.marginTop = '14px';
    reasonBox.style.whiteSpace = 'pre-wrap';
    reasonBox.style.overflowWrap = 'anywhere';
    reasonBox.setAttribute('role', 'status');
    $('inspection-status')?.closest('.inspection-identity')?.after(reasonBox);

    const host = $('inspection-fields');
    if (host) {
      const base = document.createElement('section');
      const technical = document.createElement('section');
      const basicGrid = document.createElement('div');
      base.className = 'inspection-field-group';
      technical.className = 'inspection-field-group';
      basicGrid.className = 'inspection-basic-grid';

      const basicTitle = document.createElement('h3');
      const technicalTitle = document.createElement('h3');
      basicTitle.textContent = '车辆基本信息';
      technicalTitle.textContent = '车辆技术数据';
      base.append(basicTitle, basicGrid);
      technical.append(technicalTitle);

      for (const [key, label] of fields) {
        const wrap = document.createElement('div');
        const l = document.createElement('label');
        const isBasic = key === 'car_model' || key === 'car_folder_name';
        const field = document.createElement(isBasic ? 'input' : 'textarea');

        l.textContent = label + '（必填）';
        l.htmlFor = 'field-' + key;
        field.id = 'field-' + key;
        field.name = key;
        field.required = true;
        field.maxLength = 200;

        if (isBasic) {
          field.type = 'text';
          field.autocomplete = 'off';
          field.placeholder = key === 'car_model' ? '例如 BMW E92' : '例如 bmw_e92_drift';
          if (key === 'car_folder_name') {
            field.setAttribute('aria-describedby', 'inspection-folder-hint');
          }
        } else {
          field.rows = 3;
          field.placeholder = '请输入 ' + label + ' 数据';
        }
        wrap.append(l, field);
        (isBasic ? basicGrid : technical).append(wrap);
      }

      const hint = document.createElement('p');
      hint.id = 'inspection-folder-hint';
      hint.className = 'inspection-field-hint';
      hint.textContent = '车辆文件名填写 Assetto Corsa 中车辆 MOD 的文件夹名称，不需要上传文件。';
      base.append(hint);
      host.append(base, technical);
    }

    $('inspection-event')?.addEventListener('change', draw);
    $('inspection-form')?.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (busy) return;
      const e = selectedEvent();
      if (!e) return;
      const args = { p_event_id: e.id };
      for (const [key] of fields) args['p_' + key] = $('field-' + key).value.trim();
      if (Object.values(args).some(v => !v || String(v).length > 200)) {
        msg('请填写完整的七项车辆资料（每项最多 200 字）');
        return;
      }
      if (!confirm('确认提交「' + e.title + '」的车辆数据？待审核时不可修改。')) return;
      busy = true;
      draw();
      try {
        const { error } = await client.rpc('submit_event_vehicle_review', args);
        if (error) throw error;
        msg('车辆数据已提交，等待管理员审核。请通过指定 QQ／微信发送车辆文件。', true);
        await load();
      } catch (ex) {
        msg('提交失败：' + ex.message);
      } finally {
        busy = false;
        draw();
      }
    });

    load();
  });
})();
