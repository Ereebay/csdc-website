/* CSDC TOP10 Public Leaderboard & Equipment Archive (top10.html) */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const tabs = Array.from(document.querySelectorAll('.top10-year-tab'));
  const title = document.getElementById('top10-section-title');
  const status = document.getElementById('top10-status');
  const content = document.getElementById('top10-content');
  const allSeasons = Array.isArray(window.CSDCTop10Data) ? window.CSDCTop10Data : [];
  const rankClasses = ['first', 'second', 'third'];
  const rankLabels = { 1: '★ 年度冠军', 2: '第 2 名', 3: '第 3 名' };
  let databaseSeasons = null;
  let activeYear = '2024';

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[char]));
  }

  function renderEquipmentSection(sectionTitle, equipment, fields) {
    const values = fields.map(field => {
      const value = equipment && equipment[field.key];
      if (value === undefined || value === null || String(value).trim() === '') return '';
      return `<dt>${escapeHTML(field.label)}</dt><dd>${escapeHTML(value)}</dd>`;
    }).filter(Boolean);

    const description = equipment && equipment.description
      ? `<p class="top10-equipment-description">${escapeHTML(equipment.description)}</p>` : '';

    const imageItems = equipment && Array.isArray(equipment.images) ? equipment.images : [];
    const images = imageItems.map(image => {
      if (!image || typeof image.src !== 'string') return '';
      const src = image.src.trim();
      if (!src || /^(javascript|data):/i.test(src)) return '';
      return `<figure class="top10-equipment-image"><img loading="lazy" src="${escapeHTML(src)}" alt="${escapeHTML(image.alt || (sectionTitle + '照片'))}"><figcaption>${escapeHTML(image.caption || sectionTitle)}</figcaption></figure>`;
    }).join('');

    if (!values.length && !description && !images) return '';
    return `<section class="top10-equipment-section"><h4>${escapeHTML(sectionTitle)}</h4>${
      values.length ? `<dl class="top10-equipment-fields">${values.join('')}</dl>` : ''
    }${description}${images ? `<div class="top10-equipment-images">${images}</div>` : ''}</section>`;
  }

  const equipmentCategories = [
    {
      key: 'wheel',
      title: '基座与方向盘',
      fields: [
        { key: 'baseType', label: '基座类型' },
        { key: 'brand', label: '品牌' },
        { key: 'model', label: '型号' },
        { key: 'torque', label: '峰值扭矩' },
        { key: 'wheelModel', label: '方向盘型号' }
      ]
    },
    {
      key: 'pedals',
      title: '踏板',
      fields: [
        { key: 'brand', label: '品牌' },
        { key: 'model', label: '型号' },
        { key: 'type', label: '类型' },
        { key: 'loadCell', label: '负载传感器' },
        { key: 'clutch', label: '离合器配置' }
      ]
    },
    {
      key: 'shifterHandbrake',
      title: '排挡与手刹',
      fields: [
        { key: 'shifterBrand', label: '排挡品牌' },
        { key: 'shifterModel', label: '排挡型号' },
        { key: 'shifterType', label: '排挡类型' },
        { key: 'handbrakeBrand', label: '手刹品牌' },
        { key: 'handbrakeModel', label: '手刹型号' },
        { key: 'handbrakeType', label: '手刹类型' }
      ]
    },
    {
      key: 'pc',
      title: '电脑与显示设备',
      fields: [
        { key: 'gpu', label: '显卡' },
        { key: 'cpu', label: '处理器' },
        { key: 'memory', label: '内存' },
        { key: 'monitor', label: '显示器' },
        { key: 'displaySetup', label: '显示方案' }
      ]
    },
    {
      key: 'software',
      title: '游戏与软件设置',
      fields: [
        { key: 'game', label: '游戏' },
        { key: 'cmVersion', label: 'CM 版本' },
        { key: 'cspVersion', label: 'CSP 版本' },
        { key: 'wheelSoftware', label: '基座驱动' },
        { key: 'rotation', label: '转向角度' },
        { key: 'forceFeedback', label: '力反馈设置' }
      ]
    }
  ];

  function renderSeason(year) {
    activeYear = String(year);
    const season = (databaseSeasons || allSeasons).find(item => String(item.year) === String(year));
    if (title) title.textContent = `${year} 年度榜单`;
    tabs.forEach(tab => tab.setAttribute('aria-pressed', tab.dataset.year === String(year) ? 'true' : 'false'));

    if (!season || season.status !== 'final' || !Array.isArray(season.drivers) || season.drivers.length === 0) {
      if (status) {
        status.textContent = Number(year) === 2026 ? '成绩待更新' : '历史数据整理中';
        status.classList.remove('is-final');
      }
      if (content) {
        content.innerHTML = `<div class="top10-empty"><h3>${
          Number(year) === 2026 ? '本赛季成绩待更新' : '历史成绩整理中'
        }</h3><p>该年度的官方车手排名尚未录入。待核实官方成绩后，将在这里展示年度前三名领奖台及完整 TOP 10 积分榜。</p></div>`;
      }
      return;
    }

    const sortedDrivers = season.drivers.slice().sort((a, b) => Number(a.rank) - Number(b.rank)).slice(0, 10);
    if (status) {
      status.textContent = '官方最终排名';
      status.classList.add('is-final');
    }

    const podium = sortedDrivers
      .filter(driver => Number(driver.rank) >= 1 && Number(driver.rank) <= 3)
      .sort((a, b) => ({ 2: 0, 1: 1, 3: 2 }[Number(a.rank)] - { 2: 0, 1: 1, 3: 2 }[Number(b.rank)]));

    const podiumHTML = podium.length ? `<div class="top10-podium">${podium.map(driver => {
      const rank = Number(driver.rank);
      const rankCls = rankClasses[rank - 1] || '';
      const riserNum = String(rank).padStart(2, '0');
      const rankTag = rank === 1 ? `★ ${year} 年度冠军` : (rankLabels[rank] || `第 ${rank} 名`);
      return `<article class="top10-podium-card ${rankCls}">
        <div class="top10-podium-box">
          <p class="top10-rank-medal">${escapeHTML(rankTag)}</p>
          <p class="top10-driver-name">${escapeHTML(driver.name || '待填写')}</p>
          <p class="top10-points">${escapeHTML(driver.points ?? '—')}</p>
          <p class="top10-points-label">年度总积分</p>
        </div>
        <div class="top10-podium-riser" aria-hidden="true">${riserNum}</div>
      </article>`;
    }).join('')}</div>` : '';

    const driverCards = sortedDrivers.map(driver => {
      const equipment = databaseSeasons ? (driver.equipment || {}) : {};
      const sections = equipmentCategories
        .map(category => renderEquipmentSection(category.title, equipment[category.key], category.fields))
        .filter(Boolean)
        .join('');
      const otherSettings = equipment.otherSettings
        ? `<section class="top10-equipment-section"><h4>其他设置与说明</h4><p class="top10-equipment-description">${escapeHTML(equipment.otherSettings)}</p></section>`
        : '';
      const updated = equipment.updatedAt
        ? `<p class="top10-equipment-updated">资料更新：${escapeHTML(equipment.updatedAt)}</p>`
        : '';
      const detailContent = sections || otherSettings
        ? `<div class="top10-equipment-grid">${sections}${otherSettings}</div>${updated}`
        : '<div class="top10-equipment-empty">这位车手尚未提供设备或调校资料。资料补充后，将在这里展示基座、踏板、排挡与手刹、电脑配置，以及 CM / CSP 和游戏内设置。</div>';

      return `<details class="top10-driver-card">
        <summary class="top10-driver-summary">
          <span class="top10-driver-rank">#${escapeHTML(driver.rank)}</span>
          <span class="top10-driver-summary-name">${escapeHTML(driver.name || '待填写')}</span>
          <span class="top10-driver-summary-points">${escapeHTML(driver.points ?? '—')}<small>年度积分</small></span>
          <span class="top10-expand-label">查看设备</span>
        </summary>
        <div class="top10-equipment">
          <p class="top10-equipment-intro">车手设备与调校档案 · 以下内容以车手实际提交的信息为准。</p>
          ${detailContent}
        </div>
      </details>`;
    }).join('');

    if (content) {
      content.innerHTML = `${podiumHTML}<div class="top10-driver-list" aria-label="年度 TOP 10 车手及设备档案">${driverCards}</div>`;
    }
  }

  tabs.forEach(tab => tab.addEventListener('click', () => renderSeason(tab.dataset.year)));
  renderSeason(2024);

  async function loadPublicLeaderboard() {
    try {
      const client = window.getCSDCSupabaseClient?.();
      if (!client) throw new Error('Supabase 未初始化');

      const { data, error } = await client.rpc('top10_get_public_leaderboard');
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('榜单返回格式异常');

      const seasons = new Map();
      for (const row of data) {
        const year = Number(row.season_year);
        if (!Number.isInteger(year) || !Number.isInteger(Number(row.rank))) continue;
        if (!seasons.has(year)) seasons.set(year, { year, status: 'final', drivers: [] });
        const equipment = row.profile_data && typeof row.profile_data === 'object' && !Array.isArray(row.profile_data)
          ? { ...row.profile_data } : {};
        if (row.profile_updated_at) equipment.updatedAt = String(row.profile_updated_at).slice(0, 10);
        seasons.get(year).drivers.push({
          identityId: row.identity_id,
          rank: Number(row.rank),
          name: row.identity_name,
          points: row.points,
          equipment
        });
      }

      databaseSeasons = Array.from(seasons.values());
      const years = new Set([...tabs.map(tab => Number(tab.dataset.year)), ...seasons.keys()]);
      const tabHost = document.getElementById('top10-year-tabs');
      if (tabHost) {
        tabHost.replaceChildren();
        for (const year of [...years].sort((a, b) => a - b)) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'top10-year-tab';
          button.dataset.year = String(year);
          button.textContent = String(year);
          button.addEventListener('click', () => renderSeason(year));
          tabHost.appendChild(button);
        }
        tabs.splice(0, tabs.length, ...tabHost.querySelectorAll('.top10-year-tab'));
      }
      renderSeason(activeYear);
    } catch (error) {
      console.warn('TOP10 数据库读取失败，使用静态排名备用显示：', error);
      const note = document.getElementById('top10-data-notice');
      if (note) note.textContent = '当前暂时无法连接最新设备档案，以下仅显示备用历史排名；设备资料暂不展示。';
      renderSeason(activeYear);
    }
  }

  loadPublicLeaderboard();
});
