/* CSDC shared navigation v2.0 & footer year sync */
(() => {
  'use strict';

  const groups = [
    { label: '首页', href: 'index.html' },
    {
      label: '赛事',
      items: [
        ['赛事安排', 'schedule.html'],
        ['分站报名', 'registration.html'],
        ['车检', 'inspection.html'],
        ['年度车手 TOP 10', 'top10.html'],
        ['赛事历史', 'history.html']
      ]
    },
    { label: '车手列表', href: 'drivers.html' },
    { label: '资源下载', href: 'resources.html' },
    { label: '公告与新闻', href: 'news.html' },
    {
      label: '更多',
      items: [
        ['赞助商', 'sponsors.html'],
        ['赛会介绍', 'organization.html']
      ]
    }
  ];

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function chevronIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'csdc-nav-chevron');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M2.5 4.5 6 8l3.5-3.5');
    svg.appendChild(path);
    return svg;
  }

  function menuIcon(open) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', open ? 'M4 4l10 10M14 4 4 14' : 'M2.5 4.5h13M2.5 9h13M2.5 13.5h13');
    svg.appendChild(path);
    return svg;
  }

  function syncYear() {
    const year = String(new Date().getFullYear());
    document.querySelectorAll('.year').forEach(el => {
      el.textContent = year;
    });
  }

  function initScrollSpine(header) {
    if (!header || document.querySelector('.scroll-spine')) return;
    const spine = document.createElement('div');
    spine.className = 'scroll-spine';
    spine.setAttribute('aria-hidden', 'true');
    header.insertAdjacentElement('afterend', spine);

    const nativeTimeline = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('animation-timeline: scroll()');
    if (nativeTimeline) return;

    let ticking = false;
    const syncProgress = () => {
      ticking = false;
      const doc = document.documentElement;
      const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
      const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
      spine.style.setProperty('--scroll-progress', ratio.toFixed(4));
    };

    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(syncProgress);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', syncProgress, { passive: true });
    syncProgress();
  }

  function initScrollReveal() {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let observer = null;

    const autoTagBelowFold = () => {
      const vh = window.innerHeight || 900;
      const candidates = document.querySelectorAll(
        'main > .section, .news-card, .sponsor-card, .resource-card, .drivers-list .driver-card'
      );
      candidates.forEach((el, idx) => {
        if (el.hasAttribute('data-reveal') || el.classList.contains('is-revealed')) return;
        const rect = el.getBoundingClientRect();
        if (rect.top > vh * 0.92) {
          el.setAttribute('data-reveal', '');
          if (!el.matches('.section')) {
            el.style.setProperty('--reveal-delay', `${(idx % 4) * 55}ms`);
          }
        }
      });
    };

    const refresh = () => {
      autoTagBelowFold();
      const targets = document.querySelectorAll('[data-reveal]:not(.is-revealed)');
      if (!targets.length) return;
      if (reduced || typeof IntersectionObserver === 'undefined') {
        targets.forEach(el => el.classList.add('is-revealed'));
        return;
      }
      if (!observer) {
        observer = new IntersectionObserver(entries => {
          entries.forEach(entry => {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-revealed');
              observer.unobserve(entry.target);
            }
          });
        }, { threshold: 0.04, rootMargin: '0px 0px -5% 0px' });
      }
      const vh = window.innerHeight || 900;
      targets.forEach(el => {
        const rect = el.getBoundingClientRect();
        if (rect.top < vh * 0.96 && rect.bottom > 0) {
          el.classList.add('is-revealed');
        } else {
          observer.observe(el);
        }
      });
    };

    const onScrollRevealCheck = () => {
      const pending = document.querySelectorAll('[data-reveal]:not(.is-revealed)');
      if (!pending.length) return;
      const vh = window.innerHeight || 900;
      pending.forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.top < vh * 0.96 && r.bottom > 0) {
          el.classList.add('is-revealed');
          if (observer) observer.unobserve(el);
        }
      });
    };
    window.addEventListener('scroll', onScrollRevealCheck, { passive: true });
    window.addEventListener('resize', onScrollRevealCheck, { passive: true });

    window.CSDCRevealRefresh = refresh;
    refresh();
  }

  function init() {
    document.documentElement.classList.add('js');
    syncYear();

    const header = document.querySelector('.site-header');
    if (!header) {
      initScrollReveal();
      return;
    }

    initScrollSpine(header);

    header.querySelector('.nav')?.remove();
    header.querySelector('.menu-toggle')?.remove();

    const nav = document.createElement('nav');
    nav.className = 'nav csdc-nav';
    nav.id = 'csdc-main-nav';
    nav.setAttribute('aria-label', '网站主导航');

    const current = decodeURIComponent(location.pathname.split('/').pop() || 'index.html');

    for (const group of groups) {
      if (group.href) {
        const a = document.createElement('a');
        a.href = group.href;
        a.textContent = group.label;
        if (current === group.href) {
          a.classList.add('active');
          a.setAttribute('aria-current', 'page');
        }
        nav.append(a);
        continue;
      }

      const wrap = document.createElement('div');
      wrap.className = 'csdc-nav-group';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'csdc-nav-trigger';
      btn.setAttribute('aria-expanded', 'false');
      btn.append(document.createTextNode(group.label), chevronIcon());

      const menu = document.createElement('div');
      menu.className = 'csdc-nav-dropdown';

      let active = false;
      for (const [label, url] of group.items) {
        if (!url) {
          const span = document.createElement('span');
          span.className = 'csdc-nav-unavailable';
          span.textContent = label;
          menu.append(span);
          continue;
        }
        const a = document.createElement('a');
        a.href = url;
        a.textContent = label;
        if (current === url) {
          a.classList.add('active');
          a.setAttribute('aria-current', 'page');
          active = true;
        }
        menu.append(a);
      }

      if (active) btn.classList.add('active');
      wrap.append(btn, menu);
      nav.append(wrap);

      btn.addEventListener('click', () => {
        const opened = wrap.classList.contains('is-open');
        closeGroups();
        wrap.classList.toggle('is-open', !opened);
        btn.setAttribute('aria-expanded', String(!opened));
      });

      wrap.addEventListener('mouseenter', () => {
        if (matchMedia('(hover:hover) and (min-width: 981px)').matches) {
          closeGroups();
          wrap.classList.add('is-open');
          btn.setAttribute('aria-expanded', 'true');
        }
      });

      wrap.addEventListener('mouseleave', () => {
        if (matchMedia('(hover:hover) and (min-width: 981px)').matches) {
          wrap.classList.remove('is-open');
          btn.setAttribute('aria-expanded', 'false');
        }
      });

      wrap.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          wrap.classList.remove('is-open');
          btn.setAttribute('aria-expanded', 'false');
          btn.focus();
        }
      });
    }

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'menu-toggle csdc-menu-toggle';
    toggle.setAttribute('aria-label', '打开导航菜单');
    toggle.setAttribute('aria-controls', 'csdc-main-nav');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.append(menuIcon(false));

    const auth = header.querySelector('.auth-nav-link');
    const host = auth?.parentNode || header.querySelector('.header-inner') || header;
    if (auth && auth.parentNode === host) {
      host.insertBefore(nav, auth);
      host.insertBefore(toggle, auth);
    } else {
      host.append(nav, toggle);
    }

    function closeGroups() {
      nav.querySelectorAll('.csdc-nav-group.is-open').forEach(w => {
        w.classList.remove('is-open');
        w.querySelector('button')?.setAttribute('aria-expanded', 'false');
      });
    }

    function setMobileOpen(open) {
      nav.classList.toggle('nav-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
      toggle.replaceChildren(menuIcon(open));
      if (!open) closeGroups();
    }

    toggle.addEventListener('click', () => {
      setMobileOpen(!nav.classList.contains('nav-open'));
    });

    document.addEventListener('click', e => {
      if (!nav.contains(e.target)) closeGroups();
      if (!header.contains(e.target) && nav.classList.contains('nav-open')) {
        setMobileOpen(false);
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        closeGroups();
        if (nav.classList.contains('nav-open')) setMobileOpen(false);
      }
    });

    initScrollReveal();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
