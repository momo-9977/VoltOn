/**
 * NexoBet Secret Admin Panel - Core Shared Library (NexoAdminBG/adminCommon.js)
 */
(function (window) {
  'use strict';

  const API_BASE = '/api/nexoadmin';
  const TOKEN_KEYS = ['nexoadmin_token', 'nexo_admin_token', 'admin_token', 'volton_admin_token'];
  const LOGIN_PAGE = '/NexoAdminBG/login.html';
  const DASHBOARD_PAGE = '/NexoAdminBG/dashboard.html';

  const liveListeners = new Set();
  let socketInstance = null;
  let pollTimer = null;

  // ================= 1. TOKEN & AUTH HELPERS =================
  function getToken() {
    for (const k of TOKEN_KEYS) {
      const val = localStorage.getItem(k);
      if (val && val !== 'null' && val !== 'undefined') return val;
    }
    return null;
  }

  function setToken(token) {
    if (!token) return;
    TOKEN_KEYS.forEach((k) => localStorage.setItem(k, token));
  }

  function clearToken() {
    TOKEN_KEYS.forEach((k) => localStorage.removeItem(k));
    localStorage.removeItem('nexoadmin_role');
    localStorage.removeItem('nexoadmin_user');
  }

  function isLoginPage() {
    const path = window.location.pathname.toLowerCase();
    return path.endsWith('/login.html') || path.endsWith('/login');
  }

  function requireAuth() {
    const token = getToken();
    if (!token && !isLoginPage()) {
      window.location.replace(LOGIN_PAGE);
      return false;
    }
    return true;
  }

  function logout() {
    clearToken();
    window.location.replace(LOGIN_PAGE);
  }

  // ================= 2. UNIFIED API CLIENT =================
  // يدعم:
  // api('/users')
  // api('/overview', { silentError: true })
  // api('/users', 'POST', body)
  // api('/users', 'POST', body, { silentError: true })
  // api('/users', { method: 'POST', body, params, silentError: true })
  async function api(endpoint, methodOrOptions = 'GET', maybeBody = null, extraOptions = {}) {
    let url = String(endpoint || '');
    if (url.startsWith('/api/admin/')) {
      url = url.replace('/api/admin/', '/api/nexoadmin/');
    } else if (!url.startsWith('http') && !url.startsWith('/api/')) {
      url = `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
    }

    let method = 'GET';
    let body = null;
    let customHeaders = {};
    let options = Object.assign({}, extraOptions);

    if (typeof methodOrOptions === 'string') {
      method = methodOrOptions.toUpperCase();
      body = maybeBody;
    } else if (methodOrOptions && typeof methodOrOptions === 'object') {
      options = Object.assign({}, methodOrOptions, extraOptions);
      method = (options.method || 'GET').toUpperCase();
      body = options.body ?? maybeBody;
      customHeaders = options.headers || {};
    }

    if (options.params && typeof options.params === 'object') {
      const qs = new URLSearchParams();
      Object.entries(options.params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') qs.append(k, String(v));
      });
      const queryStr = qs.toString();
      if (queryStr) {
        url += (url.includes('?') ? '&' : '?') + queryStr;
      }
    }

    const token = getToken();
    const headers = Object.assign({}, customHeaders);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const hasBody = method !== 'GET' && method !== 'HEAD' && body !== null && body !== undefined;
    if (hasBody && typeof body === 'object' && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }

    const response = await fetch(url, {
      method,
      credentials: 'include',
      headers,
      body: hasBody ? body : undefined
    });

    if (response.status === 401) {
      clearToken();
      if (!isLoginPage()) {
        window.location.replace(LOGIN_PAGE);
      }
      throw new Error('انتهت الجلسة، يرجى تسجيل الدخول مجدداً');
    }

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch (e) {
      data = { raw: text };
    }

    if (!response.ok) {
      const msg = data.error || data.message || `خطأ HTTP ${response.status}`;
      if (!options.silentError) {
        toast(msg, 'error');
      }
      throw new Error(msg);
    }

    return data;
  }

  // ================= 3. TOAST NOTIFICATIONS =================
  function ensureToastContainer() {
    let container = document.getElementById('nexo-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'nexo-toast-container';
      Object.assign(container.style, {
        position: 'fixed',
        top: '20px',
        right: '20px',
        zIndex: '99999',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        maxWidth: '360px',
        pointerEvents: 'none'
      });
      document.body.appendChild(container);
    }
    return container;
  }

  function toast(message, type = 'info', duration = 4000) {
    const container = ensureToastContainer();
    const colors = {
      success: { bg: '#064e3b', border: '#10b981', icon: '✅' },
      error: { bg: '#7f1d1d', border: '#ef4444', icon: '❌' },
      warning: { bg: '#78350f', border: '#f59e0b', icon: '⚠️' },
      info: { bg: '#0f172a', border: '#38bdf8', icon: '⚡' }
    };
    const theme = colors[type] || colors.info;

    const el = document.createElement('div');
    Object.assign(el.style, {
      background: theme.bg,
      border: `1px solid ${theme.border}`,
      color: '#f8fafc',
      padding: '12px 16px',
      borderRadius: '10px',
      boxShadow: '0 10px 25px rgba(0,0,0,0.45)',
      fontSize: '13.5px',
      fontWeight: '600',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      pointerEvents: 'auto',
      transition: 'all 0.25s ease',
      opacity: '0',
      transform: 'translateY(-8px)'
    });
    el.innerHTML = `<span>${theme.icon}</span><span style="line-height:1.4">${escapeHtml(String(message))}</span>`;
    container.appendChild(el);

    requestAnimationFrame(() => {
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';
    });

    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-8px)';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  // ================= 4. FORMATTING & DOM UTILITIES =================
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function fmtMoney(amount, currency = 'USDT') {
    const num = Number(amount || 0);
    if (currency === 'USD' || currency === '$') {
      return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    const decimals = ['BTC', 'ETH', 'SOL'].includes(String(currency).toUpperCase()) ? 6 : 2;
    return `${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: decimals })} ${currency}`;
  }

  function fmtDate(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function statusBadge(status) {
    const s = String(status || '').toLowerCase();
    const map = {
      approved: { label: 'مقبول', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      completed: { label: 'مكتمل', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      paid: { label: 'مدفوع', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      verified: { label: 'موثق', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      resolved: { label: 'تم الحل', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      won: { label: 'رابح', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      settled: { label: 'مسوّى', bg: 'rgba(56,189,248,0.16)', color: '#38bdf8' },
      active: { label: 'نشط', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      enabled: { label: 'مفعّل', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      open: { label: 'مفتوح', bg: 'rgba(56,189,248,0.16)', color: '#38bdf8' },
      pending: { label: 'قيد المراجعة', bg: 'rgba(245,158,11,0.16)', color: '#fbbf24' },
      processing: { label: 'قيد المعالجة', bg: 'rgba(245,158,11,0.16)', color: '#fbbf24' },
      flagged: { label: 'مشبوه', bg: 'rgba(245,158,11,0.16)', color: '#fbbf24' },
      rejected: { label: 'مرفوض', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      cancelled: { label: 'ملغى', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      canceled: { label: 'ملغى', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      expired: { label: 'منتهي', bg: 'rgba(148,163,184,0.16)', color: '#94a3b8' },
      disabled: { label: 'معطّل', bg: 'rgba(148,163,184,0.16)', color: '#94a3b8' },
      closed: { label: 'مغلق', bg: 'rgba(148,163,184,0.16)', color: '#94a3b8' },
      lost: { label: 'خاسر', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      banned: { label: 'محظور', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      suspended: { label: 'موقوف', bg: 'rgba(239,68,68,0.16)', color: '#f87171' }
    };
    const cfg = map[s] || { label: status || '-', bg: 'rgba(148,163,184,0.16)', color: '#cbd5e1' };
    return `<span style="display:inline-block;padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:700;background:${cfg.bg};color:${cfg.color};">${escapeHtml(cfg.label)}</span>`;
  }

  async function copyText(text, successMsg = 'تم النسخ إلى الحافظة') {
    const val = String(text ?? '').trim();
    if (!val) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
      } else {
        const ta = document.createElement('textarea');
        ta.value = val;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast(successMsg, 'success', 2500);
      return true;
    } catch (e) {
      toast('تعذر النسخ التلقائي', 'error');
      return false;
    }
  }

  function debounce(fn, wait = 250) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function getQueryParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name);
    } catch (e) {
      return null;
    }
  }

  function exportTableToCSV(tableSelector, filename = 'nexobet_export.csv') {
    const table = typeof tableSelector === 'string' ? document.querySelector(tableSelector) : tableSelector;
    if (!table) return toast('الجدول غير موجود للتصدير', 'error');

    const rows = Array.from(table.querySelectorAll('tr'));
    const csv = rows
      .map((row) =>
        Array.from(row.querySelectorAll('th:not([data-no-export]), td:not([data-no-export])'))
          .map((cell) => `"${cell.innerText.replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`)
          .join(',')
      )
      .filter((line) => line.length > 0)
      .join('\n');

    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('تم تحميل ملف CSV بنجاح', 'success');
  }

  // ================= 5. LIVE BADGES & SOCKET.IO REAL-TIME =================
  async function syncLiveCounters() {
    if (!getToken() || isLoginPage()) return;
    try {
      const data = await api('/overview', { silentError: true });
      const setBadge = (ids, count) => {
        const n = Number(count || 0);
        ids.forEach((id) => {
          const el = document.getElementById(id);
          if (!el) return;
          el.textContent = n;
          if (id.startsWith('badge-') && id.length > 10) {
            el.style.display = n > 0 ? 'inline-flex' : 'none';
          }
        });
      };

      setBadge(['badge-deposits', 'badge-dep'], data.pending_deposits_count ?? data.pendingDeposits);
      setBadge(['badge-withdrawals', 'badge-wd'], data.pending_withdrawals_count ?? data.pendingWithdrawals);
      setBadge(['badge-partners', 'badge-part'], data.partner_requests_count ?? data.partnerRequests);

      liveListeners.forEach((fn) => {
        try { fn(data); } catch (e) {}
      });
    } catch (e) {}
  }

  function onLiveUpdate(callback) {
    if (typeof callback === 'function') {
      liveListeners.add(callback);
    }
  }

  function getSocket() {
    return socketInstance;
  }

  function initRealtime() {
    const token = getToken();
    if (!token || isLoginPage()) return;

    if (typeof window.io === 'function' && !socketInstance) {
      try {
        socketInstance = window.io({
          auth: { token }
        });

        socketInstance.on('connect', () => {
          socketInstance.emit('join_admin', { token });
          socketInstance.emit('admin:join', { token });
        });

        socketInstance.on('nexoadmin:update', () => syncLiveCounters());
        socketInstance.on('users_updated', () => syncLiveCounters());
        socketInstance.on('new_deposit', (d) => {
          toast(`إيداع جديد: ${d?.username || 'لاعب'} (${d?.amount || ''} ${d?.currency || ''})`, 'info');
          syncLiveCounters();
        });
        socketInstance.on('new_withdrawal', (w) => {
          toast(`طلب سحب جديد: ${w?.username || 'لاعب'} (${w?.amount || ''} ${w?.currency || ''})`, 'warning');
          syncLiveCounters();
        });
        socketInstance.on('withdrawal:new', (w) => {
          toast(`طلب سحب جديد: ${w?.username || 'لاعب'} (${w?.amount || ''} ${w?.currency || ''})`, 'warning');
          syncLiveCounters();
        });
        socketInstance.on('new_partner_request', (p) => {
          toast(`طلب شراكة جديد: ${p?.username || ''}`, 'info');
          syncLiveCounters();
        });
        socketInstance.on('support:new_message', (m) => {
          toast(`رسالة دعم جديدة من ${m?.username || 'مستخدم'}`, 'info');
        });
        socketInstance.on('security:alert', (a) => {
          toast(`تنبيه أمني: ${a?.message || a?.reason || 'نشاط مشبوه'}`, 'warning');
        });
      } catch (e) {}
    }

    if (!pollTimer) {
      syncLiveCounters();
      pollTimer = setInterval(syncLiveCounters, 15000);
    }
  }

  // ================= 6. OPTIONAL UNIFIED SIDEBAR INJECTION =================
  function renderSidebar(activeSlug = '') {
    const mount = document.getElementById('nexo-sidebar-mount');
    if (!mount) return;

    const resolvedSlug = String(activeSlug || mount.dataset.active || '').toLowerCase();

    const navItems = [
      { slug: 'dashboard', href: '/NexoAdminBG/dashboard.html', icon: '📊', label: 'لوحة القيادة' },
      { slug: 'users', href: '/NexoAdminBG/users.html', icon: '👥', label: 'المستخدمون' },
      { slug: 'add-games', href: '/NexoAdminBG/add-games.html', icon: '➕', label: 'إضافة لعبة جديدة' },
      { slug: 'games', href: '/NexoAdminBG/games.html', icon: '🎰', label: 'إدارة الألعاب' },
      { slug: 'sports', href: '/NexoAdminBG/sports.html', icon: '⚽', label: 'الرهانات الرياضية' },
      { slug: 'deposits', href: '/NexoAdminBG/deposits.html', icon: '💰', label: 'الإيداعات', badgeId: 'badge-deposits' },
      { slug: 'withdrawals', href: '/NexoAdminBG/withdrawals.html', icon: '🏧', label: 'السحوبات', badgeId: 'badge-withdrawals' },
      { slug:'plus',href:'/NexoAdminBG/plus.html',icon:'◎',label:'إعدادات المنصة' },
      { slug: 'payments', href: '/NexoAdminBG/payment-methods.html', icon: '🏦', label: 'طرق الدفع' },
      { slug: 'promotions-cms', href: '/NexoAdminBG/promotions-cms.html', icon: '⭐', label: 'إدارة العروض CMS' },
      { slug: 'promos', href: '/NexoAdminBG/promos.html', icon: '🎁', label: 'أكواد البرومو' },
      { slug: 'partners', href: '/NexoAdminBG/partners-requests.html', icon: '🤝', label: 'طلبات الشركاء', badgeId: 'badge-partners' },
      { slug: 'support', href: '/NexoAdminBG/support-chat.html', icon: '💬', label: 'الدعم والشات المباشر' },
      { slug: 'security', href: '/NexoAdminBG/security-antifraud.html', icon: '🛡️', label: 'الحماية ومكافحة الاحتيال' },
      { slug: 'settings', href: '/NexoAdminBG/settings.html', icon: '⚙️', label: 'الإعدادات العامة' }
    ];

    const currentPath = window.location.pathname.toLowerCase();
    mount.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;justify-content:space-between;">
        <div>
          <div style="padding:18px 16px;border-bottom:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;gap:10px;">
            <span style="font-size:22px;">⚡</span>
            <div>
              <div style="font-weight:800;font-size:16px;color:#fff;">NexoAdminBG</div>
              <div style="font-size:11px;color:#38bdf8;">NexoBet Control Center</div>
            </div>
          </div>
          <nav style="padding:10px 8px;display:flex;flex-direction:column;gap:4px;">
            ${navItems.map((item) => {
              const isActive =
                resolvedSlug === item.slug ||
                currentPath.endsWith(item.href.toLowerCase()) ||
                (item.slug === 'dashboard' && currentPath.endsWith('/nexoadminbg/index.html'));
              return `
                <a href="${item.href}" style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-radius:8px;text-decoration:none;font-size:13.5px;font-weight:${isActive ? '700' : '500'};color:${isActive ? '#fff' : '#94a3b8'};background:${isActive ? 'rgba(56,189,248,0.16)' : 'transparent'};">
                  <span>${item.icon} &nbsp;${item.label}</span>
                  ${item.badgeId ? `<span id="${item.badgeId}" style="display:none;background:#ef4444;color:#fff;font-size:11px;font-weight:700;padding:1px 7px;border-radius:999px;">0</span>` : ''}
                </a>
              `;
            }).join('')}
          </nav>
        </div>
        <div style="padding:12px;">
          <button onclick="AdminApp.logout()" style="width:100%;padding:10px;border-radius:8px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.12);color:#fca5a5;font-weight:600;cursor:pointer;">
            🚪 تسجيل الخروج
          </button>
        </div>
      </div>
    `;
  }

  // ================= 7. AUTO-INIT & GLOBAL EXPORTS =================
  const AdminApp = {
    API_BASE,
    DASHBOARD_PAGE,
    LOGIN_PAGE,
    getToken,
    setToken,
    clearToken,
    requireAuth,
    logout,
    api,
    toast,
    escapeHtml,
    fmtMoney,
    fmtDate,
    statusBadge,
    copyText,
    debounce,
    getQueryParam,
    exportTableToCSV,
    syncLiveCounters,
    onLiveUpdate,
    getSocket,
    renderSidebar
  };

  window.AdminApp = AdminApp;
  window.api = api;
  window.adminApi = api;
  window.adminFetch = api;
  window.showToast = toast;
  window.logoutAdmin = logout;
  window.formatMoney = fmtMoney;
  window.formatDate = fmtDate;
  window.copyText = copyText;

  function installNexoBetMobileNavigation() {
    if (isLoginPage() || document.getElementById('nexobet-mobile-toggle')) return;
    const sidebar = document.getElementById('admin-sidebar') || document.querySelector('.sidebar');
    if (!sidebar) return;
    const shade = document.createElement('div'); shade.className = 'nexobet-drawer-shade';
    shade.addEventListener('click', () => { sidebar.classList.remove('nexobet-open'); shade.classList.remove('open'); });
    const toggle = document.createElement('button'); toggle.id = 'nexobet-mobile-toggle'; toggle.type = 'button'; toggle.setAttribute('aria-label','فتح قائمة لوحة التحكم'); toggle.textContent = '☰';
    toggle.addEventListener('click', () => { sidebar.classList.toggle('nexobet-open'); shade.classList.toggle('open'); });
    const dock = document.createElement('nav'); dock.className = 'nexobet-admin-dock'; dock.setAttribute('aria-label','اختصارات لوحة التحكم');
    const links = [
      ['/NexoAdminBG/dashboard.html','📊','الرئيسية'],
      ['/NexoAdminBG/users.html','👥','المستخدمون'],
      ['/NexoAdminBG/deposits.html','💳','الإيداعات'],
      ['/NexoAdminBG/games.html','🎮','الألعاب'],
      ['/NexoAdminBG/settings.html','⚙️','الإعدادات']
    ];
    const current = location.pathname.toLowerCase();
    dock.innerHTML = links.map(([href,icon,label]) => `<a href="${href}" class="${current.endsWith(href.toLowerCase()) ? 'active' : ''}"><span>${icon}</span>${label}</a>`).join('');
    document.body.append(shade,toggle,dock);
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!isLoginPage() && requireAuth()) {
      renderSidebar();
      initRealtime();
      installNexoBetMobileNavigation();
    }
  });
})(window);
document.addEventListener('DOMContentLoaded',()=>{const p=document.querySelector('a[href$="payment-methods.html"]');if(p&&!document.querySelector('a[href$="plus.html"]')){const a=p.cloneNode(false);a.removeAttribute('onclick');a.removeAttribute('id');a.href='/NexoAdminBG/plus.html';a.textContent='إعدادات المنصة';p.after(a)}})
