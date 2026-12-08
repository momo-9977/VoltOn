// ================= 1. UNIFIED TOKEN & AUTH GUARD =================
const adminToken =
  localStorage.getItem('nexoadmin_token') ||
  localStorage.getItem('nexo_admin_token') ||
  localStorage.getItem('admin_token');

if (adminToken) {
  localStorage.setItem('nexoadmin_token', adminToken);
  localStorage.setItem('nexo_admin_token', adminToken);
  localStorage.setItem('admin_token', adminToken);
}

const isLoginPage =
  window.location.pathname.endsWith('/NexoAdminBG') ||
  window.location.pathname.endsWith('/NexoAdminBG/') ||
  window.location.pathname.endsWith('index.html');

if (!adminToken && !isLoginPage) {
  window.location.href = '/NexoAdminBG/index.html';
}

function adminLogout() {
  localStorage.removeItem('nexoadmin_token');
  localStorage.removeItem('nexo_admin_token');
  localStorage.removeItem('admin_token');
  window.location.href = '/NexoAdminBG/index.html';
}

// ================= 2. UNIFIED API HELPERS (LEGACY + NEW PAGES) =================
async function adminApi(url, method = 'GET', body = null) {
  const token =
    localStorage.getItem('nexoadmin_token') ||
    localStorage.getItem('nexo_admin_token') ||
    localStorage.getItem('admin_token') ||
    '';

  let fetchOpts = {};
  if (typeof method === 'object' && method !== null) {
    fetchOpts = {
      ...method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        ...(method.headers || {})
      }
    };
  } else {
    const headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    fetchOpts = {
      method,
      headers,
      body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null
    };
  }

  const res = await fetch(url, fetchOpts);
  if (res.status === 401 || res.status === 403) {
    adminLogout();
    return null;
  }
  return res.json();
}

// Alias used by new pages (settings.html, support-chat.html, security-antifraud.html, add-games.html)
async function adminFetch(url, opts = {}) {
  return adminApi(url, opts);
}

// ================= 3. TOP SMART NOTIFICATION (3s + HOVER PAUSE) =================
function adminToast(msg, tone = 'bw', title = 'إشعار لوحة التحكم') {
  let stack = document.getElementById('top-notify-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'top-notify-stack';
    stack.style.cssText =
      'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:999999;display:flex;flex-direction:column;gap:9px;width:92%;max-width:430px;pointer-events:none;direction:rtl;';
    document.body.appendChild(stack);
  }

  const dotColor =
    tone === 'plus' || tone === 'success'
      ? '#10B981'
      : tone === 'minus' || tone === 'danger' || tone === 'error'
      ? '#EF4444'
      : '#FFFFFF';

  const toast = document.createElement('div');
  toast.style.cssText = `
    pointer-events:auto;position:relative;overflow:hidden;
    background:rgba(12,12,14,0.97);backdrop-filter:blur(14px);
    border:1px solid rgba(255,255,255,0.22);box-shadow:0 18px 42px rgba(0,0,0,0.88);
    border-radius:12px;padding:12px 15px;color:#FFFFFF;font-family:'Cairo',sans-serif;
    display:flex;align-items:center;justify-content:space-between;gap:12px;
    transition:opacity 0.25s ease,transform 0.25s ease;
  `;

  toast.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="width:9px;height:9px;border-radius:50%;background:${dotColor};box-shadow:0 0 10px ${dotColor};flex-shrink:0;"></span>
      <div>
        <div style="font-size:12.5px;font-weight:900;">${title}</div>
        <div style="font-size:11.5px;color:#A1A1AA;">${msg}</div>
      </div>
    </div>
    <button style="background:none;border:none;color:#9CA3AF;cursor:pointer;font-weight:900;font-size:13px;" onclick="this.parentElement.remove()">✕</button>
    <div class="toast-bar" style="position:absolute;bottom:0;right:0;height:2.5px;width:100%;background:${dotColor};transform-origin:right;"></div>
  `;

  const bar = toast.querySelector('.toast-bar');
  let timer = null;

  const startTimer = () => {
    clearTimeout(timer);
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(1)';
    void bar.offsetWidth;
    bar.style.transition = 'transform 3s linear';
    bar.style.transform = 'scaleX(0)';

    timer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-14px)';
      setTimeout(() => toast.remove(), 250);
    }, 3000);
  };

  toast.addEventListener('mouseenter', () => {
    clearTimeout(timer);
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(1)';
  });

  toast.addEventListener('mouseleave', () => {
    startTimer();
  });

  stack.prepend(toast);
  startTimer();
}

// ================= 4. GLOBAL DIAMOND MONOCHROME STYLES =================
function injectDiamondTheme() {
  if (document.getElementById('diamond-admin-theme')) return;
  const style = document.createElement('style');
  style.id = 'diamond-admin-theme';
  style.textContent = `
    @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@500;600;700;800;900&display=swap');
    :root {
      --bg-primary: #050505 !important;
      --bg-secondary: #0D0D0F !important;
      --bg-card: #121215 !important;
      --accent: #FFFFFF !important;
      --text-primary: #FFFFFF !important;
      --text-secondary: #9CA3AF !important;
      --border-color: rgba(255,255,255,0.12) !important;
      --success: #10B981 !important;
      --danger: #EF4444 !important;
      --warning: #FFFFFF !important;
    }
    body {
      background: #050505 !important;
      color: #FFFFFF !important;
      font-family: 'Cairo', sans-serif !important;
    }
    .topbar {
      background: #0A0A0C !important;
      border-bottom: 1px solid rgba(255,255,255,0.12) !important;
      padding: 12px 20px !important;
      display: flex;
      justify-content: space-between;
      align-items: center;
      position: sticky;
      top: 0;
      z-index: 1000;
    }
    .topbar .logo {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 18px;
      font-weight: 900;
      color: #FFFFFF !important;
      text-decoration: none;
    }
    .topbar .logo-badge {
      background: #FFFFFF;
      color: #050505;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 900;
    }
    .sidebar {
      background: #0B0B0D !important;
      border-left: 1px solid rgba(255,255,255,0.12) !important;
      width: 265px !important;
      padding: 14px 10px !important;
    }
    .nav-section { margin-bottom: 6px; }
    .nav-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 9px 12px;
      border-radius: 9px;
      color: #9CA3AF;
      text-decoration: none;
      font-size: 12.5px;
      cursor: pointer;
      transition: 0.2s;
    }
    .nav-item:hover { background: #18181B; color: #FFFFFF; }
    .nav-item.active {
      background: #FFFFFF !important;
      color: #050505 !important;
      font-weight: 900 !important;
    }
    .nav-sub { display: none; flex-direction: column; gap: 3px; padding-right: 10px; margin-top: 4px; }
    .nav-sub.open { display: flex; }
    .card, .panel {
      background: #111114 !important;
      border: 1px solid rgba(255,255,255,0.12) !important;
      border-radius: 14px !important;
    }
    .btn-primary, .btn-accent, .btn-gold {
      background: #FFFFFF !important;
      color: #050505 !important;
      font-weight: 800 !important;
      border: none !important;
    }
    .btn-dark {
      background: #18181B !important;
      color: #FFFFFF !important;
      border: 1px solid rgba(255,255,255,0.18) !important;
    }
    .btn-success { background: rgba(16,185,129,0.18) !important; color: #10B981 !important; border: 1px solid rgba(16,185,129,0.4) !important; }
    .btn-danger { background: rgba(239,68,68,0.18) !important; color: #EF4444 !important; border: 1px solid rgba(239,68,68,0.4) !important; }
    table th { color: #9CA3AF !important; border-bottom: 1px solid rgba(255,255,255,0.12) !important; }
    table td { border-bottom: 1px solid rgba(255,255,255,0.07) !important; }
  `;
  document.head.appendChild(style);
}

// ================= 5. RENDER ADMIN SHELL & ALL 14 PAGES =================
function renderAdminShell(activePage) {
  injectDiamondTheme();

  const categories = [
    {
      id: 'cat-overview',
      title: '📊 نظرة عامة (Vue d\'ensemble)',
      items: [
        { slug: 'dashboard.html', label: 'لوحة القيادة الرئيسية (Dashboard)' }
      ]
    },
    {
      id: 'cat-users',
      title: '👥 المستخدمون والشركاء',
      items: [
        { slug: 'users.html', label: 'إدارة المستخدمين والأرصدة' },
        { slug: 'partners-requests.html', label: 'طلبات بوابة الشركاء (Affiliés)' }
      ]
    },
    {
      id: 'cat-finance',
      title: '💳 المالية والإيداع والسحب',
      items: [
        { slug: 'deposits.html', label: 'طلبات الإيداع (Deposits)' },
        { slug: 'withdrawals.html', label: 'طلبات السحب (Withdrawals)' },
        { slug: 'payment-methods.html', label: 'البنوك والعملات والرسوم' }
      ]
    },
    {
      id: 'cat-games',
      title: '🎰 الكازينو والألعاب',
      items: [
        { slug: 'add-games.html', label: 'إضافة لعبة جديدة (HTML / Slot)' },
        { slug: 'games.html', label: 'إدارة الألعاب ونسب الربح (RTP)' }
      ]
    },
    {
      id: 'cat-sports',
      title: '⚽ الرياضة والرهانات',
      items: [
        { slug: 'sports.html', label: 'المباريات وتسوية الرهانات' }
      ]
    },
    {
      id: 'cat-promos',
      title: '🎁 المكافآت والمحتوى CMS',
      items: [
        { slug: 'promos.html', label: 'أكواد البرومو والفري سبين' },
        { slug: 'promotions-cms.html', label: 'السحوبات والرعاة والروابط' }
      ]
    },
    {
      id: 'cat-support',
      title: '💬 الدعم والشات المباشر',
      items: [
        { slug: 'support-chat.html', label: 'الدعم المباشر وإدارة الشات العام' }
      ]
    },
    {
      id: 'cat-security',
      title: '🛡️ الحماية ومكافحة الاحتيال',
      items: [
        { slug: 'security-antifraud.html', label: 'كشف تعدد الحسابات والـ IP' }
      ]
    },
    {
      id: 'cat-settings',
      title: '⚙️ الإعدادات العامة',
      items: [
        { slug: 'settings.html', label: 'الشعار، الشات، الأدمن والستريمر' }
      ]
    }
  ];

  if (!document.querySelector('header.topbar')) {
    const topbar = document.createElement('header');
    topbar.className = 'topbar';
    topbar.innerHTML = `
      <div class="topbar-left">
        <a class="logo" href="/NexoAdminBG/dashboard.html">
          <span class="logo-badge">◆</span>
          <span>VoltOn <small style="font-size:11px;color:#9CA3AF;font-weight:700;">NexoAdminBG</small></span>
        </a>
      </div>
      <div style="display:flex;gap:10px;align-items:center;">
        <a href="/" target="_blank" class="btn btn-dark btn-sm">معاينة الموقع ↗</a>
        <button class="btn btn-danger btn-sm" onclick="adminLogout()">تسجيل الخروج</button>
      </div>
    `;
    document.body.prepend(topbar);
  }

  const sidebar = document.getElementById('admin-sidebar');
  if (sidebar) {
    sidebar.innerHTML = categories
      .map((cat) => {
        const isCatOpen =
          cat.items.some((i) => i.slug === activePage) || cat.id === 'cat-overview';
        return `
        <div class="nav-section">
          <div class="nav-item" onclick="document.getElementById('${cat.id}').classList.toggle('open')" style="color:#FFFFFF;font-weight:800;">
            <span>${cat.title}</span>
            <span>▾</span>
          </div>
          <div class="nav-sub ${isCatOpen ? 'open' : ''}" id="${cat.id}">
            ${cat.items
              .map(
                (it) => `
              <a class="nav-item ${it.slug === activePage ? 'active' : ''}" href="/NexoAdminBG/${it.slug}">${it.label}</a>
            `
              )
              .join('')}
          </div>
        </div>
      `;
      })
      .join('');
  }
}

// ================= 6. GLOBAL LIVE NOTIFICATIONS (SOCKET.IO) =================
(function initGlobalAdminLiveAlerts() {
  if (isLoginPage || typeof io !== 'function') return;
  try {
    const socket = io();
    socket.on('new_deposit', (d) => {
      adminToast(
        `${d?.username || 'لاعب'} أرسل إيداعاً بقيمة +$${d?.amount || ''}`,
        'plus',
        'إيداع جديد (+)'
      );
    });
    socket.on('new_withdrawal', (w) => {
      adminToast(
        `${w?.username || 'لاعب'} طلب سحب -$${w?.amount || ''}`,
        'minus',
        'طلب سحب جديد (-)'
      );
    });
    socket.on('new_partner_request', (p) => {
      adminToast(
        `طلب شراكة جديد من ${p?.username || 'مستخدم'}`,
        'bw',
        'طلب شريك جديد'
      );
    });
    socket.on('support:new_message', (m) => {
      adminToast(
        `رسالة جديدة في الدعم المباشر من ${m?.username || 'مستخدم'}`,
        'bw',
        'رسالة دعم مباشر'
      );
    });
  } catch (e) {}
})();