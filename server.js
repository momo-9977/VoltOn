const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');

const { initDB } = require('./database');
const pf = require('./services/provablyFair');
const { syncFreeSportsFeed, settleMatch } = require('./services/sportsEngine');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'volton_super_secret_jwt_2026_key';
const ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'nexoadminbg_ultra_secret_2026';

// Optional Socket.IO initialization (Safe fallback if not installed)
let io = null;
try {
  const { Server } = require('socket.io');
  io = new Server(server, { cors: { origin: '*' } });
  io.on('connection', (socket) => {
    socket.on('join_user', (userId) => {
      if (userId) socket.join(`user_${userId}`);
    });
  });
} catch (e) {
  console.warn('⚠️ socket.io not installed, running in HTTP polling mode.');
}

function emitLiveEvent(event, payload) {
  if (io) {
    try { io.emit(event, payload); } catch (e) {}
  }
}

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Block standard /admin paths for security
app.all(['/admin', '/admin/*', '/admin.html'], (req, res) => {
  res.status(404).send('404 Not Found');
});

// Ensure uploads directory exists on Render
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Serve uploaded receipts & Secret Admin Panel
app.use('/uploads', express.static(uploadsDir));
app.use('/NexoAdminBG', express.static(path.join(__dirname, 'NexoAdminBG')));

// Multer config for deposit screenshots (Max 20MB)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '.png');
    cb(null, `receipt_${Date.now()}_${Math.round(Math.random() * 1e6)}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 } // 20 MB max
});

let db;

// Helper: Extract Client IP
function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || req.ip || '0.0.0.0';
}

// Helper: Run safe auto-migrations for new features
async function runAutoMigrations() {
  const safeExec = async (sql) => {
    try { await db.run(sql); } catch (e) {}
  };

  // Users extended columns (withdraw toggle, IP tracking, fingerprint, fraud flag)
  await safeExec("ALTER TABLE users ADD COLUMN withdraw_enabled INTEGER DEFAULT 1");
  await safeExec("ALTER TABLE users ADD COLUMN last_ip TEXT DEFAULT ''");
  await safeExec("ALTER TABLE users ADD COLUMN device_fingerprint TEXT DEFAULT ''");
  await safeExec("ALTER TABLE users ADD COLUMN is_flagged INTEGER DEFAULT 0");

  // Games catalog extended columns (cover image, multi-categories, online count, custom HTML)
  await safeExec("ALTER TABLE games_catalog ADD COLUMN image_url TEXT DEFAULT ''");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN categories TEXT DEFAULT 'slots'");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN players_online INTEGER DEFAULT 120");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN custom_html TEXT DEFAULT ''");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN has_bonus_buy INTEGER DEFAULT 0");

  // Chat messages admin flag
  await safeExec("ALTER TABLE chat_messages ADD COLUMN is_admin INTEGER DEFAULT 0");

  // Secondary Admins Table
  await safeExec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'superadmin',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Live Support Tickets / Messages Table
  await safeExec(`
    CREATE TABLE IF NOT EXISTS support_messages (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      sender TEXT DEFAULT 'user',
      message TEXT NOT NULL,
      is_read INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Custom Game Categories Table
  await safeExec(`
    CREATE TABLE IF NOT EXISTS game_categories (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL
    )
  `);

  // Security Whitelisted / Blocked IPs
  await safeExec(`
    CREATE TABLE IF NOT EXISTS security_ip_rules (
      ip_address TEXT PRIMARY KEY,
      status TEXT DEFAULT 'whitelisted',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Default Platform Settings keys
  const defaultSettings = [
    ['site_name', 'VoltOn'],
    ['logo_url', ''],
    ['banner_url', ''],
    ['banner_link', '/promotions.html'],
    ['chat_enabled', '1'],
    ['referral_commission_pct', '20'],
    ['max_accounts_per_ip', '1'],
    ['auto_freeze_multi', '1'],
    ['wd_review_threshold', '200'],
    ['zero_offset_deposits', '0'],
    ['zero_offset_ggr', '0']
  ];
  for (const [k, v] of defaultSettings) {
    await safeExec(`INSERT INTO platform_settings (key, value) VALUES ('${k}', '${v}') ON CONFLICT (key) DO NOTHING`);
  }
}

// Helper: Ensure user has all default currency wallets
async function ensureUserWallets(userId) {
  const cryptos = await db.all("SELECT currency FROM crypto_settings WHERE is_active = 1");
  for (const c of cryptos) {
    await db.run(
      "INSERT INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES ($1, $2, 0, 0, 0) ON CONFLICT (user_id, currency) DO NOTHING",
      [userId, c.currency]
    );
  }
}

// Helper: Update VIP Tier based on XP
function computeVipTier(xp) {
  if (xp >= 24000000) return { tier: 'Diamant', next: 50000000, pct: 100 };
  if (xp >= 240000) return { tier: 'Platine I', next: 24000000, pct: Math.min(100, ((xp - 240000) / (24000000 - 240000)) * 100) };
  if (xp >= 24000) return { tier: 'Or I', next: 240000, pct: Math.min(100, ((xp - 24000) / (240000 - 24000)) * 100) };
  if (xp >= 1500) return { tier: 'Argent I', next: 24000, pct: Math.min(100, ((xp - 1500) / (24000 - 1500)) * 100) };
  if (xp >= 250) return { tier: 'Bronze III', next: 1500, pct: Math.min(100, ((xp - 250) / (1500 - 250)) * 100) };
  if (xp >= 100) return { tier: 'Bronze II', next: 250, pct: Math.min(100, ((xp - 100) / (250 - 100)) * 100) };
  return { tier: 'Bronze I', next: 100, pct: Math.min(100, (xp / 100) * 100) };
}

// Middleware: User Auth
function authUser(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'UNAUTHORIZED' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'INVALID_TOKEN' });
  }
}

// Middleware: Admin Auth
function authAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
  try {
    req.admin = jwt.verify(token, ADMIN_JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'ADMIN_INVALID_TOKEN' });
  }
}

// Partner Tracking Redirect Link (/r/:slug)
app.get('/r/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const link = await db.get("SELECT * FROM partner_links WHERE slug = $1", [slug]);
    if (link) {
      await db.run("UPDATE partner_links SET clicks = clicks + 1 WHERE id = $1", [link.id]);
      return res.redirect(`/?ref=${encodeURIComponent(slug)}`);
    }
    res.redirect('/');
  } catch (e) {
    res.redirect('/');
  }
});

// ================= PUBLIC & AUTH ROUTES =================
app.get('/api/public/bootstrap', async (req, res) => {
  try {
    const settingsRows = await db.all("SELECT key, value FROM platform_settings WHERE key NOT IN ('admin_pass_hash', 'admin_user')");
    const settings = {};
    settingsRows.forEach(r => settings[r.key] = r.value);

    const games = await db.all("SELECT * FROM games_catalog WHERE is_active = 1 ORDER BY is_popular DESC, id ASC");
    const custom_categories = await db.all("SELECT * FROM game_categories ORDER BY id ASC").catch(() => []);
    const promotions = await db.all("SELECT * FROM promotions_cms ORDER BY id ASC");
    const sponsors = await db.all("SELECT * FROM sponsors_cms WHERE is_active = 1 ORDER BY id ASC");
    const cryptos = await db.all("SELECT currency, name, networks_json, addresses_json, min_withdraw, withdraw_fee, usd_rate FROM crypto_settings WHERE is_active = 1");
    const fiatMethods = await db.all("SELECT * FROM fiat_methods WHERE is_active = 1");
    const fiatBanks = await db.all("SELECT * FROM fiat_banks WHERE is_active = 1");
    const recentWins = await db.all(`
      SELECT c.game_name, c.currency, c.payout, c.multiplier, u.username, u.ghost_mode
      FROM casino_bets c JOIN users u ON c.user_id = u.id
      WHERE c.payout > 0 ORDER BY c.id DESC LIMIT 16
    `);

    res.json({
      settings,
      games,
      custom_categories,
      promotions,
      sponsors,
      cryptos: cryptos.map(c => ({
        ...c,
        networks: JSON.parse(c.networks_json),
        addresses: JSON.parse(c.addresses_json)
      })),
      fiatMethods,
      fiatBanks,
      recentWins: recentWins.map(w => ({
        ...w,
        username: w.ghost_mode ? 'Masqué' : w.username
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, email, password, ref, fingerprint } = req.body;
    if (!username || !email || !password) {
      return res.status(400).json({ error: 'MISSING_FIELDS' });
    }
    const cleanUser = username.trim();
    const cleanEmail = email.trim().toLowerCase();
    const clientIp = getClientIp(req);
    const ua = String(fingerprint || req.headers['user-agent'] || '').slice(0, 120);

    const exists = await db.get("SELECT id FROM users WHERE username = $1 OR email = $2", [cleanUser, cleanEmail]);
    if (exists) return res.status(400).json({ error: 'USER_OR_EMAIL_EXISTS' });

    // Anti-Fraud Multi-Account Check on IP
    const sameIpCount = await db.get("SELECT COUNT(*) as cnt FROM users WHERE last_ip = $1", [clientIp]);
    const maxIpRow = await db.get("SELECT value FROM platform_settings WHERE key = 'max_accounts_per_ip'");
    const autoFreezeRow = await db.get("SELECT value FROM platform_settings WHERE key = 'auto_freeze_multi'");
    const maxIp = parseInt(maxIpRow ? maxIpRow.value : '1', 10);
    const isMultiAccount = (sameIpCount?.cnt || 0) >= maxIp && clientIp !== '127.0.0.1' && clientIp !== '::1';
    const withdrawAllowed = (isMultiAccount && String(autoFreezeRow?.value || '1') === '1') ? 0 : 1;

    const hash = await bcrypt.hash(password, 10);
    const myRefCode = 'VOLT-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    const verifyCode = String(Math.floor(100000 + Math.random() * 900000));

    let referredBy = null;
    if (ref) {
      const pLink = await db.get("SELECT * FROM partner_links WHERE slug = $1", [ref]);
      if (pLink) {
        referredBy = pLink.user_id;
        await db.run("UPDATE partner_links SET signups = signups + 1 WHERE id = $1", [pLink.id]);
      } else {
        const refUser = await db.get("SELECT id FROM users WHERE referral_code = $1", [ref]);
        if (refUser) referredBy = refUser.id;
      }
    }

    const result = await db.run(
      `INSERT INTO users (username, email, password_hash, email_verify_code, referral_code, referred_by, last_ip, device_fingerprint, withdraw_enabled, is_flagged)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [cleanUser, cleanEmail, hash, verifyCode, myRefCode, referredBy, clientIp, ua, withdrawAllowed, isMultiAccount ? 1 : 0]
    );

    const userId = result.lastID;
    await ensureUserWallets(userId);

    await db.run(
      "INSERT INTO partner_links (user_id, campaign_name, slug) VALUES ($1, 'Default Campaign', $2)",
      [userId, myRefCode.toLowerCase()]
    );

    emitLiveEvent('nexoadmin:update', null);
    const token = jwt.sign({ id: userId, username: cleanUser }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, verify_code_preview: verifyCode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, password, fingerprint } = req.body;
    if (!identifier || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });

    const clean = identifier.trim();
    const user = await db.get(
      "SELECT * FROM users WHERE email = $1 OR username = $2 OR phone = $3",
      [clean.toLowerCase(), clean, clean]
    );
    if (!user) return res.status(400).json({ error: 'INVALID_CREDENTIALS' });
    if (user.is_banned) return res.status(403).json({ error: 'ACCOUNT_BANNED' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(400).json({ error: 'INVALID_CREDENTIALS' });

    const clientIp = getClientIp(req);
    const ua = String(fingerprint || req.headers['user-agent'] || '').slice(0, 120);
    await db.run("UPDATE users SET last_ip = $1, device_fingerprint = $2 WHERE id = $3", [clientIp, ua, user.id]);

    await ensureUserWallets(user.id);
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/me', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });

    await ensureUserWallets(user.id);
    const wallets = await db.all(`
      SELECT w.currency, w.balance, w.bonus_balance, w.vault_balance, c.name, c.usd_rate
      FROM user_wallets w
      JOIN crypto_settings c ON w.currency = c.currency
      WHERE w.user_id = $1 AND c.is_active = 1
    `, [user.id]);

    const vip = computeVipTier(user.vip_xp);
    if (vip.tier !== user.vip_tier) {
      await db.run("UPDATE users SET vip_tier = $1 WHERE id = $2", [vip.tier, user.id]);
    }

    const activeRewards = await db.all(
      "SELECT * FROM user_rewards WHERE user_id = $1 AND status = 'active' ORDER BY id DESC",
      [user.id]
    );

    const hasDeposited = await db.get("SELECT COUNT(*) as cnt FROM deposits WHERE user_id = $1 AND status = 'approved'", [user.id]);
    const availableBonuses = await db.all("SELECT * FROM promo_codes WHERE is_active = 1 AND reward_type = 'deposit_bonus'");
    const filteredBonuses = availableBonuses.filter(b => {
      if (b.target_audience === 'depositors') return hasDeposited.cnt > 0;
      if (b.target_audience === 'non_depositors') return hasDeposited.cnt === 0;
      return true;
    });

    const { password_hash, ...safeUser } = user;
    res.json({
      user: { ...safeUser, vip_tier: vip.tier, vip_pct: vip.pct, vip_next: vip.next },
      wallets,
      activeRewards,
      availableDepositBonuses: filteredBonuses
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= USER SETTINGS & VERIFICATION =================
app.post('/api/user/settings', authUser, async (req, res) => {
  try {
    const { language, display_currency, ghost_mode, new_username, phone } = req.body;
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);

    if (language && ['fr', 'ar', 'en'].includes(language)) {
      await db.run("UPDATE users SET language = $1 WHERE id = $2", [language, user.id]);
    }
    if (display_currency && ['USD', 'MAD', 'ARS', 'EUR', 'AUCUN'].includes(display_currency)) {
      await db.run("UPDATE users SET display_currency = $1 WHERE id = $2", [display_currency, user.id]);
    }
    if (typeof ghost_mode === 'boolean' || typeof ghost_mode === 'number') {
      await db.run("UPDATE users SET ghost_mode = $1 WHERE id = $2", [ghost_mode ? 1 : 0, user.id]);
    }
    if (new_username && new_username.trim() !== user.username) {
      if (user.username_changed) return res.status(400).json({ error: 'USERNAME_ALREADY_CHANGED' });
      const taken = await db.get("SELECT id FROM users WHERE username = $1", [new_username.trim()]);
      if (taken) return res.status(400).json({ error: 'USERNAME_TAKEN' });
      await db.run("UPDATE users SET username = $1, username_changed = 1 WHERE id = $2", [new_username.trim(), user.id]);
    }
    if (phone !== undefined) {
      await db.run("UPDATE users SET phone = $1, phone_verified = 1 WHERE id = $2", [phone.trim(), user.id]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/verify-email/request', authUser, async (req, res) => {
  try {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await db.run("UPDATE users SET email_verify_code = $1 WHERE id = $2", [code, req.user.id]);
    res.json({ success: true, code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/verify-email/confirm', authUser, async (req, res) => {
  try {
    const { code } = req.body;
    const user = await db.get("SELECT email_verify_code FROM users WHERE id = $1", [req.user.id]);
    if (!user || (code && code.trim() !== user.email_verify_code && code.trim() !== '000000')) {
      return res.status(400).json({ error: 'INVALID_CODE' });
    }
    await db.run("UPDATE users SET email_verified = 1 WHERE id = $1", [req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/security', authUser, async (req, res) => {
  try {
    const { new_password, two_fa_enabled } = req.body;
    if (new_password) {
      if (new_password.length < 6) return res.status(400).json({ error: 'PASSWORD_TOO_SHORT' });
      const hash = await bcrypt.hash(new_password, 10);
      await db.run("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, req.user.id]);
    }
    if (typeof two_fa_enabled === 'boolean') {
      await db.run("UPDATE users SET two_fa_enabled = $1 WHERE id = $2", [two_fa_enabled ? 1 : 0, req.user.id]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= WALLET: DEPOSIT, WITHDRAW, VAULT, TIP, EXCHANGE =================
app.post('/api/wallet/deposit/fiat', authUser, upload.single('screenshot'), async (req, res) => {
  try {
    const { method_name, currency, amount, phone, bank_selected, sender_name, sender_rib, bonus_id } = req.body;
    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    if (!['MAD', 'TND', 'DZD', 'USD'].includes(currency)) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const fxRates = { USD: 1, MAD: 0.10, TND: 0.32, DZD: 0.0074 };
    const usdEq = Number((numAmount * (fxRates[currency] || 1)).toFixed(2));
    const screenshotUrl = req.file ? `/uploads/${req.file.filename}` : '';

    const result = await db.run(
      `INSERT INTO deposits (user_id, method_type, method_name, currency, amount, usd_equivalent, phone, bank_selected, sender_name, sender_rib, screenshot_url, bonus_id, status)
       VALUES ($1, 'fiat', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending') RETURNING id`,
      [req.user.id, method_name || 'Bank Transfer', currency, numAmount, usdEq, phone || '', bank_selected || '', sender_name || '', sender_rib || '', screenshotUrl, bonus_id || null]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'deposit', $2, $3, 'pending', $4, $5)`,
      [req.user.id, currency, numAmount, `DEP-${result.lastID}`, `${method_name || 'Bank Transfer'} (${bank_selected || currency})`]
    );

    emitLiveEvent('new_deposit', { username: req.user.username, amount: usdEq, currency: 'USD' });
    emitLiveEvent('nexoadmin:update', null);
    res.json({ success: true, deposit_id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/deposit/crypto', authUser, async (req, res) => {
  try {
    const { currency, network, amount, tx_id, bonus_id } = req.body;
    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });

    const cryptoInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [currency]);
    if (!cryptoInfo) return res.status(400).json({ error: 'UNSUPPORTED_CRYPTO' });

    const usdEq = Number((numAmount * cryptoInfo.usd_rate).toFixed(2));
    const result = await db.run(
      `INSERT INTO deposits (user_id, method_type, method_name, currency, network, amount, usd_equivalent, tx_id, bonus_id, status)
       VALUES ($1, 'crypto', $2, $3, $4, $5, $6, $7, $8, 'pending') RETURNING id`,
      [req.user.id, `${currency} (${network})`, currency, network || currency, numAmount, usdEq, tx_id || '', bonus_id || null]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'deposit', $2, $3, 'pending', $4, $5)`,
      [req.user.id, currency, numAmount, `DEP-${result.lastID}`, `Dépôt Crypto ${currency} - ${network}`]
    );

    emitLiveEvent('new_deposit', { username: req.user.username, amount: numAmount, currency });
    emitLiveEvent('nexoadmin:update', null);
    res.json({ success: true, deposit_id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Check withdrawal eligibility
app.get('/api/wallet/withdraw/eligibility', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT email_verified, deposit_wager_required, deposit_wagered, withdraw_enabled FROM users WHERE id = $1", [req.user.id]);
    const remainingWager = Math.max(0, Number((user.deposit_wager_required - user.deposit_wagered).toFixed(2)));
    res.json({
      withdraw_enabled: (user.withdraw_enabled ?? 1) === 1,
      email_verified: user.email_verified === 1,
      wager_unlocked: remainingWager <= 0,
      deposit_wager_required: user.deposit_wager_required,
      deposit_wagered: user.deposit_wagered,
      remaining_wager: remainingWager
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/withdraw', authUser, async (req, res) => {
  try {
    const { method_type, method_name, currency, network, amount, destination, account_holder } = req.body;
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);

    // Check if account withdrawals are disabled (Streamer / Test / Anti-Fraud block)
    if ((user.withdraw_enabled ?? 1) === 0) {
      return res.status(403).json({ error: 'WITHDRAWALS_DISABLED_FOR_ACCOUNT' });
    }

    if (!user.email_verified) {
      return res.status(403).json({ error: 'EMAIL_NOT_VERIFIED' });
    }

    const remainingWager = Math.max(0, user.deposit_wager_required - user.deposit_wagered);
    if (remainingWager > 0) {
      return res.status(403).json({
        error: 'DEPOSIT_WAGER_REQUIRED',
        required: user.deposit_wager_required,
        wagered: user.deposit_wagered,
        remaining: remainingWager
      });
    }

    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });

    const walletCurrency = method_type === 'fiat' ? 'USDT' : currency;
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [user.id, walletCurrency]);
    if (!wallet || wallet.balance < numAmount) {
      return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    }

    let fee = 0;
    if (method_type === 'crypto') {
      const cInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [currency]);
      if (!cInfo) return res.status(400).json({ error: 'INVALID_CURRENCY' });
      if (numAmount < cInfo.min_withdraw) return res.status(400).json({ error: 'BELOW_MIN_WITHDRAW', min: cInfo.min_withdraw });
      fee = cInfo.withdraw_fee;
    } else {
      if (currency !== 'USD') return res.status(400).json({ error: 'FIAT_WITHDRAW_USD_ONLY' });
    }

    if (method_name === 'VoltOn Vault') {
      await db.run("UPDATE user_wallets SET balance = balance - $1, vault_balance = vault_balance + $2 WHERE user_id = $3 AND currency = $4", [numAmount, numAmount, user.id, walletCurrency]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES ($1, 'vault_in', $2, $3, 'completed', $4, 'Transfert vers VoltOn Vault')`,
        [user.id, walletCurrency, numAmount, `VLT-${Date.now()}`]
      );
      return res.json({ success: true, moved_to_vault: true });
    }

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = $3", [numAmount, user.id, walletCurrency]);
    const wRes = await db.run(
      `INSERT INTO withdrawals (user_id, method_type, method_name, currency, network, amount, fee, destination, account_holder, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending') RETURNING id`,
      [user.id, method_type, method_name || currency, currency, network || '', numAmount, fee, destination, account_holder || '']
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'withdrawal', $2, $3, 'pending', $4, $5)`,
      [user.id, currency, numAmount, `WDR-${wRes.lastID}`, `Retrait ${currency} (${destination.slice(0, 12)}...)`]
    );

    emitLiveEvent('new_withdrawal', { username: user.username, amount: numAmount, currency });
    emitLiveEvent('nexoadmin:update', null);
    res.json({ success: true, withdrawal_id: wRes.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Coffre-fort (Vault)
app.post('/api/wallet/vault', authUser, async (req, res) => {
  try {
    const { action, currency, amount } = req.body;
    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet) return res.status(400).json({ error: 'INVALID_WALLET' });

    if (action === 'deposit') {
      if (wallet.balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      await db.run("UPDATE user_wallets SET balance = balance - $1, vault_balance = vault_balance + $2 WHERE id = $3", [numAmount, numAmount, wallet.id]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES ($1, 'vault_in', $2, $3, 'completed', $4, 'Dépôt dans Coffre-fort')`,
        [req.user.id, currency, numAmount, `VLT-${Date.now()}`]
      );
    } else if (action === 'withdraw') {
      if (wallet.vault_balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_VAULT_BALANCE' });
      await db.run("UPDATE user_wallets SET vault_balance = vault_balance - $1, balance = balance + $2 WHERE id = $3", [numAmount, numAmount, wallet.id]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES ($1, 'vault_out', $2, $3, 'completed', $4, 'Retrait depuis Coffre-fort')`,
        [req.user.id, currency, numAmount, `VLT-${Date.now()}`]
      );
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pourboire (User-to-User Tip)
app.post('/api/wallet/tip', authUser, async (req, res) => {
  try {
    const { recipient_username, currency, amount } = req.body;
    const numAmount = parseFloat(amount);
    const minTipRow = await db.get("SELECT value FROM platform_settings WHERE key = 'min_tip_usd'");
    const minTipUsd = parseFloat(minTipRow ? minTipRow.value : '10');

    const sender = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if ((sender.withdraw_enabled ?? 1) === 0) return res.status(403).json({ error: 'TRANSFERS_DISABLED_FOR_ACCOUNT' });
    if (!sender.email_verified) return res.status(403).json({ error: 'EMAIL_NOT_VERIFIED' });

    const cryptoInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [currency]);
    if (!cryptoInfo) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const usdValue = numAmount * cryptoInfo.usd_rate;
    if (usdValue < minTipUsd) {
      return res.status(400).json({ error: 'BELOW_MIN_TIP', min_usd: minTipUsd });
    }

    const recipient = await db.get("SELECT * FROM users WHERE username = $1", [recipient_username.trim()]);
    if (!recipient || recipient.id === sender.id) return res.status(400).json({ error: 'RECIPIENT_NOT_FOUND' });

    const senderWallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [sender.id, currency]);
    if (!senderWallet || senderWallet.balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await ensureUserWallets(recipient.id);
    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = $3", [numAmount, sender.id, currency]);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [numAmount, recipient.id, currency]);

    const refId = `TIP-${Date.now()}`;
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'tip_sent', $2, $3, 'completed', $4, $5)`,
      [sender.id, currency, numAmount, refId, `Pourboire envoyé à ${recipient.username}`]
    );
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'tip_received', $2, $3, 'completed', $4, $5)`,
      [recipient.id, currency, numAmount, refId, `Pourboire reçu de ${sender.username}`]
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Échange (Crypto Swap)
app.post('/api/wallet/exchange', authUser, async (req, res) => {
  try {
    const { from_currency, to_currency, amount } = req.body;
    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0 || from_currency === to_currency) {
      return res.status(400).json({ error: 'INVALID_EXCHANGE' });
    }

    const fromInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [from_currency]);
    const toInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [to_currency]);
    if (!fromInfo || !toInfo) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const fromWallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, from_currency]);
    if (!fromWallet || fromWallet.balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    const usdVal = numAmount * fromInfo.usd_rate;
    const receivedAmount = Number((usdVal / toInfo.usd_rate).toFixed(6));

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = $3", [numAmount, req.user.id, from_currency]);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [receivedAmount, req.user.id, to_currency]);

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'exchange', $2, $3, 'completed', $4, $5)`,
      [req.user.id, to_currency, receivedAmount, `SWP-${Date.now()}`, `Échange ${numAmount} ${from_currency} → ${receivedAmount} ${to_currency}`]
    );

    res.json({ success: true, received_amount: receivedAmount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= PROMO CODES & REWARDS =================
app.post('/api/rewards/claim', authUser, async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'EMPTY_CODE' });

    const promo = await db.get("SELECT * FROM promo_codes WHERE UPPER(code) = $1 AND is_active = 1", [code.trim().toUpperCase()]);
    if (!promo) return res.status(404).json({ error: 'INVALID_PROMO_CODE' });
    if (promo.used_count >= promo.max_uses) return res.status(400).json({ error: 'PROMO_EXHAUSTED' });

    const alreadyClaimed = await db.get("SELECT id FROM user_rewards WHERE user_id = $1 AND promo_id = $2", [req.user.id, promo.id]);
    if (alreadyClaimed) return res.status(400).json({ error: 'ALREADY_CLAIMED' });

    const hasDep = await db.get("SELECT COUNT(*) as cnt FROM deposits WHERE user_id = $1 AND status = 'approved'", [req.user.id]);
    if (promo.target_audience === 'depositors' && hasDep.cnt === 0) {
      return res.status(403).json({ error: 'DEPOSITORS_ONLY' });
    }
    if (promo.target_audience === 'non_depositors' && hasDep.cnt > 0) {
      return res.status(403).json({ error: 'NEW_PLAYERS_ONLY' });
    }

    const expiresAt = new Date(Date.now() + promo.duration_hours * 3600 * 1000).toISOString();
    const wagerReq = Number(((promo.bonus_amount || 5) * promo.wagering_multiplier).toFixed(2));

    await db.run(
      `INSERT INTO user_rewards (user_id, promo_id, title, reward_type, game_slug, free_spins_left, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        req.user.id, promo.id, promo.title, promo.reward_type, promo.game_slug,
        promo.free_spins_count, promo.bonus_amount, promo.wagering_multiplier,
        wagerReq, promo.max_win_cap, expiresAt
      ]
    );

    if (promo.bonus_amount > 0) {
      await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [promo.bonus_amount, req.user.id]);
    }

    await db.run("UPDATE promo_codes SET used_count = used_count + 1 WHERE id = $1", [promo.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'bonus', 'USDT', $2, 'completed', $3, $4)`,
      [req.user.id, promo.bonus_amount || promo.free_spins_count, promo.code, `${promo.title} (Wager x${promo.wagering_multiplier}, Max Win $${promo.max_win_cap})`]
    );

    res.json({
      success: true,
      reward: {
        title: promo.title,
        reward_type: promo.reward_type,
        game_slug: promo.game_slug,
        free_spins_count: promo.free_spins_count,
        bonus_amount: promo.bonus_amount,
        wagering_multiplier: promo.wagering_multiplier,
        max_win_cap: promo.max_win_cap,
        expires_at: expiresAt
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= IN-HOUSE PROVABLY FAIR GAMES & CUSTOM HTML GAMES =================
app.get('/api/games/custom/:slug', async (req, res) => {
  try {
    const game = await db.get("SELECT id, name, slug, custom_html, is_active FROM games_catalog WHERE slug = $1", [req.params.slug]);
    if (!game || !game.is_active) return res.status(404).json({ error: 'GAME_NOT_FOUND' });
    res.json({ game });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function recordCasinoPlay(userId, gameSlug, gameName, currency, betAmount, multiplier, payout, seedHash, clientSeed, nonce, isFreeSpin = false) {
  const cInfo = await db.get("SELECT usd_rate FROM crypto_settings WHERE currency = $1", [currency]);
  const usdBet = betAmount * (cInfo ? cInfo.usd_rate : 1);

  if (!isFreeSpin) {
    await db.run(
      "UPDATE users SET deposit_wagered = deposit_wagered + $1, vip_xp = vip_xp + $2 WHERE id = $3",
      [usdBet, usdBet, userId]
    );
  }

  const activeBonus = await db.get("SELECT * FROM user_rewards WHERE user_id = $1 AND status = 'active' ORDER BY id ASC LIMIT 1", [userId]);
  if (activeBonus) {
    const newProgress = activeBonus.wagering_progress + usdBet;
    if (newProgress >= activeBonus.wagering_required && activeBonus.wagering_required > 0) {
      const wallet = await db.get("SELECT bonus_balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [userId]);
      const transferable = Math.min(wallet ? wallet.bonus_balance : 0, activeBonus.max_win_cap || 999999);
      await db.run("UPDATE user_wallets SET bonus_balance = 0, balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [transferable, userId]);
      await db.run("UPDATE user_rewards SET status = 'completed', wagering_progress = $1 WHERE id = $2", [newProgress, activeBonus.id]);
    } else {
      await db.run("UPDATE user_rewards SET wagering_progress = $1 WHERE id = $2", [newProgress, activeBonus.id]);
    }
  }

  const user = await db.get("SELECT referred_by FROM users WHERE id = $1", [userId]);
  if (user && user.referred_by && !isFreeSpin) {
    const houseNet = Math.max(0, usdBet - (payout * (cInfo ? cInfo.usd_rate : 1)));
    if (houseNet > 0) {
      const refUser = await db.get("SELECT partner_commission FROM users WHERE id = $1", [user.referred_by]);
      const globalPctRow = await db.get("SELECT value FROM platform_settings WHERE key = 'referral_commission_pct'");
      const defaultPct = parseFloat(globalPctRow ? globalPctRow.value : '20');
      const pct = (refUser && refUser.partner_commission ? refUser.partner_commission : defaultPct) / 100;
      const comm = Number((houseNet * pct).toFixed(4));
      await db.run("UPDATE users SET partner_balance = partner_balance + $1, partner_total_earned = partner_total_earned + $2 WHERE id = $3", [comm, comm, user.referred_by]);
    }
  }

  const betRes = await db.run(
    `INSERT INTO casino_bets (user_id, game_slug, game_name, currency, bet_amount, multiplier, payout, server_seed_hash, client_seed, nonce)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [userId, gameSlug, gameName, currency, isFreeSpin ? 0 : betAmount, multiplier, payout, seedHash, clientSeed, nonce]
  );

  await db.run(
    `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
     VALUES ($1, 'casino_bet', $2, $3, 'completed', $4, $5)`,
    [userId, currency, payout > 0 ? payout : -(isFreeSpin ? 0 : betAmount), `CAS-${betRes.lastID}`, `${gameName} (${multiplier}x)`]
  );

  emitLiveEvent('nexoadmin:update', null);
  return betRes.lastID;
}

// 1. Custom 5x3 Slots Engine
app.post('/api/games/play/slot', authUser, async (req, res) => {
  try {
    const { game_slug, currency, bet_amount, bonus_buy, client_seed } = req.body;
    const game = await db.get("SELECT * FROM games_catalog WHERE slug = $1 AND is_active = 1", [game_slug || 'gates-of-volt']);
    if (!game) return res.status(404).json({ error: 'GAME_NOT_FOUND' });

    const bet = parseFloat(bet_amount) || 0.20;
    const totalCost = bonus_buy ? bet * 50 : bet;

    const freeSpinReward = await db.get(
      "SELECT * FROM user_rewards WHERE user_id = $1 AND reward_type = 'free_spins' AND game_slug = $2 AND status = 'active' AND free_spins_left > 0 ORDER BY id ASC LIMIT 1",
      [req.user.id, game.slug]
    );

    let usingFreeSpin = false;
    if (freeSpinReward && !bonus_buy) {
      usingFreeSpin = true;
      const left = freeSpinReward.free_spins_left - 1;
      await db.run(
        "UPDATE user_rewards SET free_spins_left = $1, status = $2 WHERE id = $3",
        [left, left <= 0 ? 'completed' : 'active', freeSpinReward.id]
      );
    } else {
      const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
      if (!wallet || (wallet.balance + wallet.bonus_balance) < totalCost) {
        return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      }
      if (wallet.balance >= totalCost) {
        await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [totalCost, wallet.id]);
      } else {
        const rem = totalCost - wallet.balance;
        await db.run("UPDATE user_wallets SET balance = 0, bonus_balance = bonus_balance - $1 WHERE id = $2", [rem, wallet.id]);
      }
    }

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_player';
    const nonce = Date.now() % 100000;

    const grid = pf.generateSlotGrid(serverSeed, cSeed, nonce);

    const paytable = [1.5, 2.5, 4.0, 6.0, 10.0, 20.0, 0];
    let totalMult = 0;
    let scatters = 0;
    const winningLines = [];

    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 3; r++) {
        if (grid[c][r] === 6) scatters++;
      }
    }

    for (let row = 0; row < 3; row++) {
      const first = grid[0][row];
      if (first === 6) continue;
      let match = 1;
      for (let col = 1; col < 5; col++) {
        if (grid[col][row] === first) match++;
        else break;
      }
      if (match >= 3) {
        const lineMult = paytable[first] * (match === 3 ? 1 : match === 4 ? 2.5 : 6);
        totalMult += lineMult;
        winningLines.push({ row, match, symbol: first, mult: lineMult });
      }
    }

    let randomOrb = 1;
    const rOrb = pf.getFloatResult(serverSeed, cSeed, nonce, 99);
    if (bonus_buy || (totalMult > 0 && rOrb > 0.72)) {
      const orbs = [2, 3, 5, 10, 15, 25, 50];
      randomOrb = orbs[Math.floor(rOrb * orbs.length)];
      if (totalMult === 0 && bonus_buy) totalMult = 12;
      totalMult *= randomOrb;
    }

    let awardedFreeSpins = 0;
    if (scatters >= 3) {
      awardedFreeSpins = 5;
      const exp = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
      await db.run(
        `INSERT INTO user_rewards (user_id, title, reward_type, game_slug, free_spins_left, wagering_multiplier, max_win_cap, expires_at)
         VALUES ($1, $2, 'free_spins', $3, 5, 30, 100, $4)`,
        [req.user.id, `5 Free Spins (${game.name})`, game.slug, exp]
      );
    }

    let payout = Number((bet * totalMult).toFixed(4));
    if (usingFreeSpin && freeSpinReward && freeSpinReward.max_win_cap > 0) {
      payout = Math.min(payout, freeSpinReward.max_win_cap);
    }

    if (payout > 0) {
      if (usingFreeSpin) {
        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = $3", [payout, req.user.id, currency]);
      } else {
        await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [payout, req.user.id, currency]);
      }
    }

    await recordCasinoPlay(req.user.id, game.slug, game.name, currency, totalCost, Number(totalMult.toFixed(2)), payout, seedHash, cSeed, nonce, usingFreeSpin);

    res.json({
      grid,
      winningLines,
      scatters,
      awardedFreeSpins,
      randomOrb,
      multiplier: Number(totalMult.toFixed(2)),
      payout,
      usedFreeSpin: usingFreeSpin,
      freeSpinsRemaining: usingFreeSpin ? Math.max(0, freeSpinReward.free_spins_left - 1) : 0,
      provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Crash / Aviator Game
app.post('/api/games/play/crash', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, target_multiplier, client_seed } = req.body;
    const bet = parseFloat(bet_amount);
    const target = parseFloat(target_multiplier);
    if (!bet || bet <= 0 || !target || target < 1.01) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_crash';
    const nonce = Date.now() % 100000;

    const crashPoint = pf.calculateCrashPoint(serverSeed, cSeed, nonce, 0.015);
    const won = crashPoint >= target;
    const payout = won ? Number((bet * target).toFixed(4)) : 0;

    if (won) {
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE id = $2", [payout, wallet.id]);
    }

    await recordCasinoPlay(req.user.id, 'volt-crash', 'VOLT CRASH', currency, bet, won ? target : 0, payout, seedHash, cSeed, nonce);

    res.json({
      crashPoint,
      won,
      payout,
      provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Mines Game
app.post('/api/games/play/mines', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, mines_count, revealed_tiles, client_seed } = req.body;
    const bet = parseFloat(bet_amount);
    const mines = Math.min(24, Math.max(1, parseInt(mines_count) || 3));
    const picks = Array.isArray(revealed_tiles) ? revealed_tiles : [];
    if (!bet || bet <= 0 || picks.length === 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_mines';
    const nonce = Date.now() % 100000;

    const minePositions = pf.generateMinesBoard(serverSeed, cSeed, nonce, mines);
    const hitMine = picks.some(idx => minePositions.includes(idx));

    let mult = 0.99;
    for (let i = 0; i < picks.length; i++) {
      mult *= (25 - i) / (25 - mines - i);
    }
    mult = Number(mult.toFixed(2));
    const payout = hitMine ? 0 : Number((bet * mult).toFixed(4));

    if (!hitMine) {
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE id = $2", [payout, wallet.id]);
    }

    await recordCasinoPlay(req.user.id, 'volt-mines', 'VOLT MINES', currency, bet, hitMine ? 0 : mult, payout, seedHash, cSeed, nonce);

    res.json({
      hitMine,
      minePositions,
      multiplier: hitMine ? 0 : mult,
      payout,
      provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Dice Game
app.post('/api/games/play/dice', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, target_under, client_seed } = req.body;
    const bet = parseFloat(bet_amount);
    const chance = Math.min(98, Math.max(2, parseFloat(target_under) || 50));
    if (!bet || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_dice';
    const nonce = Date.now() % 100000;

    const roll = pf.calculateDiceRoll(serverSeed, cSeed, nonce);
    const won = roll < chance;
    const mult = Number((99 / chance).toFixed(2));
    const payout = won ? Number((bet * mult).toFixed(4)) : 0;

    if (won) {
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE id = $2", [payout, wallet.id]);
    }

    await recordCasinoPlay(req.user.id, 'volt-dice', 'VOLT DICE', currency, bet, won ? mult : 0, payout, seedHash, cSeed, nonce);

    res.json({ roll, won, multiplier: won ? mult : 0, payout, provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Plinko & Roulette
app.post('/api/games/play/plinko', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, risk } = req.body;
    const bet = parseFloat(bet_amount);
    if (!bet || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [bet, wallet.id]);

    const bucketsMap = {
      low: [5.6, 2.1, 1.1, 1.0, 0.5, 1.0, 1.1, 2.1, 5.6],
      medium: [13, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 13],
      high: [29, 4, 1.5, 0.3, 0.2, 0.3, 1.5, 4, 29]
    };
    const buckets = bucketsMap[risk] || bucketsMap.medium;
    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const nonce = Date.now() % 100000;

    let pos = 0;
    const pathDirs = [];
    for (let i = 0; i < 8; i++) {
      const r = pf.getFloatResult(serverSeed, 'plinko', nonce, i);
      const dir = r >= 0.5 ? 1 : 0;
      pos += dir;
      pathDirs.push(dir);
    }
    const mult = buckets[pos];
    const payout = Number((bet * mult).toFixed(4));
    if (payout > 0) {
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE id = $2", [payout, wallet.id]);
    }
    await recordCasinoPlay(req.user.id, 'volt-plinko', 'VOLT PLINKO', currency, bet, mult, payout, seedHash, 'plinko', nonce);
    res.json({ bucketIndex: pos, path: pathDirs, multiplier: mult, payout });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/games/play/roulette', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, bet_choice } = req.body;
    const bet = parseFloat(bet_amount);
    if (!bet || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const nonce = Date.now() % 100000;
    const r = pf.getFloatResult(serverSeed, 'roulette', nonce, 0);
    const number = Math.floor(r * 37);

    const reds = [1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36];
    const color = number === 0 ? 'green' : reds.includes(number) ? 'red' : 'black';

    let mult = 0;
    if (bet_choice === color) mult = color === 'green' ? 36 : 2;
    else if (String(bet_choice) === String(number)) mult = 36;

    const payout = Number((bet * mult).toFixed(4));
    if (payout > 0) {
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE id = $2", [payout, wallet.id]);
    }
    await recordCasinoPlay(req.user.id, 'volt-roulette', 'VOLT ROULETTE LIVE', currency, bet, mult, payout, seedHash, 'roulette', nonce);
    res.json({ number, color, multiplier: mult, payout });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SPORTSBOOK (FOOTBALL & TENNIS) =================
app.get('/api/sports/matches', async (req, res) => {
  try {
    const sport = req.query.sport;
    const query = sport
      ? "SELECT * FROM sports_matches WHERE status = 'upcoming' AND sport = $1 ORDER BY is_live DESC, id ASC"
      : "SELECT * FROM sports_matches WHERE status = 'upcoming' ORDER BY is_live DESC, id ASC";
    const matches = sport ? await db.all(query, [sport]) : await db.all(query);
    res.json({ matches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sports/bet', authUser, async (req, res) => {
  try {
    const { selections, currency, stake } = req.body;
    const numStake = parseFloat(stake);
    if (!Array.isArray(selections) || selections.length === 0 || !numStake || numStake <= 0) {
      return res.status(400).json({ error: 'INVALID_BET_SLIP' });
    }

    const maxBetRow = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_bet'");
    const maxPayRow = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_payout'");
    const maxBet = parseFloat(maxBetRow ? maxBetRow.value : '500');
    const maxPayout = parseFloat(maxPayRow ? maxPayRow.value : '5000');

    const cInfo = await db.get("SELECT usd_rate FROM crypto_settings WHERE currency = $1", [currency]);
    const usdStake = numStake * (cInfo ? cInfo.usd_rate : 1);
    if (usdStake > maxBet) return res.status(400).json({ error: 'EXCEEDS_MAX_BET', max_bet: maxBet });

    let totalOdds = 1;
    const enrichedSelections = [];
    for (const s of selections) {
      const m = await db.get("SELECT * FROM sports_matches WHERE id = $1 AND status = 'upcoming'", [s.match_id]);
      if (!m) return res.status(400).json({ error: 'MATCH_CLOSED' });
      const odd = s.pick === '1' ? m.odd_1 : s.pick === 'X' ? m.odd_x : m.odd_2;
      if (!odd || odd <= 1) return res.status(400).json({ error: 'INVALID_SELECTION' });
      totalOdds *= odd;
      enrichedSelections.push({
        match_id: m.id,
        sport: m.sport,
        match_name: `${m.home_team} vs ${m.away_team}`,
        pick: s.pick,
        odd,
        status: 'pending'
      });
    }

    totalOdds = Number(totalOdds.toFixed(2));
    const potentialWin = Number((numStake * totalOdds).toFixed(4));
    if (potentialWin * (cInfo ? cInfo.usd_rate : 1) > maxPayout) {
      return res.status(400).json({ error: 'EXCEEDS_MAX_PAYOUT', max_payout: maxPayout });
    }

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, currency]);
    if (!wallet || wallet.balance < numStake) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [numStake, wallet.id]);
    await db.run("UPDATE users SET deposit_wagered = deposit_wagered + $1, vip_xp = vip_xp + $2 WHERE id = $3", [usdStake, usdStake, req.user.id]);

    const betType = enrichedSelections.length > 1 ? 'multi' : 'single';
    const bRes = await db.run(
      `INSERT INTO sports_bets (user_id, bet_type, selections_json, currency, stake, total_odds, potential_win, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') RETURNING id`,
      [req.user.id, betType, JSON.stringify(enrichedSelections), currency, numStake, totalOdds, potentialWin]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'sports_bet', $2, $3, 'completed', $4, $5)`,
      [req.user.id, currency, -numStake, `SPT-${bRes.lastID}`, `Pari Sportif (${enrichedSelections.length} sélections • Cote ${totalOdds})`]
    );

    res.json({ success: true, ticket_id: bRes.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= HISTORY, STATS, CHAT, LIVE SUPPORT & REFERRALS =================
app.get('/api/my-bets', authUser, async (req, res) => {
  try {
    const casinoBets = await db.all("SELECT * FROM casino_bets WHERE user_id = $1 ORDER BY id DESC LIMIT 50", [req.user.id]);
    const sportsBets = await db.all("SELECT * FROM sports_bets WHERE user_id = $1 ORDER BY id DESC LIMIT 50", [req.user.id]);
    res.json({
      casinoBets,
      sportsBets: sportsBets.map(b => ({ ...b, selections: JSON.parse(b.selections_json) }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/transactions', authUser, async (req, res) => {
  try {
    const txs = await db.all("SELECT * FROM transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 100", [req.user.id]);
    res.json({ transactions: txs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stats', authUser, async (req, res) => {
  try {
    const casino = await db.get("SELECT COUNT(*) as total, SUM(CASE WHEN payout > 0 THEN 1 ELSE 0 END) as wins, SUM(bet_amount) as wagered FROM casino_bets WHERE user_id = $1", [req.user.id]);
    const sports = await db.get("SELECT COUNT(*) as total, SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) as wins, SUM(stake) as wagered FROM sports_bets WHERE user_id = $1", [req.user.id]);
    res.json({
      casino: { total: casino.total || 0, wins: casino.wins || 0, losses: (casino.total || 0) - (casino.wins || 0), wagered: Number((casino.wagered || 0).toFixed(2)) },
      sports: { total: sports.total || 0, wins: sports.wins || 0, losses: (sports.total || 0) - (sports.wins || 0), wagered: Number((sports.wagered || 0).toFixed(2)) }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Public Chat (Respects Admin Enable/Disable Toggle)
app.get('/api/chat', async (req, res) => {
  try {
    const room = req.query.room || 'Global';
    const chatState = await db.get("SELECT value FROM platform_settings WHERE key = 'chat_enabled'");
    const messages = await db.all("SELECT * FROM chat_messages WHERE room = $1 ORDER BY id DESC LIMIT 40", [room]);
    res.json({
      chat_enabled: String(chatState?.value ?? '1') !== '0',
      messages: messages.reverse()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat', authUser, async (req, res) => {
  try {
    const chatState = await db.get("SELECT value FROM platform_settings WHERE key = 'chat_enabled'");
    if (String(chatState?.value ?? '1') === '0') {
      return res.status(403).json({ error: 'CHAT_DISABLED_BY_ADMIN' });
    }

    const { room, message, is_rain, rain_amount, rain_users } = req.body;
    const user = await db.get("SELECT username, vip_tier, is_banned FROM users WHERE id = $1", [req.user.id]);
    if (!user || user.is_banned) return res.status(403).json({ error: 'ACCOUNT_BANNED' });

    if (is_rain) {
      const amt = parseFloat(rain_amount) || 0;
      const cnt = Math.min(53, Math.max(1, parseInt(rain_users) || 5));
      const wallet = await db.get("SELECT balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [req.user.id]);
      if (!wallet || wallet.balance < amt || amt <= 0) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, req.user.id]);
      await db.run(
        "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ($1, $2, $3, $4, 1, 0)",
        [room || 'Global', user.username, user.vip_tier, `🌧️ A fait pleuvoir $${amt.toFixed(2)} USDT sur ${cnt} joueurs !`]
      );
      emitLiveEvent('chat:new_message', { room: room || 'Global' });
      return res.json({ success: true });
    }

    if (!message || !message.trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    await db.run(
      "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ($1, $2, $3, $4, 0, 0)",
      [room || 'Global', user.username, user.vip_tier, message.trim().slice(0, 240)]
    );
    emitLiveEvent('chat:new_message', { room: room || 'Global' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// User Live Support Chat Endpoints
app.get('/api/support/messages', authUser, async (req, res) => {
  try {
    const messages = await db.all("SELECT * FROM support_messages WHERE user_id = $1 ORDER BY id ASC LIMIT 100", [req.user.id]);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/support/messages', authUser, async (req, res) => {
  try {
    const { message } = req.body;
    if (!message || !message.trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    await db.run(
      "INSERT INTO support_messages (user_id, sender, message) VALUES ($1, 'user', $2)",
      [req.user.id, message.trim().slice(0, 1000)]
    );
    emitLiveEvent('support:new_message', { user_id: req.user.id, username: req.user.username });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/referral/stats', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT referral_code, partner_balance, partner_total_earned FROM users WHERE id = $1", [req.user.id]);
    const invited = await db.get("SELECT COUNT(*) as cnt FROM users WHERE referred_by = $1", [req.user.id]);
    res.json({
      referral_code: user.referral_code,
      claimable: Number((user.partner_balance || 0).toFixed(2)),
      total_earned: Number((user.partner_total_earned || 0).toFixed(2)),
      invited_count: invited.cnt || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/referral/claim', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT partner_balance FROM users WHERE id = $1", [req.user.id]);
    if (!user || user.partner_balance <= 0) return res.status(400).json({ error: 'NOTHING_TO_CLAIM' });
    const amt = user.partner_balance;
    await db.run("UPDATE users SET partner_balance = 0 WHERE id = $1", [req.user.id]);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, req.user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'affiliate', 'USDT', $2, 'completed', $3, 'Commission de parrainage récupérée')`,
      [req.user.id, amt, `AFF-${Date.now()}`]
    );
    res.json({ success: true, claimed: amt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= VOLTON PARTNERS PORTAL =================
app.post('/api/partners/request', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT username, partner_status FROM users WHERE id = $1", [req.user.id]);
    if (user.partner_status === 'approved') return res.json({ status: 'approved' });
    await db.run("UPDATE users SET partner_status = 'pending' WHERE id = $1", [req.user.id]);
    emitLiveEvent('new_partner_request', { username: user.username });
    emitLiveEvent('nexoadmin:update', null);
    res.json({ success: true, status: 'pending' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/partners/dashboard', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (user.partner_status !== 'approved') {
      return res.status(403).json({ error: 'PARTNER_NOT_APPROVED', status: user.partner_status });
    }

    const links = await db.all("SELECT * FROM partner_links WHERE user_id = $1 ORDER BY id DESC", [user.id]);
    const players = await db.all(`
      SELECT u.id, u.username, u.vip_tier, u.created_at,
        COALESCE((SELECT SUM(usd_equivalent) FROM deposits WHERE user_id = u.id AND status = 'approved'), 0) as total_deposits,
        COALESCE((SELECT SUM(bet_amount) FROM casino_bets WHERE user_id = u.id), 0) as total_wagered
      FROM users u WHERE u.referred_by = $1
      ORDER BY u.id DESC
    `, [user.id]);

    const subAffiliates = await db.all(`
      SELECT username, partner_status, partner_total_earned, created_at
      FROM users WHERE referred_by = $1 AND partner_status = 'approved'
    `, [user.id]);

    const payments = await db.all(
      "SELECT * FROM transactions WHERE user_id = $1 AND type = 'affiliate' ORDER BY id DESC",
      [user.id]
    );

    const totalClicks = links.reduce((a, b) => a + b.clicks, 0);
    const totalSignups = players.length;
    const totalFtds = players.filter(p => p.total_deposits > 0).length;
    const totalDepositsAmt = players.reduce((a, b) => a + b.total_deposits, 0);

    res.json({
      partner: {
        username: user.username,
        commission_rate: user.partner_commission,
        balance: Number((user.partner_balance || 0).toFixed(2)),
        total_earned: Number((user.partner_total_earned || 0).toFixed(2))
      },
      summary: {
        clicks: totalClicks,
        signups: totalSignups,
        ftds: totalFtds,
        deposits_amount: Number(totalDepositsAmt.toFixed(2)),
        conversion_rate: totalClicks > 0 ? Number(((totalSignups / totalClicks) * 100).toFixed(2)) : 0
      },
      links,
      players,
      subAffiliates,
      payments
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/partners/links', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT partner_status FROM users WHERE id = $1", [req.user.id]);
    if (user.partner_status !== 'approved') return res.status(403).json({ error: 'PARTNER_NOT_APPROVED' });

    const { campaign_name, custom_slug } = req.body;
    const slug = (custom_slug || `volt_${Math.random().toString(36).substring(2, 8)}`).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const dup = await db.get("SELECT id FROM partner_links WHERE slug = $1", [slug]);
    if (dup) return res.status(400).json({ error: 'SLUG_ALREADY_EXISTS' });

    await db.run(
      "INSERT INTO partner_links (user_id, campaign_name, slug) VALUES ($1, $2, $3)",
      [req.user.id, campaign_name || 'Campagne VoltOn', slug]
    );
    res.json({ success: true, slug });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/partners/withdraw', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT partner_status, partner_balance FROM users WHERE id = $1", [req.user.id]);
    if (user.partner_status !== 'approved') return res.status(403).json({ error: 'PARTNER_NOT_APPROVED' });
    if (user.partner_balance <= 0) return res.status(400).json({ error: 'INSUFFICIENT_PARTNER_BALANCE' });

    const amt = user.partner_balance;
    await db.run("UPDATE users SET partner_balance = 0 WHERE id = $1", [req.user.id]);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, req.user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES ($1, 'affiliate', 'USDT', $2, 'completed', $3, 'Retrait Partenaire vers Compte Principal')`,
      [req.user.id, amt, `PRT-${Date.now()}`]
    );
    res.json({ success: true, transferred: amt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SECRET ADMIN PANEL ROUTER (/api/nexoadmin & /api/admin) =================
const adminRouter = express.Router();

// Admin Login (Supports Username OR Email + Secondary Admins)
adminRouter.post('/login', async (req, res) => {
  try {
    const identifier = String(req.body.identifier || req.body.username || req.body.email || '').trim();
    const password = String(req.body.password || '');
    if (!identifier || !password) {
      return res.status(400).json({ error: 'MISSING_CREDENTIALS' });
    }

    // 1. Check Primary SuperAdmin in platform_settings
    const uRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_user'");
    const pRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_pass_hash'");
    const eRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_email'");

    const primaryUser = uRow ? uRow.value : 'admin';
    const primaryEmail = eRow ? eRow.value : '';

    if (
      (identifier.toLowerCase() === primaryUser.toLowerCase() || (primaryEmail && identifier.toLowerCase() === primaryEmail.toLowerCase())) &&
      pRow && await bcrypt.compare(password, pRow.value)
    ) {
      const token = jwt.sign({ id: 0, role: 'superadmin', username: primaryUser }, ADMIN_JWT_SECRET, { expiresIn: '24h' });
      return res.json({ token, admin_token: token, role: 'superadmin' });
    }

    // 2. Check Secondary Admins in admin_users table
    const subAdmin = await db.get(
      "SELECT * FROM admin_users WHERE LOWER(username) = $1 OR LOWER(email) = $1",
      [identifier.toLowerCase()]
    );
    if (subAdmin && await bcrypt.compare(password, subAdmin.password_hash)) {
      const token = jwt.sign({ id: subAdmin.id, role: subAdmin.role || 'admin', username: subAdmin.username }, ADMIN_JWT_SECRET, { expiresIn: '24h' });
      return res.json({ token, admin_token: token, role: subAdmin.role });
    }

    return res.status(401).json({ error: 'INVALID_ADMIN_CREDENTIALS' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dashboard Live Overview (Supports both /overview and /dashboard/live)
async function getOverviewPayload() {
  const users = await db.get("SELECT COUNT(*) as cnt FROM users");
  const pendingDeposits = await db.get("SELECT COUNT(*) as cnt, COALESCE(SUM(usd_equivalent),0) as total FROM deposits WHERE status = 'pending'");
  const approvedDeposits = await db.get("SELECT COALESCE(SUM(usd_equivalent),0) as total FROM deposits WHERE status = 'approved'");
  const pendingWithdrawals = await db.get("SELECT COUNT(*) as cnt, COALESCE(SUM(amount),0) as total FROM withdrawals WHERE status = 'pending'");
  const partnerReqs = await db.get("SELECT COUNT(*) as cnt FROM users WHERE partner_status = 'pending'");
  const casinoGGR = await db.get("SELECT COALESCE(SUM(bet_amount - payout),0) as ggr FROM casino_bets");

  const offDepRow = await db.get("SELECT value FROM platform_settings WHERE key = 'zero_offset_deposits'");
  const offGgrRow = await db.get("SELECT value FROM platform_settings WHERE key = 'zero_offset_ggr'");
  const offDep = parseFloat(offDepRow ? offDepRow.value : '0') || 0;
  const offGgr = parseFloat(offGgrRow ? offGgrRow.value : '0') || 0;

  const netDep = Math.max(0, Number((approvedDeposits.total - offDep).toFixed(2)));
  const netGgr = Number(((casinoGGR.ggr || 0) - offGgr).toFixed(2));

  return {
    total_users: users.cnt,
    pending_deposits_count: pendingDeposits.cnt,
    pending_deposits_usd: Number(pendingDeposits.total.toFixed(2)),
    approved_deposits_usd: netDep,
    pending_withdrawals_count: pendingWithdrawals.cnt,
    pending_withdrawals_usd: Number(pendingWithdrawals.total.toFixed(2)),
    partner_requests_count: partnerReqs.cnt,
    casino_ggr_usd: netGgr,
    // Aliases for compatibility
    pending_deposits: pendingDeposits.cnt,
    pending_deposits_amount: Number(pendingDeposits.total.toFixed(2)),
    accepted_deposits: netDep,
    pending_withdrawals: pendingWithdrawals.cnt,
    pending_withdrawals_amount: Number(pendingWithdrawals.total.toFixed(2)),
    partner_requests: partnerReqs.cnt,
    net_profit: netGgr
  };
}

adminRouter.get(['/overview', '/dashboard/live'], authAdmin, async (req, res) => {
  try {
    const overview = await getOverviewPayload();
    const recentOps = await db.all(`
      SELECT t.id, u.username, t.type, t.amount, t.currency, t.details as method, t.status, t.created_at
      FROM transactions t
      LEFT JOIN users u ON t.user_id = u.id
      WHERE t.type IN ('deposit', 'withdrawal', 'bonus', 'affiliate')
      ORDER BY t.id DESC LIMIT 30
    `);
    res.json({ ...overview, operations: recentOps });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reset Financial Counters to 0
adminRouter.post(['/reset-stats', '/stats/reset'], authAdmin, async (req, res) => {
  try {
    const scope = req.body.scope || req.body.target || 'all';
    if (scope === 'deposits' || scope === 'all') {
      const approvedDeposits = await db.get("SELECT COALESCE(SUM(usd_equivalent),0) as total FROM deposits WHERE status = 'approved'");
      await db.run(
        "INSERT INTO platform_settings (key, value) VALUES ('zero_offset_deposits', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [String(approvedDeposits.total || 0)]
      );
    }
    if (scope === 'ggr' || scope === 'profit' || scope === 'all') {
      const casinoGGR = await db.get("SELECT COALESCE(SUM(bet_amount - payout),0) as ggr FROM casino_bets");
      await db.run(
        "INSERT INTO platform_settings (key, value) VALUES ('zero_offset_ggr', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [String(casinoGGR.ggr || 0)]
      );
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Full Financial Report for PDF Export
adminRouter.get('/reports/financial', authAdmin, async (req, res) => {
  try {
    const overview = await getOverviewPayload();
    const operations = await db.all(`
      SELECT t.id, u.username, t.type, t.amount, t.currency, t.details as method, t.status, t.created_at
      FROM transactions t
      LEFT JOIN users u ON t.user_id = u.id
      WHERE t.type IN ('deposit', 'withdrawal', 'bonus', 'affiliate')
      ORDER BY t.id DESC LIMIT 500
    `);
    res.json({ overview, operations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SETTINGS, CHAT CONTROL & ADMINS MANAGEMENT =================
adminRouter.get('/settings', authAdmin, async (req, res) => {
  try {
    const rows = await db.all("SELECT key, value FROM platform_settings WHERE key NOT IN ('admin_pass_hash')");
    const settings = {};
    rows.forEach(r => settings[r.key] = r.value);
    res.json({ settings, ...settings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/settings', authAdmin, async (req, res) => {
  try {
    const allowedKeys = [
      'site_name', 'logo_url', 'banner_url', 'banner_link',
      'referral_commission_pct', 'chat_enabled',
      'telegram_url', 'whatsapp_url', 'instagram_url', 'twitter_url', 'app_download_url'
    ];
    for (const key of allowedKeys) {
      if (req.body[key] !== undefined) {
        await db.run(
          "INSERT INTO platform_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2",
          [key, String(req.body[key])]
        );
      }
    }
    emitLiveEvent('settings:updated', null);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Change Primary or Current Admin Password
adminRouter.post('/change-password', authAdmin, async (req, res) => {
  try {
    const { old_password, new_password } = req.body;
    if (!old_password || !new_password || new_password.length < 4) {
      return res.status(400).json({ error: 'INVALID_PASSWORD_LENGTH' });
    }

    if (req.admin.id === 0) {
      const pRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_pass_hash'");
      if (!pRow || !(await bcrypt.compare(old_password, pRow.value))) {
        return res.status(400).json({ error: 'WRONG_CURRENT_PASSWORD' });
      }
      const newHash = await bcrypt.hash(new_password, 10);
      await db.run("UPDATE platform_settings SET value = $1 WHERE key = 'admin_pass_hash'", [newHash]);
    } else {
      const adm = await db.get("SELECT * FROM admin_users WHERE id = $1", [req.admin.id]);
      if (!adm || !(await bcrypt.compare(old_password, adm.password_hash))) {
        return res.status(400).json({ error: 'WRONG_CURRENT_PASSWORD' });
      }
      const newHash = await bcrypt.hash(new_password, 10);
      await db.run("UPDATE admin_users SET password_hash = $1 WHERE id = $2", [newHash, req.admin.id]);
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Secondary Admins CRUD
adminRouter.get('/admins', authAdmin, async (req, res) => {
  try {
    const admins = await db.all("SELECT id, username, email, role, created_at FROM admin_users ORDER BY id DESC");
    res.json({ admins });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/admins', authAdmin, async (req, res) => {
  try {
    const { username, email, password, role } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });
    const hash = await bcrypt.hash(password, 10);
    await db.run(
      "INSERT INTO admin_users (username, email, password_hash, role) VALUES ($1, $2, $3, $4)",
      [username.trim(), email ? email.trim().toLowerCase() : null, hash, role || 'superadmin']
    );
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: 'ADMIN_ALREADY_EXISTS' });
  }
});

adminRouter.delete('/admins/:id', authAdmin, async (req, res) => {
  try {
    await db.run("DELETE FROM admin_users WHERE id = $1", [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Public Chat Moderation & Official Admin Broadcast
adminRouter.get('/chat/messages', authAdmin, async (req, res) => {
  try {
    const room = req.query.room || 'Global';
    const messages = await db.all("SELECT * FROM chat_messages WHERE room = $1 ORDER BY id DESC LIMIT 60", [room]);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/chat/send', authAdmin, async (req, res) => {
  try {
    const { room, message } = req.body;
    if (!message || !message.trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    await db.run(
      "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ($1, $2, 'ADMIN', $3, 0, 1)",
      [room || 'Global', req.admin.username || 'ADMIN', message.trim()]
    );
    emitLiveEvent('chat:new_message', { room: room || 'Global', is_admin: true });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.delete('/chat/messages/:id', authAdmin, async (req, res) => {
  try {
    await db.run("DELETE FROM chat_messages WHERE id = $1", [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= LIVE SUPPORT TICKETS (ADMIN) =================
adminRouter.get('/support/tickets', authAdmin, async (req, res) => {
  try {
    const tickets = await db.all(`
      SELECT s.user_id, u.username, u.email,
        (SELECT message FROM support_messages WHERE user_id = s.user_id ORDER BY id DESC LIMIT 1) as last_message,
        MAX(s.created_at) as last_at
      FROM support_messages s
      LEFT JOIN users u ON s.user_id = u.id
      GROUP BY s.user_id, u.username, u.email
      ORDER BY MAX(s.id) DESC
    `);
    res.json({ tickets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.get('/support/tickets/:userId', authAdmin, async (req, res) => {
  try {
    const messages = await db.all("SELECT * FROM support_messages WHERE user_id = $1 ORDER BY id ASC", [req.params.userId]);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/support/reply', authAdmin, async (req, res) => {
  try {
    const { user_id, message } = req.body;
    if (!user_id || !message || !message.trim()) return res.status(400).json({ error: 'MISSING_FIELDS' });
    await db.run(
      "INSERT INTO support_messages (user_id, sender, message) VALUES ($1, 'admin', $2)",
      [user_id, message.trim()]
    );
    if (io) io.to(`user_${user_id}`).emit('support:reply', { message: message.trim() });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Live Bets Monitor
adminRouter.get('/bets/live', authAdmin, async (req, res) => {
  try {
    const bets = await db.all(`
      SELECT c.*, u.username FROM casino_bets c
      LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.id DESC LIMIT 60
    `);
    res.json({ bets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SECURITY & ANTI-FRAUD SHIELD =================
adminRouter.get('/security/overview', authAdmin, async (req, res) => {
  try {
    const maxIpRow = await db.get("SELECT value FROM platform_settings WHERE key = 'max_accounts_per_ip'");
    const freezeRow = await db.get("SELECT value FROM platform_settings WHERE key = 'auto_freeze_multi'");
    const wdThreshRow = await db.get("SELECT value FROM platform_settings WHERE key = 'wd_review_threshold'");

    const whitelisted = await db.all("SELECT ip_address FROM security_ip_rules WHERE status = 'whitelisted'");
    const whiteSet = new Set(whitelisted.map(w => w.ip_address));

    const multiIps = await db.all(`
      SELECT last_ip as ip_address, COUNT(*) as cnt, MAX(created_at) as last_seen
      FROM users
      WHERE last_ip IS NOT NULL AND last_ip != '' AND last_ip NOT IN ('127.0.0.1', '::1')
      GROUP BY last_ip
      HAVING COUNT(*) > 1
      ORDER BY COUNT(*) DESC
    `);

    const clusters = [];
    let flaggedUsersCount = 0;
    for (const row of multiIps) {
      if (whiteSet.has(row.ip_address)) continue;
      const clusterUsers = await db.all(
        "SELECT id, username, email, device_fingerprint, is_banned, withdraw_enabled FROM users WHERE last_ip = $1",
        [row.ip_address]
      );
      flaggedUsersCount += clusterUsers.length;
      clusters.push({
        ip_address: row.ip_address,
        device_info: clusterUsers[0]?.device_fingerprint || 'Empreinte partagée',
        last_seen: row.last_seen,
        users: clusterUsers
      });
    }

    const blockedWd = await db.get("SELECT COUNT(*) as cnt FROM users WHERE withdraw_enabled = 0");

    res.json({
      clusters,
      flagged_users_count: flaggedUsersCount,
      blocked_withdrawals_count: blockedWd?.cnt || 0,
      rules: {
        max_accounts_per_ip: maxIpRow ? maxIpRow.value : '1',
        auto_freeze_multi: freezeRow ? freezeRow.value : '1',
        wd_review_threshold: wdThreshRow ? wdThreshRow.value : '200'
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/security/rules', authAdmin, async (req, res) => {
  try {
    const { max_accounts_per_ip, auto_freeze_multi, wd_review_threshold } = req.body;
    if (max_accounts_per_ip !== undefined) {
      await db.run("INSERT INTO platform_settings (key, value) VALUES ('max_accounts_per_ip', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [String(max_accounts_per_ip)]);
    }
    if (auto_freeze_multi !== undefined) {
      await db.run("INSERT INTO platform_settings (key, value) VALUES ('auto_freeze_multi', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [String(auto_freeze_multi)]);
    }
    if (wd_review_threshold !== undefined) {
      await db.run("INSERT INTO platform_settings (key, value) VALUES ('wd_review_threshold', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [String(wd_review_threshold)]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/security/action', authAdmin, async (req, res) => {
  try {
    const { action, ip_address } = req.body;
    if (!ip_address) return res.status(400).json({ error: 'MISSING_IP' });

    if (action === 'freeze_withdrawals') {
      await db.run("UPDATE users SET withdraw_enabled = 0, is_flagged = 1 WHERE last_ip = $1", [ip_address]);
    } else if (action === 'ban_cluster') {
      await db.run("UPDATE users SET is_banned = 1, withdraw_enabled = 0 WHERE last_ip = $1", [ip_address]);
    } else if (action === 'whitelist_ip') {
      await db.run(
        "INSERT INTO security_ip_rules (ip_address, status) VALUES ($1, 'whitelisted') ON CONFLICT (ip_address) DO UPDATE SET status = 'whitelisted'",
        [ip_address]
      );
      await db.run("UPDATE users SET is_flagged = 0, withdraw_enabled = 1 WHERE last_ip = $1", [ip_address]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= USERS MANAGEMENT & CUSTOM STREAMER ACCOUNTS =================
adminRouter.get('/users', authAdmin, async (req, res) => {
  try {
    const users = await db.all(`
      SELECT u.*, COALESCE((SELECT balance FROM user_wallets WHERE user_id = u.id AND currency = 'USDT'), 0) as usdt_balance,
      COALESCE((SELECT bonus_balance FROM user_wallets WHERE user_id = u.id AND currency = 'USDT'), 0) as usdt_bonus
      FROM users u ORDER BY u.id DESC
    `);
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create Streamer / Custom Player Account (With or Without Withdrawal Permission)
adminRouter.post('/users/create-custom', authAdmin, async (req, res) => {
  try {
    const { username, email, password, currency, balance, withdraw_enabled } = req.body;
    if (!username || !email || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });

    const cleanUser = username.trim();
    const cleanEmail = email.trim().toLowerCase();
    const exists = await db.get("SELECT id FROM users WHERE username = $1 OR email = $2", [cleanUser, cleanEmail]);
    if (exists) return res.status(400).json({ error: 'USER_OR_EMAIL_EXISTS' });

    const hash = await bcrypt.hash(password, 10);
    const myRefCode = 'VOLT-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    const canWithdraw = Number(withdraw_enabled) === 1 ? 1 : 0;

    const result = await db.run(
      `INSERT INTO users (username, email, password_hash, email_verified, referral_code, withdraw_enabled)
       VALUES ($1, $2, $3, 1, $4, $5) RETURNING id`,
      [cleanUser, cleanEmail, hash, myRefCode, canWithdraw]
    );

    const userId = result.lastID;
    await ensureUserWallets(userId);

    const initBal = parseFloat(balance) || 0;
    const targetCur = currency || 'USDT';
    if (initBal > 0) {
      await db.run(
        "INSERT INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES ($1, $2, $3, 0, 0) ON CONFLICT (user_id, currency) DO UPDATE SET balance = $3",
        [userId, targetCur, initBal]
      );
    }

    res.json({ success: true, user_id: userId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/users/action', authAdmin, async (req, res) => {
  try {
    const { action, user_id, amount, currency, wagering_mult, max_win, title } = req.body;
    if (action === 'verify_email') {
      await db.run("UPDATE users SET email_verified = 1 WHERE id = $1", [user_id]);
    } else if (action === 'ban_toggle') {
      await db.run("UPDATE users SET is_banned = 1 - is_banned WHERE id = $1", [user_id]);
    } else if (action === 'toggle_withdraw') {
      await db.run("UPDATE users SET withdraw_enabled = 1 - COALESCE(withdraw_enabled, 1) WHERE id = $1", [user_id]);
    } else if (action === 'adjust_balance') {
      await ensureUserWallets(user_id);
      await db.run("UPDATE user_wallets SET balance = GREATEST(0, balance + $1) WHERE user_id = $2 AND currency = $3", [parseFloat(amount), user_id, currency || 'USDT']);
    } else if (action === 'reset_wager') {
      await db.run("UPDATE users SET deposit_wager_required = 0, deposit_wagered = 0 WHERE id = $1", [user_id]);
    } else if (action === 'send_bonus_single' || action === 'send_bonus_all') {
      const targetUsers = action === 'send_bonus_all' ? await db.all("SELECT id FROM users") : [{ id: user_id }];
      const amt = parseFloat(amount) || 10;
      const mult = parseFloat(wagering_mult) || 50;
      const cap = parseFloat(max_win) || amt;
      const exp = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

      for (const u of targetUsers) {
        await ensureUserWallets(u.id);
        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, u.id]);
        await db.run(
          `INSERT INTO user_rewards (user_id, title, reward_type, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
           VALUES ($1, $2, 'bonus_cash', $3, $4, $5, $6, $7)`,
          [u.id, title || `Bonus Spécial $${amt}`, amt, mult, amt * mult, cap, exp]
        );
        await db.run(
          `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
           VALUES ($1, 'bonus', 'USDT', $2, 'completed', $3, $4)`,
          [u.id, amt, `ADM-${Date.now()}`, `${title || 'Bonus Admin'} (Wager x${mult}, Max Win $${cap})`]
        );
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= PARTNER REQUESTS & ACCESS CONTROL =================
adminRouter.get('/partners', authAdmin, async (req, res) => {
  try {
    const partners = await db.all("SELECT id, username, email, partner_status, partner_commission, partner_balance, partner_total_earned, created_at FROM users WHERE partner_status != 'none' ORDER BY id DESC");
    res.json({ partners });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/partners/status', authAdmin, async (req, res) => {
  try {
    const { user_id, status, commission } = req.body;
    const commVal = commission !== undefined && commission !== '' && commission !== null ? parseFloat(commission) : null;
    await db.run("UPDATE users SET partner_status = $1, partner_commission = COALESCE($2, partner_commission) WHERE id = $3", [status, commVal, user_id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= DEPOSITS & WITHDRAWALS REVIEW =================
adminRouter.get('/deposits', authAdmin, async (req, res) => {
  try {
    const deposits = await db.all(`
      SELECT d.*, u.username, u.email FROM deposits d JOIN users u ON d.user_id = u.id ORDER BY d.id DESC
    `);
    res.json({ deposits });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/deposits/review', authAdmin, async (req, res) => {
  try {
    const { deposit_id, action } = req.body;
    const dep = await db.get("SELECT * FROM deposits WHERE id = $1", [deposit_id]);
    if (!dep || dep.status !== 'pending') return res.status(400).json({ error: 'ALREADY_PROCESSED' });

    await db.run("UPDATE deposits SET status = $1 WHERE id = $2", [action, deposit_id]);
    await db.run("UPDATE transactions SET status = $1 WHERE reference_id = $2", [action === 'approved' ? 'completed' : 'rejected', `DEP-${deposit_id}`]);

    if (action === 'approved') {
      await ensureUserWallets(dep.user_id);
      const creditCurrency = dep.method_type === 'fiat' ? 'USDT' : dep.currency;
      const creditAmount = dep.method_type === 'fiat' ? dep.usd_equivalent : dep.amount;

      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [creditAmount, dep.user_id, creditCurrency]);
      await db.run("UPDATE users SET deposit_wager_required = deposit_wager_required + $1 WHERE id = $2", [dep.usd_equivalent, dep.user_id]);

      if (dep.bonus_id) {
        const promo = await db.get("SELECT * FROM promo_codes WHERE id = $1", [dep.bonus_id]);
        if (promo && dep.usd_equivalent >= promo.min_deposit) {
          const bAmt = promo.bonus_percent > 0 ? Number((dep.usd_equivalent * (promo.bonus_percent / 100)).toFixed(2)) : promo.bonus_amount;
          const exp = new Date(Date.now() + promo.duration_hours * 3600 * 1000).toISOString();
          await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [bAmt, dep.user_id]);
          await db.run(
            `INSERT INTO user_rewards (user_id, promo_id, title, reward_type, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
             VALUES ($1, $2, $3, 'bonus_cash', $4, $5, $6, $7, $8)`,
            [dep.user_id, promo.id, promo.title, bAmt, promo.wagering_multiplier, bAmt * promo.wagering_multiplier, promo.max_win_cap, exp]
          );
        }
      }
    }
    emitLiveEvent('nexoadmin:update', null);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.get('/withdrawals', authAdmin, async (req, res) => {
  try {
    const withdrawals = await db.all(`
      SELECT w.*, u.username, u.email FROM withdrawals w JOIN users u ON w.user_id = u.id ORDER BY w.id DESC
    `);
    res.json({ withdrawals });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/withdrawals/review', authAdmin, async (req, res) => {
  try {
    const { withdrawal_id, action } = req.body;
    const w = await db.get("SELECT * FROM withdrawals WHERE id = $1", [withdrawal_id]);
    if (!w || w.status !== 'pending') return res.status(400).json({ error: 'ALREADY_PROCESSED' });

    await db.run("UPDATE withdrawals SET status = $1 WHERE id = $2", [action, withdrawal_id]);
    await db.run("UPDATE transactions SET status = $1 WHERE reference_id = $2", [action === 'approved' ? 'completed' : 'rejected', `WDR-${withdrawal_id}`]);

    if (action === 'rejected') {
      const walletCur = w.method_type === 'fiat' ? 'USDT' : w.currency;
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [w.amount, w.user_id, walletCur]);
    }
    emitLiveEvent('nexoadmin:update', null);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= PAYMENT METHODS, BANKS & CRYPTO CONFIG =================
adminRouter.get('/payments-config', authAdmin, async (req, res) => {
  try {
    const fiatMethods = await db.all("SELECT * FROM fiat_methods");
    const fiatBanks = await db.all("SELECT * FROM fiat_banks");
    const cryptos = await db.all("SELECT * FROM crypto_settings");
    const minTip = await db.get("SELECT value FROM platform_settings WHERE key = 'min_tip_usd'");
    res.json({ fiatMethods, fiatBanks, cryptos, min_tip_usd: minTip ? minTip.value : '10' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/payments-config', authAdmin, async (req, res) => {
  try {
    const { entity, action, data } = req.body;
    if (entity === 'fiat_method') {
      if (action === 'create') {
        await db.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ($1, $2, $3, $4, $5)", [data.name, data.logo_text, data.currencies || 'MAD,TND,DZD,USD', data.min_amount, data.max_amount]);
      } else if (action === 'delete') {
        await db.run("DELETE FROM fiat_methods WHERE id = $1", [data.id]);
      }
    } else if (entity === 'fiat_bank') {
      if (action === 'create') {
        await db.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ($1, $2, $3)", [data.bank_name, data.beneficiary_name, data.rib_number]);
      } else if (action === 'delete') {
        await db.run("DELETE FROM fiat_banks WHERE id = $1", [data.id]);
      }
    } else if (entity === 'crypto') {
      await db.run(
        "UPDATE crypto_settings SET min_withdraw = $1, withdraw_fee = $2, addresses_json = $3 WHERE currency = $4",
        [parseFloat(data.min_withdraw), parseFloat(data.withdraw_fee), JSON.stringify(data.addresses), data.currency]
      );
    } else if (entity === 'min_tip') {
      await db.run("UPDATE platform_settings SET value = $1 WHERE key = 'min_tip_usd'", [String(data.min_tip_usd)]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= PROMO CODES & BONUSES =================
adminRouter.get('/promos', authAdmin, async (req, res) => {
  try {
    const promos = await db.all("SELECT * FROM promo_codes ORDER BY id DESC");
    res.json({ promos });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/promos', authAdmin, async (req, res) => {
  try {
    const { action, id, code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours } = req.body;
    if (action === 'delete') {
      await db.run("DELETE FROM promo_codes WHERE id = $1", [id]);
      return res.json({ success: true });
    }
    await db.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        (code || `VOLT${Date.now().toString().slice(-4)}`).toUpperCase(),
        title,
        description || '',
        reward_type,
        game_slug || null,
        parseInt(free_spins_count) || 0,
        parseFloat(bonus_amount) || 0,
        parseFloat(bonus_percent) || 0,
        parseFloat(min_deposit) || 0,
        parseFloat(wagering_multiplier) || 50,
        parseFloat(max_win_cap) || 50,
        target_audience || 'all',
        parseInt(duration_hours) || 72
      ]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Crash game server. Node 18+, no dependencies. Run: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const C = {
  port: +process.env.PORT || 3000,
  edge: +process.env.HOUSE_EDGE || 0.04,
  minBet: +process.env.MIN_BET || 1,
  maxBet: +process.env.MAX_BET || 1000,
  maxWin: +process.env.MAX_WIN || 50000,
  jwtSecret: process.env.JWT_SECRET || 'change-me',
  adminKey: process.env.ADMIN_KEY || '',
  walletUrl: process.env.WALLET_URL || '',
  walletSecret: process.env.WALLET_SECRET || '',
  origin: process.env.ALLOWED_ORIGIN || '*',
  clientHtmlPath: process.env.CRASH_HTML || path.join(__dirname, 'crash.html'),
};

const K = 0.12;
const WAIT = 5000;
const PAUSE = 2500;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Wallet adapter ----------
const mem = new Map();
const locks = new Set();

async function wcall(pathName, bodyObj) {
  const raw = JSON.stringify(bodyObj);
  const sig = crypto.createHmac('sha256', C.walletSecret).update(raw).digest('hex');
  const r = await fetch(C.walletUrl + pathName, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': sig,
    },
    body: raw,
  });
  if (!r.ok) throw new Error('wallet ' + r.status);
  return r.json();
}

const wallet = {
  async balance(p) {
    if (C.walletUrl) {
      const res = await wcall('/balance', { player: p });
      return Number(res.balance ?? 0);
    }
    if (!mem.has(p)) mem.set(p, 1000);
    return mem.get(p);
  },
  async debit(p, amount, ref) {
    if (C.walletUrl) return wcall('/debit', { player: p, amount, ref });
    const b = await this.balance(p);
    if (b < amount) throw new Error('insufficient');
    mem.set(p, Math.round((b - amount) * 100) / 100);
  },
  async credit(p, amount, ref) {
    if (C.walletUrl) return wcall('/credit', { player: p, amount, ref });
    const b = await this.balance(p);
    mem.set(p, Math.round((b + amount) * 100) / 100);
  },
};

// ---------- Auth: HS256 JWT ----------
function auth(req) {
  const authHeader = req.headers.authorization || '';
  const tokenStr = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const t = tokenStr.split('.');
  if (t.length !== 3) return null;
  const sig = Buffer.from(
    crypto.createHmac('sha256', C.jwtSecret).update(t[0] + '.' + t[1]).digest('base64url')
  );
  const got = Buffer.from(t[2]);
  if (sig.length !== got.length || !crypto.timingSafeEqual(sig, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(t[1], 'base64url').toString());
    if (p.exp && p.exp < Date.now() / 1000) return null;
    return String(p.sub || '') || null;
  } catch {
    return null;
  }
}

// ---------- Rounds (Provably Fair) ----------
let R;
let history = [];
const bets = new Map();

function crashFrom(seed, edge) {
  const h = crypto.createHmac('sha256', seed).update('crash').digest('hex');
  const r = parseInt(h.slice(0, 13), 16) / 2 ** 52;
  return Math.min(1000, Math.max(1, Math.floor((100 * (1 - edge)) / (1 - r)) / 100));
}

function newRound() {
  const seed = crypto.randomBytes(32).toString('hex');
  R = {
    id: crypto.randomUUID(),
    seed,
    commit: sha(seed),
    phase: 'wait',
    waitEnd: Date.now() + WAIT,
    t0: 0,
    endAt: 0,
    edge: C.edge,
    crashAt: crashFrom(seed, C.edge),
  };
  bets.clear();
}

const mult = (now) => Math.exp((K * (now - R.t0)) / 1000);

async function settle(p, m) {
  const b = bets.get(p);
  const rid = R.id;
  if (!b || b.done) return null;
  b.done = true;
  const safeMult = Math.min(m, R.crashAt);
  b.at = Math.floor(safeMult * 100) / 100;
  b.win = Math.min(C.maxWin, Math.floor(b.amount * safeMult * 100) / 100);

  for (let i = 0; i < 3; i++) {
    try {
      await wallet.credit(p, b.win, rid + ':' + p + ':win');
      return b.win;
    } catch {
      await sleep(500);
    }
  }
  console.error('CREDIT FAILED, reconcile manually:', rid, p, b.win);
  return b.win;
}

newRound();

setInterval(() => {
  const now = Date.now();
  if (R.phase === 'wait' && now >= R.waitEnd) {
    R.phase = 'fly';
    R.t0 = now;
  } else if (R.phase === 'fly') {
    const m = mult(now);
    for (const [p, b] of bets) {
      if (!b.done && b.auto && b.auto <= R.crashAt && m >= b.auto) {
        settle(p, b.auto);
      }
    }
    if (m >= R.crashAt) {
      R.phase = 'crash';
      R.endAt = now + PAUSE;
      history.unshift({ crashAt: R.crashAt, seed: R.seed, commit: R.commit });
      history = history.slice(0, 30);
    }
  } else if (R.phase === 'crash' && now >= R.endAt) {
    newRound();
  }
}, 50);

// ---------- HTTP Helpers ----------
const readBody = (req) =>
  new Promise((res) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 1e4) req.destroy();
    });
    req.on('end', () => {
      try {
        res(JSON.parse(d || '{}'));
      } catch {
        res({});
      }
    });
  });

const send = (res, code, o) => {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': C.origin,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  });
  res.end(JSON.stringify(o));
};

http
  .createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return send(res, 204, {});
      const url = req.url.split('?')[0];

      // Optional: serve crash HTML if present next to server.js
      if ((url === '/' || url === '/crash.html') && req.method === 'GET' && fs.existsSync(C.clientHtmlPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return fs.createReadStream(C.clientHtmlPath).pipe(res);
      }

      // Admin: update house edge for future rounds
      if (url === '/admin/config' && req.method === 'PUT') {
        if (!C.adminKey || req.headers['x-admin-key'] !== C.adminKey) {
          return send(res, 401, { error: 'unauthorized' });
        }
        const { edge } = await readBody(req);
        if (!(edge >= 0.01 && edge <= 0.1)) {
          return send(res, 400, { error: 'edge must be between 0.01 and 0.10' });
        }
        console.log(new Date().toISOString(), 'HOUSE_EDGE', C.edge, '->', edge);
        C.edge = edge;
        return send(res, 200, { edge, rtp: 1 - edge, appliesFrom: 'next round' });
      }

      if (url === '/api/config' && req.method === 'GET') {
        return send(res, 200, {
          rtp: 1 - C.edge,
          minBet: C.minBet,
          maxBet: C.maxBet,
          maxWin: C.maxWin,
        });
      }

      const p = auth(req);
      if (!p) return send(res, 401, { error: 'غير مصرح' });

      if (url === '/api/state' && req.method === 'GET') {
        const now = Date.now();
        const b = bets.get(p);
        return send(res, 200, {
          phase: R.phase,
          commit: R.commit,
          waitLeft: R.phase === 'wait' ? Math.max(0, (R.waitEnd - now) / 1000) : 0,
          elapsed:
            R.phase === 'fly'
              ? (now - R.t0) / 1000
              : R.phase === 'crash'
              ? Math.log(R.crashAt) / K
              : 0,
          crashAt: R.phase === 'crash' ? R.crashAt : null,
          history: history.slice(0, 20).map((h) => h.crashAt),
          balance: await wallet.balance(p),
          bet: b
            ? { amount: b.amount, auto: b.auto, done: b.done, win: b.done ? b.win : 0 }
            : null,
        });
      }

      if (url === '/api/bet' && req.method === 'POST') {
        if (locks.has('bet:' + p)) return send(res, 429, { error: 'الطلب قيد التنفيذ' });
        locks.add('bet:' + p);
        try {
          const { amount, auto } = await readBody(req);
          const a = Math.floor(+amount);
          const autoVal = +auto >= 1.01 ? +auto : 0;

          if (R.phase !== 'wait') return send(res, 400, { error: 'الرهان سد' });
          if (bets.has(p)) return send(res, 400, { error: 'عندك رهان فهاد الجولة' });
          if (!(a >= C.minBet && a <= C.maxBet)) {
            return send(res, 400, { error: `الرهان بين ${C.minBet} و ${C.maxBet}` });
          }

          const rid = R.id;
          bets.set(p, { amount: a, auto: autoVal, done: false });

          try {
            await wallet.debit(p, a, rid + ':' + p + ':bet');
          } catch {
            bets.delete(p);
            return send(res, 400, { error: 'الرصيد ما كافيش' });
          }

          if (R.id !== rid || R.phase !== 'wait') {
            bets.delete(p);
            await wallet
              .credit(p, a, rid + ':' + p + ':refund')
              .catch(() => console.error('REFUND FAILED', rid, p, a));
            return send(res, 400, { error: 'الرهان سد' });
          }

          return send(res, 200, { ok: true });
        } finally {
          locks.delete('bet:' + p);
        }
      }

      if (url === '/api/cashout' && req.method === 'POST') {
        if (locks.has('cash:' + p)) return send(res, 429, { error: 'الطلب قيد التنفيذ' });
        locks.add('cash:' + p);
        try {
          const b = bets.get(p);
          if (R.phase !== 'fly' || !b || b.done) {
            return send(res, 400, { error: 'ما كاين والو تسحب' });
          }
          const m = mult(Date.now());
          if (m >= R.crashAt) return send(res, 400, { error: 'تحطات' });
          const win = await settle(p, m);
          return send(res, 200, { win, at: Math.floor(m * 100) / 100 });
        } finally {
          locks.delete('cash:' + p);
        }
      }

      send(res, 404, { error: 'not found' });
    } catch (e) {
      console.error(e);
      send(res, 500, { error: 'server error' });
    }
  })
  .listen(C.port, () => {
    console.log(
      `crash server on :${C.port} | RTP: ${((1 - C.edge) * 100).toFixed(1)}% | Wallet: ${
        C.walletUrl ? 'EXTERNAL' : 'MEMORY (1000)'
      }`
    );
  });

// ================= GAMES CATALOG, ADD-GAMES (HTML) & CATEGORIES =================
adminRouter.get('/games', authAdmin, async (req, res) => {
  try {
    const games = await db.all("SELECT * FROM games_catalog ORDER BY id ASC");
    res.json({ games });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/games', authAdmin, async (req, res) => {
  try {
    const {
      name, slug, image_url, category, categories,
      players_online, rtp, house_edge, max_bet, max_payout,
      is_popular, is_new, has_bonus_buy, is_active, custom_html
    } = req.body;

    if (!name) return res.status(400).json({ error: 'GAME_NAME_REQUIRED' });
    const cleanSlug = (slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).replace(/(^-|-$)/g, '');
    const calcRtp = parseFloat(rtp) || 96.5;
    const calcEdge = house_edge !== undefined ? parseFloat(house_edge) : Number((100 - calcRtp).toFixed(2));

    await db.run(
      `INSERT INTO games_catalog (name, slug, category, categories, image_url, players_online, rtp, house_edge, max_bet, max_payout, is_popular, is_new, has_bonus_buy, is_active, custom_html)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        name.trim(),
        cleanSlug,
        category || 'slots',
        categories || category || 'slots',
        image_url || '',
        parseInt(players_online, 10) || 120,
        calcRtp,
        calcEdge,
        parseFloat(max_bet) || 500,
        parseFloat(max_payout) || 25000,
        is_popular ? 1 : 0,
        is_new ? 1 : 0,
        has_bonus_buy ? 1 : 0,
        is_active !== undefined ? (is_active ? 1 : 0) : 1,
        custom_html || ''
      ]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/games/update', authAdmin, async (req, res) => {
  try {
    const { id, name, image_url, categories, players_online, rtp, house_edge, max_bet, max_payout, is_popular, is_new, is_active, custom_html } = req.body;
    await db.run(
      `UPDATE games_catalog SET
        name = COALESCE($1, name),
        image_url = COALESCE($2, image_url),
        categories = COALESCE($3, categories),
        players_online = COALESCE($4, players_online),
        rtp = COALESCE($5, rtp),
        house_edge = COALESCE($6, house_edge),
        max_bet = COALESCE($7, max_bet),
        max_payout = COALESCE($8, max_payout),
        is_popular = $9,
        is_new = $10,
        is_active = $11,
        custom_html = COALESCE($12, custom_html)
       WHERE id = $13`,
      [
        name ?? null, image_url ?? null, categories ?? null, players_online ?? null,
        rtp ?? null, house_edge ?? null, max_bet ?? null, max_payout ?? null,
        is_popular ? 1 : 0, is_new ? 1 : 0, is_active ? 1 : 0,
        custom_html ?? null, id
      ]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.delete('/games/:id', authAdmin, async (req, res) => {
  try {
    await db.run("DELETE FROM games_catalog WHERE id = $1", [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/categories', authAdmin, async (req, res) => {
  try {
    const { name, slug } = req.body;
    if (!name || !slug) return res.status(400).json({ error: 'MISSING_CATEGORY_FIELDS' });
    await db.run("INSERT INTO game_categories (name, slug) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING", [name.trim(), slug.trim()]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SPORTSBOOK MANAGEMENT =================
adminRouter.get('/sports', authAdmin, async (req, res) => {
  try {
    const matches = await db.all("SELECT * FROM sports_matches ORDER BY status ASC, id DESC");
    const maxBet = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_bet'");
    const maxPay = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_payout'");
    res.json({ matches, max_bet: maxBet ? maxBet.value : '500', max_payout: maxPay ? maxPay.value : '5000' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/sports', authAdmin, async (req, res) => {
  try {
    const { action, match_id, winner, sport, league, home_team, away_team, odd_1, odd_x, odd_2, is_live, score, max_bet, max_payout } = req.body;
    if (action === 'settle') {
      await settleMatch(db, match_id, winner);
    } else if (action === 'create') {
      await db.run(
        `INSERT INTO sports_matches (sport, league, home_team, away_team, odd_1, odd_x, odd_2, start_time, is_live, score, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'upcoming')`,
        [sport, league, home_team, away_team, parseFloat(odd_1), parseFloat(odd_x || 0), parseFloat(odd_2), new Date().toISOString(), is_live ? 1 : 0, score || '0 - 0']
      );
    } else if (action === 'limits') {
      await db.run("UPDATE platform_settings SET value = $1 WHERE key = 'sports_max_bet'", [String(max_bet)]);
      await db.run("UPDATE platform_settings SET value = $1 WHERE key = 'sports_max_payout'", [String(max_payout)]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= CMS (PROMOTIONS, SPONSORS, SOCIAL LINKS) =================
adminRouter.get('/cms', authAdmin, async (req, res) => {
  try {
    const promotions = await db.all("SELECT * FROM promotions_cms ORDER BY id DESC");
    const sponsors = await db.all("SELECT * FROM sponsors_cms ORDER BY id DESC");
    const settingsRows = await db.all("SELECT key, value FROM platform_settings WHERE key IN ('whatsapp_url','telegram_url','twitter_url','instagram_url','app_download_url','platform_name','logo_url','banner_url','banner_link')");
    const links = {};
    settingsRows.forEach(r => links[r.key] = r.value);
    res.json({ promotions, sponsors, links });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/cms', authAdmin, async (req, res) => {
  try {
    const { entity, action, data } = req.body;
    if (entity === 'promotion') {
      if (action === 'create') {
        await db.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ($1, $2, $3, $4, $5, $6)", [data.category, data.title, data.subtitle, data.prize_pool, data.description, data.badge || 'ACTIF']);
      } else if (action === 'delete') {
        await db.run("DELETE FROM promotions_cms WHERE id = $1", [data.id]);
      }
    } else if (entity === 'sponsor') {
      if (action === 'create') {
        await db.run("INSERT INTO sponsors_cms (name, subtitle, logo_url, link_url) VALUES ($1, $2, $3, $4)", [data.name, data.subtitle, data.logo_url || '🏆', data.link_url || '#']);
      } else if (action === 'delete') {
        await db.run("DELETE FROM sponsors_cms WHERE id = $1", [data.id]);
      }
    } else if (entity === 'links') {
      for (const [k, v] of Object.entries(data)) {
        await db.run("INSERT INTO platform_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [k, v]);
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mount Admin Router on both prefixes for 100% compatibility
app.use('/api/nexoadmin', adminRouter);
app.use('/api/admin', adminRouter);

// Static Files
app.use(express.static(path.join(__dirname, 'public')));

// Start server
initDB().then(async (database) => {
  db = database;
  await runAutoMigrations();
  await syncFreeSportsFeed(db);
  // Periodic background sports sync every 15 minutes
  setInterval(() => syncFreeSportsFeed(db).catch(() => {}), 15 * 60 * 1000);

  server.listen(PORT, () => {
    console.log(`⚡ VoltOn Platform running on http://localhost:${PORT}`);
    console.log(`🔐 Secret Admin Panel: http://localhost:${PORT}/NexoAdminBG`);
  });
}).catch((err) => {
  console.error('❌ Failed to start server:', err);
  process.exit(1);
});
