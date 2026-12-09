/**
 * VoltOn Secret Admin Panel - Core Shared Library (NexoAdminBG/adminCommon.js)
 */
(function (window) {
  'use strict';

  const API_BASE = '/api/nexoadmin';
  const TOKEN_KEYS = ['nexoadmin_token', 'admin_token'];
  const LOGIN_PAGE = '/NexoAdminBG/login.html';
  const DASHBOARD_PAGE = '/NexoAdminBG/index.html';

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
    return window.location.pathname.toLowerCase().endsWith('/login.html');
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
  // يدعم: api('/users') أو api('/users', 'POST', body) أو api('/users', { method: 'POST', body })
  async function api(endpoint, methodOrOptions = 'GET', maybeBody = null) {
    let url = String(endpoint || '');
    if (url.startsWith('/api/admin/')) {
      url = url.replace('/api/admin/', '/api/nexoadmin/');
    } else if (!url.startsWith('http') && !url.startsWith('/api/')) {
      url = `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
    }

    let method = 'GET';
    let body = null;
    let customHeaders = {};

    if (typeof methodOrOptions === 'string') {
      method = methodOrOptions.toUpperCase();
      body = maybeBody;
    } else if (methodOrOptions && typeof methodOrOptions === 'object') {
      method = (methodOrOptions.method || 'GET').toUpperCase();
      body = methodOrOptions.body ?? maybeBody;
      customHeaders = methodOrOptions.headers || {};
    }

    const token = getToken();
    const headers = Object.assign({}, customHeaders);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // التحسين 2: عدم إرسال Content-Type أو body في طلبات GET و HEAD
    const hasBody = method !== 'GET' && method !== 'HEAD' && body !== null && body !== undefined;
    if (hasBody && typeof body === 'object' && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }

    const response = await fetch(url, {
      method,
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
      toast(msg, 'error');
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
      won: { label: 'رابح', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      active: { label: 'نشط', bg: 'rgba(16,185,129,0.16)', color: '#34d399' },
      pending: { label: 'قيد المراجعة', bg: 'rgba(245,158,11,0.16)', color: '#fbbf24' },
      rejected: { label: 'مرفوض', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      lost: { label: 'خاسر', bg: 'rgba(239,68,68,0.16)', color: '#f87171' },
      banned: { label: 'محظور', bg: 'rgba(239,68,68,0.16)', color: '#f87171' }
    };
    const cfg = map[s] || { label: status || '-', bg: 'rgba(148,163,184,0.16)', color: '#cbd5e1' };
    return `<span style="display:inline-block;padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:700;background:${cfg.bg};color:${cfg.color};">${escapeHtml(cfg.label)}</span>`;
  }

  // التحسين 3: استبعاد الأعمدة ذات السمة data-no-export وتحرير رابط Blob من الذاكرة
  function exportTableToCSV(tableSelector, filename = 'volton_export.csv') {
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
      const data = await api('/overview');
      const setBadge = (id, count) => {
        const el = document.getElementById(id);
        if (!el) return;
        const n = Number(count || 0);
        el.textContent = n;
        el.style.display = n > 0 ? 'inline-flex' : 'none';
      };

      setBadge('badge-deposits', data.pending_deposits_count);
      setBadge('badge-withdrawals', data.pending_withdrawals_count);
      setBadge('badge-partners', data.partner_requests_count);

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

  function initRealtime() {
    const token = getToken();
    if (!token || isLoginPage()) return;

    // التحسين 1: تمرير التوكن عند الاتصال عبر Socket.IO
    if (typeof window.io === 'function' && !socketInstance) {
      try {
        socketInstance = window.io({
          auth: { token }
        });
        socketInstance.on('nexoadmin:update', () => syncLiveCounters());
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

    // التحسين 4: دعم تحديد الصفحة النشطة تلقائياً أو عبر data-active
    const resolvedSlug = String(activeSlug || mount.dataset.active || '').toLowerCase();

    const navItems = [
      { slug: 'dashboard', href: '/NexoAdminBG/index.html', icon: '📊', label: 'لوحة التحكم' },
      { slug: 'deposits', href: '/NexoAdminBG/deposits.html', icon: '💰', label: 'الإيداعات', badgeId: 'badge-deposits' },
      { slug: 'withdrawals', href: '/NexoAdminBG/withdrawals.html', icon: '🏧', label: 'السحوبات', badgeId: 'badge-withdrawals' },
      { slug: 'users', href: '/NexoAdminBG/users.html', icon: '👥', label: 'المستخدمون' },
      { slug: 'partners', href: '/NexoAdminBG/partners.html', icon: '🤝', label: 'الشركاء', badgeId: 'badge-partners' },
      { slug: 'promos', href: '/NexoAdminBG/promos.html', icon: '🎁', label: 'المكافآت والبرومو' },
      { slug: 'games', href: '/NexoAdminBG/games.html', icon: '🎰', label: 'الألعاب' },
      { slug: 'sports', href: '/NexoAdminBG/sports.html', icon: '⚽', label: 'الرياضة' },
      { slug: 'support', href: '/NexoAdminBG/support.html', icon: '💬', label: 'الدعم والشات' },
      { slug: 'security', href: '/NexoAdminBG/security.html', icon: '🛡️', label: 'الحماية والأمان' },
      { slug: 'payments', href: '/NexoAdminBG/payments.html', icon: '🏦', label: 'طرق الدفع' },
      { slug: 'settings', href: '/NexoAdminBG/settings.html', icon: '⚙️', label: 'الإعدادات' }
    ];

    const currentPath = window.location.pathname.toLowerCase();
    mount.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;justify-content:space-between;">
        <div>
          <div style="padding:18px 16px;border-bottom:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;gap:10px;">
            <span style="font-size:22px;">⚡</span>
            <div>
              <div style="font-weight:800;font-size:16px;color:#fff;">NexoAdminBG</div>
              <div style="font-size:11px;color:#38bdf8;">VoltOn Control Center</div>
            </div>
          </div>
          <nav style="padding:10px 8px;display:flex;flex-direction:column;gap:4px;">
            ${navItems.map((item) => {
              const isActive = resolvedSlug === item.slug || currentPath.endsWith(item.href.toLowerCase());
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
    exportTableToCSV,
    syncLiveCounters,
    onLiveUpdate,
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

  document.addEventListener('DOMContentLoaded', () => {
    if (!isLoginPage() && requireAuth()) {
      renderSidebar();
      initRealtime();
    }
  });
})(window);