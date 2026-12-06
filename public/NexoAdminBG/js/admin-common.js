const adminToken = localStorage.getItem('nexoadmin_token');
if (!adminToken && !window.location.pathname.endsWith('/NexoAdminBG') && !window.location.pathname.endsWith('/NexoAdminBG/') && !window.location.pathname.endsWith('index.html')) {
  window.location.href = '/NexoAdminBG/index.html';
}

async function adminApi(url, method = 'GET', body = null) {
  const headers = { Authorization: 'Bearer ' + localStorage.getItem('nexoadmin_token') };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : null });
  if (res.status === 401) {
    localStorage.removeItem('nexoadmin_token');
    window.location.href = '/NexoAdminBG/index.html';
    return null;
  }
  return res.json();
}

function adminToast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 3500);
}

function renderAdminShell(activePage) {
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
      id: 'cat-promos',
      title: '🎁 المكافآت وأكواد البرومو',
      items: [
        { slug: 'promos.html', label: 'أكواد البرومو والفري سبين' }
      ]
    },
    {
      id: 'cat-games',
      title: '🎰 الكازينو والألعاب',
      items: [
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
      id: 'cat-cms',
      title: '🏆 المحتوى والترويج والرعاة',
      items: [
        { slug: 'promotions-cms.html', label: 'السحوبات والرعاة والروابط' }
      ]
    }
  ];

  const topbar = document.createElement('header');
  topbar.className = 'topbar';
  topbar.innerHTML = `
    <div class="topbar-left">
      <a class="logo" href="/NexoAdminBG/dashboard.html"><span class="logo-badge">⚡</span><span>Volt<span style="color:var(--accent)">On</span> <small style="font-size:12px;color:var(--accent);">NexoAdminBG</small></span></a>
    </div>
    <div style="display:flex;gap:10px;align-items:center;">
      <a href="/" target="_blank" class="btn btn-dark btn-sm">معاينة الموقع ↗</a>
      <button class="btn btn-danger btn-sm" onclick="localStorage.removeItem('nexoadmin_token');window.location.href='/NexoAdminBG/index.html'">تسجيل الخروج</button>
    </div>
  `;
  document.body.prepend(topbar);

  const sidebar = document.getElementById('admin-sidebar');
  if (sidebar) {
    sidebar.innerHTML = categories.map(cat => {
      const isCatOpen = cat.items.some(i => i.slug === activePage) || cat.id === 'cat-overview';
      return `
        <div class="nav-section">
          <div class="nav-item" onclick="document.getElementById('${cat.id}').classList.toggle('open')" style="color:var(--text-primary);font-weight:700;">
            <span>${cat.title}</span>
            <span>▾</span>
          </div>
          <div class="nav-sub ${isCatOpen ? 'open' : ''}" id="${cat.id}">
            ${cat.items.map(it => `
              <a class="nav-item ${it.slug === activePage ? 'active' : ''}" href="/NexoAdminBG/${it.slug}">${it.label}</a>
            `).join('')}
          </div>
        </div>
      `;
    }).join('');
  }
}
