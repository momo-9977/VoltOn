/**
 * NexoBet Admin Backend Routes (nexoadminRoutes.js)
 * متوافق بالكامل مع PostgreSQL (database.js) وجميع صفحات NexoAdminBG و Socket.IO
 */
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

let sportsService = null;
try {
  sportsService = require('./sportsService');
} catch (e) {
  try {
    sportsService = require('../services/sportsService');
  } catch (e2) {}
}

module.exports = function registerNexoAdminRoutes(app, { db, io, adminSecret } = {}) {
  const router = express.Router();
  const SECRET_KEY = adminSecret || process.env.ADMIN_JWT_SECRET;
  if(!SECRET_KEY || SECRET_KEY.length<32 || SECRET_KEY===process.env.JWT_SECRET)throw new Error('Configure a distinct ADMIN_JWT_SECRET');
  const FALLBACK_PASS = process.env.ADMIN_PASSWORD || '';
  const FALLBACK_USER = process.env.ADMIN_USERNAME || 'NexoAdmin';

  // إنشاء جدول سجل عمليات الإدارة بصيغة PostgreSQL تلقائياً
  if (db && typeof db.exec === 'function') {
    db.exec(`
      CREATE TABLE IF NOT EXISTS admin_logs (
        id SERIAL PRIMARY KEY,
        admin_user TEXT DEFAULT '',
        action TEXT NOT NULL,
        details TEXT DEFAULT '',
        ip_address TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `).catch((e) => console.error('Admin table init warning:', e.message));
  }

  // توليد والتحقق من توكن الإدارة الموقّع (يعمل حتى بعد إعادة تشغيل Render)
  function signAdminToken(payload) {
    const data = Buffer.from(
      JSON.stringify({ ...payload, exp: Date.now() + 7 * 24 * 3600 * 1000 })
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', SECRET_KEY).update(data).digest('base64url');
    return `${data}.${sig}`;
  }

  function verifyAdminToken(token) {
    if (!token || !token.includes('.')) return null;
    const [data, sig] = token.split('.');
    const expected = crypto.createHmac('sha256', SECRET_KEY).update(data).digest('base64url');
    if (sig !== expected) return null;
    try {
      const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
      if (parsed.exp && Date.now() > parsed.exp) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  async function logAdminAction(adminUser, action, details = '', req = null) {
    try {
      const ip = req ? (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim() : '';
      await db.run(
        'INSERT INTO admin_logs (admin_user, action, details, ip_address) VALUES (?, ?, ?, ?)',
        [adminUser || 'Admin', action, details, ip]
      );
    } catch (e) {}
  }

  function verifyAdmin(req, res, next) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const decoded = verifyAdminToken(token);
    if (!decoded) {
      return res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً' });
    }
    req.adminUser = decoded;
    next();
  }

  // ================= 1. تسجيل الدخول (LOGIN) =================
  router.post('/login', async (req, res) => {
    try {
      const { username, password } = req.body || {};
      const cleanUser = String(username || '').trim();
      const cleanPass = String(password || '');

      if (!cleanUser || !cleanPass) {
        return res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
      }

      // 1) التحقق من جدول admins في قاعدة البيانات
      const adminRow = await db.get(
        'SELECT * FROM admins WHERE LOWER(username) = LOWER(?) AND is_active = 1',
        [cleanUser]
      );

      if (adminRow && adminRow.password_hash) {
        const valid = await bcrypt.compare(cleanPass, adminRow.password_hash);
        if (valid) {
          await db.run('UPDATE admins SET last_login = CURRENT_TIMESTAMP WHERE id = ?', [adminRow.id]);
          const token = signAdminToken({ id: adminRow.id, username: adminRow.username, role: adminRow.role || 'superadmin' });
          await logAdminAction(adminRow.username, 'LOGIN', 'تسجيل دخول ناجح إلى لوحة التحكم', req);
          return res.json({ success: true, token, username: adminRow.username, role: adminRow.role || 'superadmin' });
        }
      }

      // 2) التحقق الاحتياطي من platform_settings أو متغيرات البيئة
      const savedUser = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_user'");
      const savedHash = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_pass_hash'");
      const expectedUser = savedUser?.value || FALLBACK_USER;

      let fallbackValid = false;
      if (cleanUser.toLowerCase() === expectedUser.toLowerCase()) {
        if (savedHash?.value && (await bcrypt.compare(cleanPass, savedHash.value))) {
          fallbackValid = true;
        } else if (!savedHash?.value && FALLBACK_PASS.length>=12 && cleanPass === FALLBACK_PASS) {
          fallbackValid = true;
        }
      }

      if (fallbackValid) {
        const token = signAdminToken({ id: 0, username: expectedUser, role: 'superadmin' });
        await logAdminAction(expectedUser, 'LOGIN', 'تسجيل دخول بالصلاحية الأساسية', req);
        return res.json({ success: true, token, username: expectedUser, role: 'superadmin' });
      }

      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    } catch (err) {
      console.error('Admin login error:', err);
      return res.status(500).json({ error: 'خطأ في السيرفر أثناء تسجيل الدخول' });
    }
  });

  // حماية جميع المسارات التالية
  router.use(verifyAdmin);

  // ================= 2. لوحة القيادة والعدادات الحية (OVERVIEW) =================
  router.get('/overview', async (req, res) => {
    try {
      const [
        usersRow,
        depPendingRow,
        wdPendingRow,
        partReqRow,
        partUserRow,
        ticketsRow,
        secRow,
        depTotalRow,
        wdTotalRow,
        betsVolRow,
        gamesRow,
        recentDeposits,
        recentWithdrawals
      ] = await Promise.all([
        db.get('SELECT COUNT(*) as c FROM users'),
        db.get("SELECT COUNT(*) as c FROM deposits WHERE status = 'pending'"),
        db.get("SELECT COUNT(*) as c FROM withdrawals WHERE status = 'pending'"),
        db.get("SELECT COUNT(*) as c FROM partner_requests WHERE status = 'pending'"),
        db.get("SELECT COUNT(*) as c FROM users WHERE partner_status = 'pending'"),
        db.get("SELECT COUNT(*) as c FROM support_tickets WHERE status = 'open'"),
        db.get("SELECT COUNT(*) as c FROM security_logs WHERE status = 'open'"),
        db.get("SELECT COALESCE(SUM(usd_equivalent), 0) as s FROM deposits WHERE status = 'approved'"),
        db.get("SELECT COALESCE(SUM(amount), 0) as s FROM withdrawals WHERE status = 'approved'"),
        db.get('SELECT COALESCE(SUM(bet_amount), 0) as s FROM casino_bets'),
        db.get('SELECT COUNT(*) as c FROM games_catalog WHERE is_active = 1'),
        db.all(`
          SELECT d.*, u.username, u.email
          FROM deposits d
          LEFT JOIN users u ON d.user_id = u.id
          ORDER BY d.id DESC LIMIT 8
        `),
        db.all(`
          SELECT w.*, u.username, u.email
          FROM withdrawals w
          LEFT JOIN users u ON w.user_id = u.id
          ORDER BY w.id DESC LIMIT 8
        `)
      ]);

      const totalDeposited = Number(depTotalRow?.s || 0);
      const totalWithdrawn = Number(wdTotalRow?.s || 0);
      const partnerCount = Math.max(Number(partReqRow?.c || 0), Number(partUserRow?.c || 0));

      res.json({
        users_count: Number(usersRow?.c || 0),
        pending_deposits_count: Number(depPendingRow?.c || 0),
        pending_withdrawals_count: Number(wdPendingRow?.c || 0),
        partner_requests_count: partnerCount,
        open_tickets_count: Number(ticketsRow?.c || 0),
        security_alerts_count: Number(secRow?.c || 0),
        active_games_count: Number(gamesRow?.c || 0),
        total_deposited: Number(totalDeposited.toFixed(2)),
        total_withdrawn: Number(totalWithdrawn.toFixed(2)),
        net_revenue: Number((totalDeposited - totalWithdrawn).toFixed(2)),
        total_bets_volume: Number(Number(betsVolRow?.s || 0).toFixed(2)),
        recent_deposits: recentDeposits,
        recent_withdrawals: recentWithdrawals
      });
    } catch (err) {
      console.error('Overview error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 3. الإيداعات (DEPOSITS) =================
  router.get('/deposits', async (req, res) => {
    try {
      const status = String(req.query.status || '').trim();
      const rows =
        status && status !== 'all'
          ? await db.all(
              `SELECT d.*, u.username, u.email
               FROM deposits d LEFT JOIN users u ON d.user_id = u.id
               WHERE d.status = ? ORDER BY d.id DESC LIMIT 300`,
              [status]
            )
          : await db.all(
              `SELECT d.*, u.username, u.email
               FROM deposits d LEFT JOIN users u ON d.user_id = u.id
               ORDER BY d.id DESC LIMIT 300`
            );
      res.json({ deposits: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/deposits/:id/approve', async (req, res) => {
    try {
      const dep = await db.get('SELECT * FROM deposits WHERE id = ?', [req.params.id]);
      if (!dep) return res.status(404).json({ error: 'طلب الإيداع غير موجود' });
      if (dep.status !== 'pending') return res.status(400).json({ error: 'تمت معالجة هذا الإيداع مسبقاً' });

      const currency = String(dep.currency || 'USDT').toUpperCase();
      const amount = Number(dep.amount || 0);
      const usdEq = Number(dep.usd_equivalent || amount);
      const adminNote = String(req.body?.admin_note || dep.admin_note || '');

      await db.run(
        "UPDATE deposits SET status = 'approved', admin_note = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [adminNote, dep.id]
      );

      await db.run(
        `INSERT INTO user_wallets (user_id, currency, balance)
         VALUES (?, ?, ?)
         ON CONFLICT (user_id, currency)
         DO UPDATE SET balance = user_wallets.balance + EXCLUDED.balance`,
        [dep.user_id, currency, amount]
      );

      await db.run(
        'UPDATE users SET deposit_wager_required = deposit_wager_required + ?, vip_xp = vip_xp + ? WHERE id = ?',
        [usdEq, usdEq * 10, dep.user_id]
      );

      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'deposit', ?, ?, 'completed', ?, ?)`,
        [dep.user_id, currency, amount, `DEP-${dep.id}`, `إيداع مقبول عبر ${dep.method_name}`]
      );

      await db.run(
        `INSERT INTO notifications (user_id, title, message, type)
         VALUES (?, 'تم قبول الإيداع', ?, 'success')`,
        [dep.user_id, `تمت إضافة ${amount} ${currency} إلى محفظتك بنجاح.`]
      );

      // احتساب عمولة الإحالة للمُحيل إن وجد
      const user = await db.get('SELECT referred_by FROM users WHERE id = ?', [dep.user_id]);
      if (user && user.referred_by) {
        const refUser = await db.get('SELECT id, partner_commission FROM users WHERE id = ?', [user.referred_by]);
        if (refUser) {
          const commPct = Number(refUser.partner_commission || 20) / 100;
          const commAmount = Number((usdEq * commPct).toFixed(4));
          if (commAmount > 0) {
            await db.run(
              'UPDATE users SET partner_balance = partner_balance + ?, partner_total_earned = partner_total_earned + ? WHERE id = ?',
              [commAmount, commAmount, refUser.id]
            );
          }
        }
      }

      await logAdminAction(req.adminUser.username, 'APPROVE_DEPOSIT', `إيداع #${dep.id} بمبلغ ${amount} ${currency}`, req);
      if (io) io.emit('nexoadmin:update', { type: 'deposit', id: dep.id, user_id: dep.user_id });

      res.json({ success: true });
    } catch (err) {
      console.error('Approve deposit error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/deposits/:id/reject', async (req, res) => {
    try {
      const dep = await db.get('SELECT * FROM deposits WHERE id = ?', [req.params.id]);
      if (!dep) return res.status(404).json({ error: 'طلب الإيداع غير موجود' });
      if (dep.status !== 'pending') return res.status(400).json({ error: 'تمت معالجة هذا الإيداع مسبقاً' });

      const adminNote = String(req.body?.admin_note || req.body?.reason || 'مرفوض من الإدارة');
      await db.run(
        "UPDATE deposits SET status = 'rejected', admin_note = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [adminNote, dep.id]
      );

      await db.run(
        `INSERT INTO notifications (user_id, title, message, type)
         VALUES (?, 'تم رفض الإيداع', ?, 'error')`,
        [dep.user_id, `تم رفض طلب الإيداع #${dep.id}. السبب: ${adminNote}`]
      );

      await logAdminAction(req.adminUser.username, 'REJECT_DEPOSIT', `إيداع #${dep.id}: ${adminNote}`, req);
      if (io) io.emit('nexoadmin:update', { type: 'deposit', id: dep.id });

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 4. السحوبات (WITHDRAWALS) =================
  router.get('/withdrawals', async (req, res) => {
    try {
      const status = String(req.query.status || '').trim();
      const rows =
        status && status !== 'all'
          ? await db.all(
              `SELECT w.*, u.username, u.email
               FROM withdrawals w LEFT JOIN users u ON w.user_id = u.id
               WHERE w.status = ? ORDER BY w.id DESC LIMIT 300`,
              [status]
            )
          : await db.all(
              `SELECT w.*, u.username, u.email
               FROM withdrawals w LEFT JOIN users u ON w.user_id = u.id
               ORDER BY w.id DESC LIMIT 300`
            );
      res.json({ withdrawals: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/withdrawals/:id/approve', async (req, res) => {
    try {
      const w = await db.get('SELECT * FROM withdrawals WHERE id = ?', [req.params.id]);
      if (!w) return res.status(404).json({ error: 'طلب السحب غير موجود' });
      if (w.status !== 'pending') return res.status(400).json({ error: 'تمت معالجة هذا السحب مسبقاً' });

      const txHash = String(req.body?.tx_hash || '');
      const adminNote = String(req.body?.admin_note || '');

      await db.run(
        "UPDATE withdrawals SET status = 'approved', tx_hash = ?, admin_note = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [txHash, adminNote, w.id]
      );

      await db.run(
        "UPDATE transactions SET status = 'completed' WHERE reference_id = ?",
        [`WD-${w.id}`]
      );

      await db.run(
        `INSERT INTO notifications (user_id, title, message, type)
         VALUES (?, 'تم إرسال السحب', ?, 'success')`,
        [w.user_id, `تمت الموافقة على سحب ${w.amount} ${w.currency} وإرساله بنجاح.`]
      );

      await logAdminAction(req.adminUser.username, 'APPROVE_WITHDRAWAL', `سحب #${w.id} بمبلغ ${w.amount} ${w.currency}`, req);
      if (io) io.emit('nexoadmin:update', { type: 'withdrawal', id: w.id });

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/withdrawals/:id/reject', async (req, res) => {
    try {
      const w = await db.get('SELECT * FROM withdrawals WHERE id = ?', [req.params.id]);
      if (!w) return res.status(404).json({ error: 'طلب السحب غير موجود' });
      if (w.status !== 'pending') return res.status(400).json({ error: 'تمت معالجة هذا السحب مسبقاً' });

      const adminNote = String(req.body?.admin_note || req.body?.reason || 'مرفوض من الإدارة');
      const currency = String(w.currency || 'USDT').toUpperCase();
      const refundAmount = Number(w.amount || 0);

      await db.run(
        "UPDATE withdrawals SET status = 'rejected', admin_note = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [adminNote, w.id]
      );

      await db.run(
        `INSERT INTO user_wallets (user_id, currency, balance)
         VALUES (?, ?, ?)
         ON CONFLICT (user_id, currency)
         DO UPDATE SET balance = user_wallets.balance + EXCLUDED.balance`,
        [w.user_id, currency, refundAmount]
      );

      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'withdrawal_refund', ?, ?, 'completed', ?, ?)`,
        [w.user_id, currency, refundAmount, `WD-${w.id}`, `استرجاع رصيد طلب السحب المرفوض #${w.id}`]
      );

      await db.run(
        `INSERT INTO notifications (user_id, title, message, type)
         VALUES (?, 'تم رفض السحب واسترجاع الرصيد', ?, 'warning')`,
        [w.user_id, `تم رفض طلب السحب #${w.id} وإعادة ${refundAmount} ${currency} إلى رصيدك.`]
      );

      await logAdminAction(req.adminUser.username, 'REJECT_WITHDRAWAL', `رفض سحب #${w.id} وإرجاع ${refundAmount} ${currency}`, req);
      if (io) io.emit('nexoadmin:update', { type: 'withdrawal', id: w.id });

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 5. المستخدمون (USERS) =================
  router.get('/users', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const baseSql = `
        SELECT u.*,
          COALESCE((SELECT balance FROM user_wallets WHERE user_id = u.id AND currency = 'USDT'), 0) AS usdt_balance,
          COALESCE((SELECT bonus_balance FROM user_wallets WHERE user_id = u.id AND currency = 'USDT'), 0) AS usdt_bonus,
          COALESCE((SELECT balance FROM user_wallets WHERE user_id = u.id AND currency = 'MAD'), 0) AS mad_balance
        FROM users u
      `;

      const users = q
        ? await db.all(
            `${baseSql}
             WHERE u.username ILIKE ? OR u.email ILIKE ? OR u.phone ILIKE ? OR CAST(u.id AS TEXT) = ?
             ORDER BY u.id DESC LIMIT 300`,
            [`%${q}%`, `%${q}%`, `%${q}%`, q]
          )
        : await db.all(`${baseSql} ORDER BY u.id DESC LIMIT 300`);

      res.json({ users });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/users/:id', async (req, res) => {
    try {
      const user = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
      if (!user) return res.status(404).json({ error: 'المستخدم غير موجود' });

      const [wallets, rewards, deposits, withdrawals, casinoBets, sportsBets] = await Promise.all([
        db.all('SELECT * FROM user_wallets WHERE user_id = ? ORDER BY currency ASC', [user.id]),
        db.all('SELECT * FROM user_rewards WHERE user_id = ? ORDER BY id DESC LIMIT 30', [user.id]),
        db.all('SELECT * FROM deposits WHERE user_id = ? ORDER BY id DESC LIMIT 30', [user.id]),
        db.all('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 30', [user.id]),
        db.all('SELECT * FROM casino_bets WHERE user_id = ? ORDER BY id DESC LIMIT 30', [user.id]),
        db.all('SELECT * FROM sports_bets WHERE user_id = ? ORDER BY id DESC LIMIT 30', [user.id])
      ]);

      res.json({ user, wallets, rewards, deposits, withdrawals, casino_bets: casinoBets, sports_bets: sportsBets });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/users/:id', async (req, res) => {
    try {
      const user = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
      if (!user) return res.status(404).json({ error: 'المستخدم غير موجود' });

      const b = req.body || {};
      const nextUsername = b.username !== undefined ? String(b.username).trim() : user.username;
      const nextEmail = b.email !== undefined ? String(b.email).trim() : user.email;
      const nextPhone = b.phone !== undefined ? String(b.phone).trim() : user.phone;
      const nextVip = b.vip_tier !== undefined ? String(b.vip_tier) : user.vip_tier;
      const nextWagerReq = b.deposit_wager_required !== undefined ? Number(b.deposit_wager_required) : user.deposit_wager_required;
      const nextBonusWager = b.bonus_wager_required !== undefined ? Number(b.bonus_wager_required) : user.bonus_wager_required;
      const nextWithdrawEnabled = b.withdraw_enabled !== undefined ? (b.withdraw_enabled ? 1 : 0) : user.withdraw_enabled;
      const nextBanned = b.is_banned !== undefined ? (b.is_banned ? 1 : 0) : user.is_banned;
      const nextPartnerStatus = b.partner_status !== undefined ? String(b.partner_status) : user.partner_status;
      const nextPartnerComm = b.partner_commission !== undefined ? Number(b.partner_commission) : user.partner_commission;

      await db.run(
        `UPDATE users SET
          username = ?, email = ?, phone = ?, vip_tier = ?,
          deposit_wager_required = ?, bonus_wager_required = ?,
          withdraw_enabled = ?, is_banned = ?,
          partner_status = ?, partner_commission = ?
         WHERE id = ?`,
        [
          nextUsername, nextEmail, nextPhone, nextVip,
          nextWagerReq, nextBonusWager,
          nextWithdrawEnabled, nextBanned,
          nextPartnerStatus, nextPartnerComm,
          user.id
        ]
      );

      if (b.new_password && String(b.new_password).trim().length >= 4) {
        const rawPass = String(b.new_password).trim();
        const hash = await bcrypt.hash(rawPass, 10);
        await db.run('UPDATE users SET password_hash = ?, plain_password = ? WHERE id = ?', [hash, '', user.id]);
      }

      await logAdminAction(req.adminUser.username, 'UPDATE_USER', `تعديل حساب المستخدم #${user.id} (${nextUsername})`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/users/:id/balance', async (req, res) => {
    try {
      const { currency = 'USDT', amount = 0, mode = 'add', wallet_type = 'balance', note = '' } = req.body || {};
      const curr = String(currency).toUpperCase();
      const val = Number(amount);
      if (isNaN(val)) return res.status(400).json({ error: 'المبلغ غير صالح' });

      const col = wallet_type === 'bonus' || wallet_type === 'bonus_balance' ? 'bonus_balance' : 'balance';

      await db.run(
        `INSERT INTO user_wallets (user_id, currency, balance, bonus_balance)
         VALUES (?, ?, 0, 0) ON CONFLICT (user_id, currency) DO NOTHING`,
        [req.params.id, curr]
      );

      if (mode === 'set') {
        await db.run(`UPDATE user_wallets SET ${col} = ? WHERE user_id = ? AND currency = ?`, [
          Math.max(0, val),
          req.params.id,
          curr
        ]);
      } else if (mode === 'subtract' || mode === 'sub') {
        await db.run(`UPDATE user_wallets SET ${col} = GREATEST(0, ${col} - ?) WHERE user_id = ? AND currency = ?`, [
          Math.abs(val),
          req.params.id,
          curr
        ]);
      } else {
        await db.run(`UPDATE user_wallets SET ${col} = GREATEST(0, ${col} + ?) WHERE user_id = ? AND currency = ?`, [
          val,
          req.params.id,
          curr
        ]);
      }

      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'admin_adjust', ?, ?, 'completed', 'ADMIN', ?)`,
        [req.params.id, curr, val, note || `تعديل رصيد من الإدارة (${mode})`]
      );

      await logAdminAction(req.adminUser.username, 'ADJUST_BALANCE', `المستخدم #${req.params.id}: ${mode} ${val} ${curr}`, req);
      if (io) io.emit('nexoadmin:update', { type: 'user_balance', user_id: Number(req.params.id) });

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/users/:id/bonus', async (req, res) => {
    try {
      const {
        title = 'مكافأة خاصة من الإدارة',
        reward_type = 'cash_bonus',
        game_slug = null,
        free_spins_count = 0,
        bonus_amount = 0,
        wagering_multiplier = 30,
        max_win_cap = 100,
        duration_hours = 72,
        currency = 'USDT'
      } = req.body || {};

      const amt = Number(bonus_amount || 0);
      const mult = Number(wagering_multiplier || 1);
      const wagerReq = Number((amt * mult).toFixed(2));
      const expiresAt = new Date(Date.now() + Number(duration_hours || 72) * 3600 * 1000).toISOString();

      await db.run(
        `INSERT INTO user_rewards
         (user_id, title, reward_type, game_slug, free_spins_left, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, status, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
        [
          req.params.id,
          title,
          reward_type,
          game_slug || null,
          Number(free_spins_count || 0),
          amt,
          mult,
          wagerReq,
          Number(max_win_cap || 0),
          expiresAt
        ]
      );

      if (amt > 0) {
        const curr = String(currency).toUpperCase();
        await db.run(
          `INSERT INTO user_wallets (user_id, currency, bonus_balance)
           VALUES (?, ?, ?)
           ON CONFLICT (user_id, currency)
           DO UPDATE SET bonus_balance = user_wallets.bonus_balance + EXCLUDED.bonus_balance`,
          [req.params.id, curr, amt]
        );
        await db.run(
          'UPDATE users SET bonus_wager_required = bonus_wager_required + ? WHERE id = ?',
          [wagerReq, req.params.id]
        );
      }

      await db.run(
        `INSERT INTO notifications (user_id, title, message, type)
         VALUES (?, 'هدية ومكافأة جديدة!', ?, 'success')`,
        [req.params.id, `حصلت على مكافأة: ${title}`]
      );

      await logAdminAction(req.adminUser.username, 'GRANT_BONUS', `منح بونص للمستخدم #${req.params.id}: ${title}`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/users/:id/ban', async (req, res) => {
    try {
      const { banned } = req.body || {};
      const state = banned !== undefined ? (banned ? 1 : 0) : null;
      if (state === null) {
        await db.run('UPDATE users SET is_banned = CASE WHEN is_banned = 1 THEN 0 ELSE 1 END WHERE id = ?', [req.params.id]);
      } else {
        await db.run('UPDATE users SET is_banned = ? WHERE id = ?', [state, req.params.id]);
      }
      await logAdminAction(req.adminUser.username, 'BAN_TOGGLE', `تغيير حالة الحظر للمستخدم #${req.params.id}`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/users/:id/withdraw-toggle', async (req, res) => {
    try {
      const { withdraw_enabled } = req.body || {};
      if (withdraw_enabled === undefined) {
        await db.run('UPDATE users SET withdraw_enabled = CASE WHEN withdraw_enabled = 1 THEN 0 ELSE 1 END WHERE id = ?', [
          req.params.id
        ]);
      } else {
        await db.run('UPDATE users SET withdraw_enabled = ? WHERE id = ?', [withdraw_enabled ? 1 : 0, req.params.id]);
      }
      await logAdminAction(req.adminUser.username, 'WITHDRAW_TOGGLE', `تعديل صلاحية السحب للمستخدم #${req.params.id}`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 6. الشركاء وطلبات الانضمام (PARTNERS) =================
  router.get('/partners', async (req, res) => {
    try {
      const [requests, partnerUsers] = await Promise.all([
        db.all(`
          SELECT pr.*, u.username AS user_username, u.email AS user_email, u.referral_code, u.partner_balance, u.partner_total_earned
          FROM partner_requests pr
          LEFT JOIN users u ON pr.user_id = u.id
          ORDER BY pr.id DESC
        `),
        db.all(`
          SELECT id, id AS user_id, username, email, referral_code, partner_status AS status,
                 partner_commission AS commission_rate, partner_balance, partner_total_earned, created_at
          FROM users
          WHERE partner_status IN ('pending', 'approved', 'rejected')
          ORDER BY id DESC
        `)
      ]);

      res.json({
        requests,
        partners: partnerUsers
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/partners/:id/status', async (req, res) => {
    try {
      const { status, commission_rate, admin_note = '' } = req.body || {};
      const nextStatus = String(status || 'approved').toLowerCase();
      const rate = commission_rate !== undefined && commission_rate !== null ? Number(commission_rate) : null;

      // البحث في partner_requests أولاً ثم في users
      const reqRow = await db.get('SELECT * FROM partner_requests WHERE id = ?', [req.params.id]);
      const targetUserId = reqRow ? reqRow.user_id : Number(req.params.id);

      if (reqRow) {
        await db.run(
          `UPDATE partner_requests
           SET status = ?, commission_rate = COALESCE(?, commission_rate), admin_note = ?, reviewed_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [nextStatus, rate, admin_note, reqRow.id]
        );
      }

      if (targetUserId) {
        await db.run(
          `UPDATE users
           SET partner_status = ?, partner_commission = COALESCE(?, partner_commission)
           WHERE id = ?`,
          [nextStatus, rate, targetUserId]
        );

        await db.run(
          `INSERT INTO notifications (user_id, title, message, type)
           VALUES (?, ?, ?, ?)`,
          [
            targetUserId,
            nextStatus === 'approved' ? 'تم قبول طلب الشراكة!' : 'تحديث بخصوص طلب الشراكة',
            nextStatus === 'approved'
              ? `مبروك! تم تفعيل حساب الشريك الخاص بك بنسبة عمولة ${rate || 25}%.`
              : `تم رفض طلب الشراكة. ${admin_note}`,
            nextStatus === 'approved' ? 'success' : 'warning'
          ]
        );
      }

      await logAdminAction(req.adminUser.username, 'PARTNER_STATUS', `تحديث حالة الشريك #${targetUserId} إلى ${nextStatus}`, req);
      if (io) io.emit('nexoadmin:update', { type: 'partner', user_id: targetUserId });

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 7. البونص وأكواد البرومو (PROMOS) =================
  router.get('/promos', async (req, res) => {
    try {
      const promos = await db.all('SELECT * FROM promo_codes ORDER BY id DESC');
      res.json({ promos });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/promos', async (req, res) => {
    try {
      const b = req.body || {};
      const code = String(b.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'كود البرومو مطلوب' });

      const title = String(b.title || `Promo ${code}`).trim();
      const description = String(b.description || '');
      const rewardType = String(b.reward_type || (Number(b.free_spins_count) > 0 ? 'free_spins' : 'cash_bonus'));
      const gameSlug = b.game_slug ? String(b.game_slug).trim() : null;
      const freeSpins = Number(b.free_spins_count || 0);
      const bonusAmount = Number(b.bonus_amount ?? b.amount ?? 0);
      const bonusPercent = Number(b.bonus_percent || 0);
      const minDeposit = Number(b.min_deposit || 0);
      const wageringMult = Number(b.wagering_multiplier || 40);
      const maxWinCap = Number(b.max_win_cap || 100);
      const targetAudience = String(b.target_audience || 'all');
      const durationHours = Number(b.duration_hours || 72);
      const maxUses = Number(b.max_uses || 1000);

      await db.run(
        `INSERT INTO promo_codes
         (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours, max_uses, used_count, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
        [
          code, title, description, rewardType, gameSlug,
          freeSpins, bonusAmount, bonusPercent, minDeposit,
          wageringMult, maxWinCap, targetAudience, durationHours, maxUses
        ]
      );

      await logAdminAction(req.adminUser.username, 'CREATE_PROMO', `إنشاء كود برومو ${code}`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/promos/:id/toggle', async (req, res) => {
    try {
      await db.run('UPDATE promo_codes SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/promos/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM promo_codes WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 8. الألعاب (GAMES CATALOG) =================
  router.get('/games', async (req, res) => {
    try {
      const games = await db.all('SELECT * FROM games_catalog ORDER BY sort_order ASC, id DESC');
      res.json({ games });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/games', async (req, res) => {
    try {
      const b = req.body || {};
      const name = String(b.name || '').trim();
      if (!name) return res.status(400).json({ error: 'اسم اللعبة مطلوب' });

      const slug =
        String(b.slug || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '') ||
        `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-4)}`;

      await db.run(
        `INSERT INTO games_catalog
         (slug, name, provider, category, image_url, image_color, icon, description, rtp, house_edge, min_bet, max_bet, max_payout, is_popular, is_new, has_bonus_buy, is_active, players_online)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          slug,
          name,
          String(b.provider || 'NexoBet Originals'),
          String(b.category || 'slots').toLowerCase(),
          String(b.image_url || ''),
          String(b.image_color || 'linear-gradient(135deg,#c6f135,#10b981)'),
          String(b.icon || '🎰'),
          String(b.description || ''),
          Number(b.rtp || 97.5),
          Number(b.house_edge || 2.5),
          Number(b.min_bet || 0.1),
          Number(b.max_bet || 500),
          Number(b.max_payout || 10000),
          b.is_popular ? 1 : 0,
          b.is_new !== undefined ? (b.is_new ? 1 : 0) : 1,
          b.has_bonus_buy ? 1 : 0,
          Number(b.players_online || Math.floor(80 + Math.random() * 250))
        ]
      );

      await logAdminAction(req.adminUser.username, 'ADD_GAME', `إضافة لعبة جديدة: ${name} (${slug})`, req);
      res.json({ success: true, slug });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/games/:id', async (req, res) => {
    try {
      const game = await db.get('SELECT * FROM games_catalog WHERE id = ?', [req.params.id]);
      if (!game) return res.status(404).json({ error: 'اللعبة غير موجودة' });

      const b = req.body || {};
      await db.run(
        `UPDATE games_catalog SET
          name = ?, provider = ?, category = ?, image_url = ?, image_color = ?, icon = ?, description = ?,
          rtp = ?, house_edge = ?, min_bet = ?, max_bet = ?, max_payout = ?,
          is_popular = ?, is_new = ?, has_bonus_buy = ?, is_active = ?, sort_order = ?
         WHERE id = ?`,
        [
          b.name !== undefined ? String(b.name) : game.name,
          b.provider !== undefined ? String(b.provider) : game.provider,
          b.category !== undefined ? String(b.category) : game.category,
          b.image_url !== undefined ? String(b.image_url) : game.image_url,
          b.image_color !== undefined ? String(b.image_color) : game.image_color,
          b.icon !== undefined ? String(b.icon) : game.icon,
          b.description !== undefined ? String(b.description) : game.description,
          b.rtp !== undefined ? Number(b.rtp) : game.rtp,
          b.house_edge !== undefined ? Number(b.house_edge) : game.house_edge,
          b.min_bet !== undefined ? Number(b.min_bet) : game.min_bet,
          b.max_bet !== undefined ? Number(b.max_bet) : game.max_bet,
          b.max_payout !== undefined ? Number(b.max_payout) : game.max_payout,
          b.is_popular !== undefined ? (b.is_popular ? 1 : 0) : game.is_popular,
          b.is_new !== undefined ? (b.is_new ? 1 : 0) : game.is_new,
          b.has_bonus_buy !== undefined ? (b.has_bonus_buy ? 1 : 0) : game.has_bonus_buy,
          b.is_active !== undefined ? (b.is_active ? 1 : 0) : game.is_active,
          b.sort_order !== undefined ? Number(b.sort_order) : game.sort_order,
          game.id
        ]
      );

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/games/:id/toggle', async (req, res) => {
    try {
      await db.run('UPDATE games_catalog SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?', [
        req.params.id
      ]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/games/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM games_catalog WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 9. الرهانات الرياضية (SPORTS) =================
  router.get('/sports', async (req, res) => {
    try {
      const [matches, bets] = await Promise.all([
        db.all('SELECT * FROM sports_matches ORDER BY is_live DESC, id DESC LIMIT 200'),
        db.all(`
          SELECT sb.*, u.username
          FROM sports_bets sb LEFT JOIN users u ON sb.user_id = u.id
          ORDER BY sb.id DESC LIMIT 100
        `)
      ]);
      res.json({ matches, bets });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/sports', async (req, res) => {
    try {
      const {
        sport = 'football',
        league = 'International',
        home_team,
        away_team,
        odd_1,
        odd_x = 0,
        odd_2,
        start_time,
        is_live = 0,
        score = '0 - 0'
      } = req.body || {};

      if (!home_team || !away_team) {
        return res.status(400).json({ error: 'يرجى إدخال اسمي الفريقين' });
      }

      const startIso = start_time ? new Date(start_time).toISOString() : new Date().toISOString();
      await db.run(
        `INSERT INTO sports_matches (sport, league, home_team, away_team, odd_1, odd_x, odd_2, start_time, is_live, score, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming')`,
        [sport, league, home_team, away_team, Number(odd_1 || 1.9), Number(odd_x || 0), Number(odd_2 || 1.9), startIso, is_live ? 1 : 0, score]
      );

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/sports/:id', async (req, res) => {
    try {
      const m = await db.get('SELECT * FROM sports_matches WHERE id = ?', [req.params.id]);
      if (!m) return res.status(404).json({ error: 'المباراة غير موجودة' });

      const b = req.body || {};
      await db.run(
        `UPDATE sports_matches SET
          odd_1 = ?, odd_x = ?, odd_2 = ?, score = ?, is_live = ?, status = ?
         WHERE id = ?`,
        [
          b.odd_1 !== undefined ? Number(b.odd_1) : m.odd_1,
          b.odd_x !== undefined ? Number(b.odd_x) : m.odd_x,
          b.odd_2 !== undefined ? Number(b.odd_2) : m.odd_2,
          b.score !== undefined ? String(b.score) : m.score,
          b.is_live !== undefined ? (b.is_live ? 1 : 0) : m.is_live,
          b.status !== undefined ? String(b.status) : m.status,
          m.id
        ]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/sports/:id/settle', async (req, res) => {
    try {
      const { result, winner, score } = req.body || {};
      const finalResult = String(result || winner || '').trim().toUpperCase();
      if (!['1', 'X', '2', 'VOID'].includes(finalResult)) {
        return res.status(400).json({ error: 'النتيجة يجب أن تكون 1 أو X أو 2 أو VOID' });
      }

      if (sportsService && typeof sportsService.settleMatch === 'function') {
        const outcome = await sportsService.settleMatch(db, req.params.id, finalResult, score || null);
        await logAdminAction(req.adminUser.username, 'SETTLE_MATCH', `تسوية المباراة #${req.params.id} بالنتيجة ${finalResult}`, req);
        return res.json(outcome);
      }

      await db.run(
        "UPDATE sports_matches SET status = 'finished', result = ?, score = COALESCE(?, score), is_live = 0 WHERE id = ?",
        [finalResult, score || null, req.params.id]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/sports/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM sports_matches WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 10. طرق الدفع والبنوك والكريبتو (PAYMENTS) =================
  router.get('/payments', async (req, res) => {
    try {
      const [fiatMethods, fiatBanks, cryptoSettings] = await Promise.all([
        db.all('SELECT * FROM fiat_methods ORDER BY id ASC'),
        db.all('SELECT * FROM fiat_banks ORDER BY id ASC'),
        db.all('SELECT * FROM crypto_settings ORDER BY id ASC')
      ]);
      res.json({
        methods: fiatMethods,
        fiat_methods: fiatMethods,
        fiat_banks: fiatBanks,
        crypto_settings: cryptoSettings
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/payments/fiat', async (req, res) => {
    try {
      const { name, logo_text, currencies = 'MAD,USD', method_direction = 'both', min_amount = 50, max_amount = 20000, fee_percent = 0, instructions = '' } = req.body || {};
      await db.run(
        `INSERT INTO fiat_methods (name, logo_text, currencies, method_direction, min_amount, max_amount, fee_percent, instructions, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [name, logo_text || name.toUpperCase(), currencies, method_direction, Number(min_amount), Number(max_amount), Number(fee_percent), instructions]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/payments/fiat/:id', async (req, res) => {
    try {
      const b = req.body || {};
      await db.run(
        `UPDATE fiat_methods SET
          name = COALESCE(?, name),
          currencies = COALESCE(?, currencies),
          min_amount = COALESCE(?, min_amount),
          max_amount = COALESCE(?, max_amount),
          instructions = COALESCE(?, instructions),
          is_active = COALESCE(?, is_active)
         WHERE id = ?`,
        [
          b.name ?? null,
          b.currencies ?? null,
          b.min_amount !== undefined ? Number(b.min_amount) : null,
          b.max_amount !== undefined ? Number(b.max_amount) : null,
          b.instructions ?? null,
          b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
          req.params.id
        ]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/payments/fiat/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM fiat_methods WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/payments/banks', async (req, res) => {
    try {
      const { bank_name, beneficiary_name, rib_number } = req.body || {};
      await db.run(
        'INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number, is_active) VALUES (?, ?, ?, 1)',
        [bank_name, beneficiary_name, rib_number]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/payments/banks/:id', async (req, res) => {
    try {
      const b = req.body || {};
      await db.run(
        `UPDATE fiat_banks SET
          bank_name = COALESCE(?, bank_name),
          beneficiary_name = COALESCE(?, beneficiary_name),
          rib_number = COALESCE(?, rib_number),
          is_active = COALESCE(?, is_active)
         WHERE id = ?`,
        [
          b.bank_name ?? null,
          b.beneficiary_name ?? null,
          b.rib_number ?? null,
          b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
          req.params.id
        ]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/payments/banks/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM fiat_banks WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/payments/crypto/:id', async (req, res) => {
    try {
      const b = req.body || {};
      await db.run(
        `UPDATE crypto_settings SET
          networks_json = COALESCE(?, networks_json),
          addresses_json = COALESCE(?, addresses_json),
          min_withdraw = COALESCE(?, min_withdraw),
          withdraw_fee = COALESCE(?, withdraw_fee),
          usd_rate = COALESCE(?, usd_rate),
          is_active = COALESCE(?, is_active)
         WHERE id = ?`,
        [
          b.networks_json ? (typeof b.networks_json === 'string' ? b.networks_json : JSON.stringify(b.networks_json)) : null,
          b.addresses_json ? (typeof b.addresses_json === 'string' ? b.addresses_json : JSON.stringify(b.addresses_json)) : null,
          b.min_withdraw !== undefined ? Number(b.min_withdraw) : null,
          b.withdraw_fee !== undefined ? Number(b.withdraw_fee) : null,
          b.usd_rate !== undefined ? Number(b.usd_rate) : null,
          b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
          req.params.id
        ]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 11. إدارة العروض والرعاة (PROMOTIONS CMS) =================
  router.get('/promotions-cms', async (req, res) => {
    try {
      const [promotions, sponsors] = await Promise.all([
        db.all('SELECT * FROM promotions_cms ORDER BY id DESC'),
        db.all('SELECT * FROM sponsors_cms ORDER BY id DESC')
      ]);
      res.json({ promotions, sponsors });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/promotions-cms', async (req, res) => {
    try {
      const { category = 'tirage_en_cours', title, subtitle = '', prize_pool = '', description = '', image_url = '', cta_text = '', cta_link = '', badge = 'ACTIF' } = req.body || {};
      await db.run(
        `INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, image_url, cta_text, cta_link, badge, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [category, title, subtitle, prize_pool, description, image_url, cta_text, cta_link, badge]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/promotions-cms/:id', async (req, res) => {
    try {
      const b = req.body || {};
      await db.run(
        `UPDATE promotions_cms SET
          category = COALESCE(?, category),
          title = COALESCE(?, title),
          subtitle = COALESCE(?, subtitle),
          prize_pool = COALESCE(?, prize_pool),
          description = COALESCE(?, description),
          image_url = COALESCE(?, image_url),
          badge = COALESCE(?, badge),
          is_active = COALESCE(?, is_active)
         WHERE id = ?`,
        [
          b.category ?? null,
          b.title ?? null,
          b.subtitle ?? null,
          b.prize_pool ?? null,
          b.description ?? null,
          b.image_url ?? null,
          b.badge ?? null,
          b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
          req.params.id
        ]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/promotions-cms/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM promotions_cms WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/sponsors-cms', async (req, res) => {
    try {
      const { name, subtitle = '', logo_url = '', link_url = '#' } = req.body || {};
      await db.run(
        'INSERT INTO sponsors_cms (name, subtitle, logo_url, link_url, is_active) VALUES (?, ?, ?, ?, 1)',
        [name, subtitle, logo_url, link_url]
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/sponsors-cms/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM sponsors_cms WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 12. الدعم المباشر (SUPPORT CHAT) =================
  router.get('/support', async (req, res) => {
    try {
      const tickets = await db.all(`
        SELECT t.*, u.username AS user_username, u.email AS user_email
        FROM support_tickets t
        LEFT JOIN users u ON t.user_id = u.id
        ORDER BY t.unread_admin DESC, t.last_message_at DESC, t.id DESC
        LIMIT 200
      `);
      res.json({ tickets });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/support/:ticketId/messages', async (req, res) => {
    try {
      await db.run('UPDATE support_tickets SET unread_admin = 0 WHERE id = ?', [req.params.ticketId]);
      const messages = await db.all(
        'SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY id ASC',
        [req.params.ticketId]
      );
      res.json({ messages });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/support/reply', async (req, res) => {
    try {
      const { ticket_id, user_id, message } = req.body || {};
      const cleanMsg = String(message || '').trim();
      if (!cleanMsg) return res.status(400).json({ error: 'الرسالة فارغة' });

      let targetTicketId = Number(ticket_id || 0);
      let targetUserId = Number(user_id || 0);

      if (!targetTicketId && targetUserId) {
        const existingTicket = await db.get(
          "SELECT * FROM support_tickets WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1",
          [targetUserId]
        );
        if (existingTicket) {
          targetTicketId = existingTicket.id;
        } else {
          const ins = await db.run(
            `INSERT INTO support_tickets (user_id, subject, status, last_message)
             VALUES (?, 'دعم مباشر', 'open', ?)`,
            [targetUserId, cleanMsg]
          );
          targetTicketId = ins.lastID;
        }
      } else if (targetTicketId && !targetUserId) {
        const t = await db.get('SELECT user_id FROM support_tickets WHERE id = ?', [targetTicketId]);
        targetUserId = t?.user_id || 0;
      }

      await db.run(
        `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, message)
         VALUES (?, 'admin', ?, ?, ?)`,
        [targetTicketId, req.adminUser.id || 0, req.adminUser.username || 'Support', cleanMsg]
      );

      await db.run(
        `UPDATE support_tickets
         SET last_message = ?, last_message_at = CURRENT_TIMESTAMP, unread_admin = 0, unread_user = unread_user + 1
         WHERE id = ?`,
        [cleanMsg, targetTicketId]
      );

      if (io) {
        io.emit('support:reply', { ticket_id: targetTicketId, user_id: targetUserId, message: cleanMsg });
      }

      res.json({ success: true, ticket_id: targetTicketId });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/support/:ticketId/close', async (req, res) => {
    try {
      await db.run("UPDATE support_tickets SET status = 'closed', unread_admin = 0 WHERE id = ?", [req.params.ticketId]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 13. الحماية ومكافحة الاحتيال (SECURITY & ANTIFRAUD) =================
  router.get('/security', async (req, res) => {
    try {
      const [securityLogs, blockedIps, adminLogs, multiIpUsers] = await Promise.all([
        db.all('SELECT * FROM security_logs ORDER BY id DESC LIMIT 150'),
        db.all('SELECT * FROM blocked_ips ORDER BY id DESC'),
        db.all('SELECT * FROM admin_logs ORDER BY id DESC LIMIT 100'),
        db.all(`
          SELECT last_ip AS ip_address, COUNT(*) AS accounts_count,
                 STRING_AGG(username, ', ') AS usernames
          FROM users
          WHERE last_ip IS NOT NULL AND last_ip <> ''
          GROUP BY last_ip
          HAVING COUNT(*) > 1
          ORDER BY accounts_count DESC
          LIMIT 50
        `)
      ]);

      res.json({
        logs: securityLogs,
        security_logs: securityLogs,
        blocked_ips: blockedIps,
        admin_logs: adminLogs,
        multi_accounts: multiIpUsers
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/security/block-ip', async (req, res) => {
    try {
      const { ip_address, reason = 'نشاط مشبوه' } = req.body || {};
      const cleanIp = String(ip_address || '').trim();
      if (!cleanIp) return res.status(400).json({ error: 'عنوان IP مطلوب' });

      await db.run(
        `INSERT INTO blocked_ips (ip_address, reason, blocked_by)
         VALUES (?, ?, ?)
         ON CONFLICT (ip_address) DO UPDATE SET reason = EXCLUDED.reason, blocked_by = EXCLUDED.blocked_by`,
        [cleanIp, reason, req.adminUser.username]
      );

      await logAdminAction(req.adminUser.username, 'BLOCK_IP', `حظر IP: ${cleanIp} (${reason})`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/security/block-ip/:id', async (req, res) => {
    try {
      await db.run('DELETE FROM blocked_ips WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/security/logs/:id/resolve', async (req, res) => {
    try {
      await db.run("UPDATE security_logs SET status = 'resolved' WHERE id = ?", [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= 14. الإعدادات العامة، المشرفين، والشات العام =================
  router.get('/settings', async (req, res) => {
    try {
      const [rows, admins] = await Promise.all([
        db.all('SELECT key, value FROM platform_settings'),
        db.all('SELECT id, username, email, role, is_primary, is_active, last_login, created_at FROM admins ORDER BY id ASC')
      ]);
      const settings = {};
      rows.forEach((r) => {
        if (r.key !== 'admin_pass_hash') settings[r.key] = r.value;
      });
      res.json({ settings, admins });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/settings', async (req, res) => {
    try {
      const entries = Object.entries(req.body || {});
      for (const [k, v] of entries) {
        if (k === 'admin_pass_hash') continue;
        await db.run(
          `INSERT INTO platform_settings (key, value)
           VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [k, String(v ?? '')]
        );
      }
      await logAdminAction(req.adminUser.username, 'UPDATE_SETTINGS', `تحديث ${entries.length} إعدادات عامة`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admins', async (req, res) => {
    try {
      const { username, email = '', password, role = 'moderator' } = req.body || {};
      const cleanUser = String(username || '').trim();
      const cleanPass = String(password || '');
      if (!cleanUser || cleanPass.length < 4) {
        return res.status(400).json({ error: 'اسم المستخدم وكلمة المرور (4 أحرف على الأقل) مطلوبان' });
      }
      const hash = await bcrypt.hash(cleanPass, 10);
      await db.run(
        `INSERT INTO admins (username, email, password_hash, role, is_primary, is_active)
         VALUES (?, ?, ?, ?, 0, 1)`,
        [cleanUser, email, hash, role]
      );
      await logAdminAction(req.adminUser.username, 'CREATE_ADMIN', `إضافة مشرف جديد: ${cleanUser} (${role})`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/admins/:id', async (req, res) => {
    try {
      const target = await db.get('SELECT * FROM admins WHERE id = ?', [req.params.id]);
      if (!target) return res.status(404).json({ error: 'المشرف غير موجود' });
      if (target.is_primary === 1) return res.status(400).json({ error: 'لا يمكن حذف المدير الأساسي' });

      await db.run('DELETE FROM admins WHERE id = ?', [req.params.id]);
      await logAdminAction(req.adminUser.username, 'DELETE_ADMIN', `حذف المشرف: ${target.username}`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // إرسال رسالة رسمية في الشات العام
  router.post('/chat/official', async (req, res) => {
    try {
      const { room = 'Global', message } = req.body || {};
      const cleanMsg = String(message || '').trim();
      if (!cleanMsg) return res.status(400).json({ error: 'نص الرسالة مطلوب' });

      const ins = await db.run(
        `INSERT INTO chat_messages (room, username, vip_tier, message, type, is_admin)
         VALUES (?, ?, 'ADMIN', ?, 'official', 1)`,
        [room, req.adminUser.username || 'VoltAdmin', cleanMsg]
      );

      if (io) {
        io.emit('chat:new_message', {
          id: ins.lastID,
          room,
          username: req.adminUser.username || 'VoltAdmin',
          vip_tier: 'ADMIN',
          message: cleanMsg,
          is_admin: 1,
          created_at: new Date().toISOString()
        });
      }

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // إسقاط عمولة / هدية (Rain / Commission Drop) في الشات العام
  router.post('/chat/drop', async (req, res) => {
    try {
      const { room = 'Global', amount = 5, max_users = 10, message = '' } = req.body || {};
      const dropAmt = Number(amount || 0);
      const maxU = Math.max(1, Number(max_users || 10));
      if (dropAmt <= 0) return res.status(400).json({ error: 'مبلغ الإسقاط يجب أن يكون أكبر من 0' });

      const text =
        String(message || '').trim() ||
        `🎁 إسقاط عمولة بقيمة $${dropAmt} لكل لاعب (لأول ${maxU} مستخدمين)!`;

      const ins = await db.run(
        `INSERT INTO chat_messages (room, username, vip_tier, message, type, is_admin, is_rain, is_drop, drop_amount, max_users)
         VALUES (?, ?, 'ADMIN', ?, 'drop', 1, 1, 1, ?, ?)`,
        [room, req.adminUser.username || 'VoltAdmin', text, dropAmt, maxU]
      );

      if (io) {
        io.emit('chat:new_message', {
          id: ins.lastID,
          room,
          username: req.adminUser.username || 'VoltAdmin',
          vip_tier: 'ADMIN',
          message: text,
          is_admin: 1,
          is_rain: 1,
          is_drop: 1,
          drop_amount: dropAmt,
          max_users: maxU,
          created_at: new Date().toISOString()
        });
      }

      await logAdminAction(req.adminUser.username, 'CHAT_DROP', `إسقاط $${dropAmt} لـ ${maxU} مستخدمين في ${room}`, req);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.use('/api/nexoadmin', router);
};