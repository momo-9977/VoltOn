/**
 * VoltOn Admin Backend Routes (nexoadminRoutes.js)
 * يربط جميع صفحات NexoAdminBG و adminCommon.js بقاعدة البيانات و Socket.IO
 */
const express = require('express');
const crypto = require('crypto');

module.exports = function registerNexoAdminRoutes(app, { db, io, adminSecret } = {}) {
  const router = express.Router();
  const ADMIN_PASS = adminSecret || process.env.ADMIN_PASSWORD || 'VoltOnAdmin2026!';
  const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
  const activeAdminTokens = new Map();

  // إنشاء الجداول الإضافية للإدارة تلقائياً إن لم تكن موجودة
  if (db && typeof db.exec === 'function') {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS admin_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          admin_user TEXT,
          action TEXT,
          details TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value TEXT
        );
      `);
    } catch (e) {
      console.error('Admin table init warning:', e.message);
    }
  }

  // Middleware التحقق من التوكن
  function verifyAdmin(req, res, next) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token || !activeAdminTokens.has(token)) {
      return res.status(401).json({ error: 'Session expirée ou non autorisée' });
    }
    req.adminUser = activeAdminTokens.get(token);
    next();
  }

  function safeAll(sql, params = []) {
    try { return db.prepare(sql).all(...params); } catch (e) { return []; }
  }
  function safeGet(sql, params = []) {
    try { return db.prepare(sql).get(...params) || null; } catch (e) { return null; }
  }
  function safeRun(sql, params = []) {
    try { return db.prepare(sql).run(...params); } catch (e) { return null; }
  }

  // ================= 1. تسجيل الدخول (LOGIN) =================
  router.post('/login', (req, res) => {
    const { username, password } = req.body || {};
    if (username === ADMIN_USER && password === ADMIN_PASS) {
      const token = crypto.randomBytes(32).toString('hex');
      activeAdminTokens.set(token, { username, role: 'superadmin', loginAt: Date.now() });
      return res.json({ success: true, token, username, role: 'superadmin' });
    }
    return res.status(401).json({ error: 'Identifiants administrateur incorrects' });
  });

  // حماية باقي المسارات
  router.use(verifyAdmin);

  // ================= 2. نظرة عامة & عدادات القائمة (OVERVIEW) =================
  router.get('/overview', (req, res) => {
    const usersCount = safeGet('SELECT COUNT(*) as c FROM users')?.c || 0;
    const pendingDeposits = safeGet("SELECT COUNT(*) as c FROM deposits WHERE status = 'pending'")?.c || 0;
    const pendingWithdrawals = safeGet("SELECT COUNT(*) as c FROM withdrawals WHERE status = 'pending'")?.c || 0;
    const partnerRequests = safeGet("SELECT COUNT(*) as c FROM users WHERE partner_status = 'pending'")?.c || 0;
    const totalDeposited = safeGet("SELECT COALESCE(SUM(amount),0) as s FROM deposits WHERE status = 'approved'")?.s || 0;
    const totalWithdrawn = safeGet("SELECT COALESCE(SUM(amount),0) as s FROM withdrawals WHERE status = 'approved'")?.s || 0;

    res.json({
      users_count: usersCount,
      pending_deposits_count: pendingDeposits,
      pending_withdrawals_count: pendingWithdrawals,
      partner_requests_count: partnerRequests,
      total_deposited: totalDeposited,
      total_withdrawn: totalWithdrawn,
      net_revenue: +(totalDeposited - totalWithdrawn).toFixed(2),
      recent_deposits: safeAll('SELECT * FROM deposits ORDER BY id DESC LIMIT 8'),
      recent_withdrawals: safeAll('SELECT * FROM withdrawals ORDER BY id DESC LIMIT 8')
    });
  });

  // ================= 3. الإيداعات (DEPOSITS) =================
  router.get('/deposits', (req, res) => {
    const status = req.query.status;
    const rows = status && status !== 'all'
      ? safeAll('SELECT * FROM deposits WHERE status = ? ORDER BY id DESC', [status])
      : safeAll('SELECT * FROM deposits ORDER BY id DESC');
    res.json({ deposits: rows });
  });

  router.post('/deposits/:id/approve', (req, res) => {
    const dep = safeGet('SELECT * FROM deposits WHERE id = ?', [req.params.id]);
    if (!dep) return res.status(404).json({ error: 'Dépôt introuvable' });
    if (dep.status !== 'pending') return res.status(400).json({ error: 'Dépôt déjà traité' });

    safeRun("UPDATE deposits SET status = 'approved' WHERE id = ?", [dep.id]);
    safeRun('UPDATE wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?', [dep.amount, dep.user_id, dep.currency || 'USDT']);
    if (io) io.emit('nexoadmin:update', { type: 'deposit', id: dep.id });
    res.json({ success: true });
  });

  router.post('/deposits/:id/reject', (req, res) => {
    safeRun("UPDATE deposits SET status = 'rejected' WHERE id = ?", [req.params.id]);
    if (io) io.emit('nexoadmin:update', { type: 'deposit', id: req.params.id });
    res.json({ success: true });
  });

  // ================= 4. السحوبات (WITHDRAWALS) =================
  router.get('/withdrawals', (req, res) => {
    const status = req.query.status;
    const rows = status && status !== 'all'
      ? safeAll('SELECT * FROM withdrawals WHERE status = ? ORDER BY id DESC', [status])
      : safeAll('SELECT * FROM withdrawals ORDER BY id DESC');
    res.json({ withdrawals: rows });
  });

  router.post('/withdrawals/:id/approve', (req, res) => {
    safeRun("UPDATE withdrawals SET status = 'approved' WHERE id = ?", [req.params.id]);
    if (io) io.emit('nexoadmin:update', { type: 'withdrawal', id: req.params.id });
    res.json({ success: true });
  });

  router.post('/withdrawals/:id/reject', (req, res) => {
    const w = safeGet('SELECT * FROM withdrawals WHERE id = ?', [req.params.id]);
    if (w && w.status === 'pending') {
      safeRun("UPDATE withdrawals SET status = 'rejected' WHERE id = ?", [w.id]);
      safeRun('UPDATE wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?', [w.amount, w.user_id, w.currency || 'USDT']);
    }
    if (io) io.emit('nexoadmin:update', { type: 'withdrawal', id: req.params.id });
    res.json({ success: true });
  });

  // ================= 5. المستخدمون (USERS) =================
  router.get('/users', (req, res) => {
    const q = (req.query.q || '').trim();
    const users = q
      ? safeAll('SELECT * FROM users WHERE username LIKE ? OR email LIKE ? ORDER BY id DESC', [`%${q}%`, `%${q}%`])
      : safeAll('SELECT * FROM users ORDER BY id DESC LIMIT 200');
    res.json({ users });
  });

  router.post('/users/:id/balance', (req, res) => {
    const { currency = 'USDT', amount = 0, mode = 'add' } = req.body || {};
    const val = Number(amount);
    if (mode === 'set') {
      safeRun('UPDATE wallets SET balance = ? WHERE user_id = ? AND currency = ?', [val, req.params.id, currency]);
    } else {
      safeRun('UPDATE wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?', [val, req.params.id, currency]);
    }
    res.json({ success: true });
  });

  router.post('/users/:id/ban', (req, res) => {
    const { banned } = req.body || {};
    safeRun('UPDATE users SET is_banned = ? WHERE id = ?', [banned ? 1 : 0, req.params.id]);
    res.json({ success: true });
  });

  // ================= 6. الشركاء (PARTNERS) =================
  router.get('/partners', (req, res) => {
    const partners = safeAll("SELECT * FROM users WHERE partner_status IN ('pending','approved','rejected') ORDER BY id DESC");
    res.json({ partners });
  });

  router.post('/partners/:id/status', (req, res) => {
    const { status, commission_rate } = req.body || {};
    safeRun('UPDATE users SET partner_status = ?, commission_rate = COALESCE(?, commission_rate) WHERE id = ?', [
      status,
      commission_rate ?? null,
      req.params.id
    ]);
    if (io) io.emit('nexoadmin:update', { type: 'partner' });
    res.json({ success: true });
  });

  // ================= 7. البونص والبرومو (PROMOS) =================
  router.get('/promos', (req, res) => {
    res.json({ promos: safeAll('SELECT * FROM promo_codes ORDER BY id DESC') });
  });

  router.post('/promos', (req, res) => {
    const { code, amount, currency = 'USDT', max_uses = 100 } = req.body || {};
    if (!code) return res.status(400).json({ error: 'Code requis' });
    safeRun('INSERT INTO promo_codes (code, amount, currency, max_uses, uses_count) VALUES (?, ?, ?, ?, 0)', [
      String(code).toUpperCase(),
      Number(amount || 0),
      currency,
      Number(max_uses || 100)
    ]);
    res.json({ success: true });
  });

  router.delete('/promos/:id', (req, res) => {
    safeRun('DELETE FROM promo_codes WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  });

  // ================= 8. الألعاب والرياضة (GAMES & SPORTS) =================
  router.get('/games', (req, res) => {
    res.json({ games: safeAll('SELECT * FROM games ORDER BY id DESC') });
  });

  router.post('/games/:id/toggle', (req, res) => {
    safeRun('UPDATE games SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  });

  router.get('/sports', (req, res) => {
    res.json({ matches: safeAll('SELECT * FROM sports_matches ORDER BY id DESC') });
  });

  router.post('/sports', (req, res) => {
    const { sport = 'football', league, home_team, away_team, odd_1, odd_x = 0, odd_2, is_live = 0 } = req.body || {};
    safeRun(
      'INSERT INTO sports_matches (sport, league, home_team, away_team, odd_1, odd_x, odd_2, is_live, score, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [sport, league, home_team, away_team, Number(odd_1), Number(odd_x), Number(odd_2), is_live ? 1 : 0, '0 - 0', 'open']
    );
    res.json({ success: true });
  });

  // ================= 9. الدعم، الأمان، الدفع والإعدادات =================
  router.get('/support', (req, res) => {
    res.json({ messages: safeAll('SELECT * FROM support_messages ORDER BY id DESC LIMIT 100') });
  });

  router.post('/support/reply', (req, res) => {
    const { user_id, message } = req.body || {};
    safeRun('INSERT INTO support_messages (user_id, sender, message) VALUES (?, ?, ?)', [user_id, 'admin', message]);
    if (io) io.emit('support:reply', { user_id, message });
    res.json({ success: true });
  });

  router.get('/security', (req, res) => {
    res.json({ logs: safeAll('SELECT * FROM admin_logs ORDER BY id DESC LIMIT 100') });
  });

  router.get('/payments', (req, res) => {
    res.json({ methods: safeAll('SELECT * FROM payment_methods ORDER BY id DESC') });
  });

  router.get('/settings', (req, res) => {
    const rows = safeAll('SELECT * FROM system_settings');
    const settings = {};
    rows.forEach((r) => { settings[r.key] = r.value; });
    res.json({ settings });
  });

  router.post('/settings', (req, res) => {
    const entries = Object.entries(req.body || {});
    entries.forEach(([k, v]) => {
      safeRun('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)', [k, String(v)]);
    });
    res.json({ success: true });
  });

  app.use('/api/nexoadmin', router);
};