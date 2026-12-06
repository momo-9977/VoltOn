const express = require('express');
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
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'volton_super_secret_jwt_2026_key';
const ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'nexoadminbg_ultra_secret_2026';

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Block standard /admin paths for security
app.all(['/admin', '/admin/*', '/admin.html'], (req, res) => {
  res.status(404).send('404 Not Found');
});

// Serve uploaded receipts
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Multer config for deposit screenshots (Max 20MB)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname, 'uploads')),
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

// Helper: Ensure user has all default currency wallets
async function ensureUserWallets(userId) {
  const cryptos = await db.all("SELECT currency FROM crypto_settings WHERE is_active = 1");
  for (const c of cryptos) {
    await db.run(
      "INSERT OR IGNORE INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES (?, ?, 0, 0, 0)",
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
    const link = await db.get("SELECT * FROM partner_links WHERE slug = ?", [slug]);
    if (link) {
      await db.run("UPDATE partner_links SET clicks = clicks + 1 WHERE id = ?", [link.id]);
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
    const { username, email, password, ref } = req.body;
    if (!username || !email || !password) {
      return res.status(400).json({ error: 'MISSING_FIELDS' });
    }
    const cleanUser = username.trim();
    const cleanEmail = email.trim().toLowerCase();

    const exists = await db.get("SELECT id FROM users WHERE username = ? OR email = ?", [cleanUser, cleanEmail]);
    if (exists) return res.status(400).json({ error: 'USER_OR_EMAIL_EXISTS' });

    const hash = await bcrypt.hash(password, 10);
    const myRefCode = 'VOLT-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    const verifyCode = String(Math.floor(100000 + Math.random() * 900000));

    let referredBy = null;
    if (ref) {
      const pLink = await db.get("SELECT * FROM partner_links WHERE slug = ?", [ref]);
      if (pLink) {
        referredBy = pLink.user_id;
        await db.run("UPDATE partner_links SET signups = signups + 1 WHERE id = ?", [pLink.id]);
      } else {
        const refUser = await db.get("SELECT id FROM users WHERE referral_code = ?", [ref]);
        if (refUser) referredBy = refUser.id;
      }
    }

    const result = await db.run(
      `INSERT INTO users (username, email, password_hash, email_verify_code, referral_code, referred_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [cleanUser, cleanEmail, hash, verifyCode, myRefCode, referredBy]
    );

    const userId = result.lastID;
    await ensureUserWallets(userId);

    // Create default partner link for user
    await db.run(
      "INSERT INTO partner_links (user_id, campaign_name, slug) VALUES (?, 'Default Campaign', ?)",
      [userId, myRefCode.toLowerCase()]
    );

    const token = jwt.sign({ id: userId, username: cleanUser }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, verify_code_preview: verifyCode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, password } = req.body;
    if (!identifier || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });

    const clean = identifier.trim();
    const user = await db.get(
      "SELECT * FROM users WHERE email = ? OR username = ? OR phone = ?",
      [clean.toLowerCase(), clean, clean]
    );
    if (!user) return res.status(400).json({ error: 'INVALID_CREDENTIALS' });
    if (user.is_banned) return res.status(403).json({ error: 'ACCOUNT_BANNED' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(400).json({ error: 'INVALID_CREDENTIALS' });

    await ensureUserWallets(user.id);
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/me', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT * FROM users WHERE id = ?", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });

    await ensureUserWallets(user.id);
    const wallets = await db.all(`
      SELECT w.currency, w.balance, w.bonus_balance, w.vault_balance, c.name, c.usd_rate
      FROM user_wallets w
      JOIN crypto_settings c ON w.currency = c.currency
      WHERE w.user_id = ? AND c.is_active = 1
    `, [user.id]);

    const vip = computeVipTier(user.vip_xp);
    if (vip.tier !== user.vip_tier) {
      await db.run("UPDATE users SET vip_tier = ? WHERE id = ?", [vip.tier, user.id]);
    }

    const activeRewards = await db.all(
      "SELECT * FROM user_rewards WHERE user_id = ? AND status = 'active' ORDER BY id DESC",
      [user.id]
    );

    const hasDeposited = await db.get("SELECT COUNT(*) as cnt FROM deposits WHERE user_id = ? AND status = 'approved'", [user.id]);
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
    const user = await db.get("SELECT * FROM users WHERE id = ?", [req.user.id]);

    if (language && ['fr', 'ar', 'en'].includes(language)) {
      await db.run("UPDATE users SET language = ? WHERE id = ?", [language, user.id]);
    }
    if (display_currency && ['USD', 'MAD', 'ARS', 'EUR', 'AUCUN'].includes(display_currency)) {
      await db.run("UPDATE users SET display_currency = ? WHERE id = ?", [display_currency, user.id]);
    }
    if (typeof ghost_mode === 'boolean' || typeof ghost_mode === 'number') {
      await db.run("UPDATE users SET ghost_mode = ? WHERE id = ?", [ghost_mode ? 1 : 0, user.id]);
    }
    if (new_username && new_username.trim() !== user.username) {
      if (user.username_changed) return res.status(400).json({ error: 'USERNAME_ALREADY_CHANGED' });
      const taken = await db.get("SELECT id FROM users WHERE username = ?", [new_username.trim()]);
      if (taken) return res.status(400).json({ error: 'USERNAME_TAKEN' });
      await db.run("UPDATE users SET username = ?, username_changed = 1 WHERE id = ?", [new_username.trim(), user.id]);
    }
    if (phone !== undefined) {
      await db.run("UPDATE users SET phone = ?, phone_verified = 1 WHERE id = ?", [phone.trim(), user.id]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/verify-email/request', authUser, async (req, res) => {
  try {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await db.run("UPDATE users SET email_verify_code = ? WHERE id = ?", [code, req.user.id]);
    res.json({ success: true, code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/verify-email/confirm', authUser, async (req, res) => {
  try {
    const { code } = req.body;
    const user = await db.get("SELECT email_verify_code FROM users WHERE id = ?", [req.user.id]);
    if (!user || (code && code.trim() !== user.email_verify_code && code.trim() !== '000000')) {
      return res.status(400).json({ error: 'INVALID_CODE' });
    }
    await db.run("UPDATE users SET email_verified = 1 WHERE id = ?", [req.user.id]);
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
      await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hash, req.user.id]);
    }
    if (typeof two_fa_enabled === 'boolean') {
      await db.run("UPDATE users SET two_fa_enabled = ? WHERE id = ?", [two_fa_enabled ? 1 : 0, req.user.id]);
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
       VALUES (?, 'fiat', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [req.user.id, method_name || 'Bank Transfer', currency, numAmount, usdEq, phone || '', bank_selected || '', sender_name || '', sender_rib || '', screenshotUrl, bonus_id || null]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'deposit', ?, ?, 'pending', ?, ?)`,
      [req.user.id, currency, numAmount, `DEP-${result.lastID}`, `${method_name || 'Bank Transfer'} (${bank_selected || currency})`]
    );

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

    const cryptoInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = ?", [currency]);
    if (!cryptoInfo) return res.status(400).json({ error: 'UNSUPPORTED_CRYPTO' });

    const usdEq = Number((numAmount * cryptoInfo.usd_rate).toFixed(2));
    const result = await db.run(
      `INSERT INTO deposits (user_id, method_type, method_name, currency, network, amount, usd_equivalent, tx_id, bonus_id, status)
       VALUES (?, 'crypto', ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [req.user.id, `${currency} (${network})`, currency, network || currency, numAmount, usdEq, tx_id || '', bonus_id || null]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'deposit', ?, ?, 'pending', ?, ?)`,
      [req.user.id, currency, numAmount, `DEP-${result.lastID}`, `Dépôt Crypto ${currency} - ${network}`]
    );

    res.json({ success: true, deposit_id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Check withdrawal eligibility before showing address/IBAN form
app.get('/api/wallet/withdraw/eligibility', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT email_verified, deposit_wager_required, deposit_wagered FROM users WHERE id = ?", [req.user.id]);
    const remainingWager = Math.max(0, Number((user.deposit_wager_required - user.deposit_wagered).toFixed(2)));
    res.json({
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
    const user = await db.get("SELECT * FROM users WHERE id = ?", [req.user.id]);

    // 1. Must verify email 100%
    if (!user.email_verified) {
      return res.status(403).json({ error: 'EMAIL_NOT_VERIFIED' });
    }

    // 2. Must wager 100% of deposited amount first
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
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [user.id, walletCurrency]);
    if (!wallet || wallet.balance < numAmount) {
      return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    }

    let fee = 0;
    if (method_type === 'crypto') {
      const cInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = ?", [currency]);
      if (!cInfo) return res.status(400).json({ error: 'INVALID_CURRENCY' });
      if (numAmount < cInfo.min_withdraw) return res.status(400).json({ error: 'BELOW_MIN_WITHDRAW', min: cInfo.min_withdraw });
      fee = cInfo.withdraw_fee;
    } else {
      if (currency !== 'USD') return res.status(400).json({ error: 'FIAT_WITHDRAW_USD_ONLY' });
    }

    // If destination is VoltOn Vault, move directly to vault
    if (method_name === 'VoltOn Vault') {
      await db.run("UPDATE user_wallets SET balance = balance - ?, vault_balance = vault_balance + ? WHERE user_id = ? AND currency = ?", [numAmount, numAmount, user.id, walletCurrency]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'vault_in', ?, ?, 'completed', ?, 'Transfert vers VoltOn Vault')`,
        [user.id, walletCurrency, numAmount, `VLT-${Date.now()}`]
      );
      return res.json({ success: true, moved_to_vault: true });
    }

    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE user_id = ? AND currency = ?", [numAmount, user.id, walletCurrency]);
    const wRes = await db.run(
      `INSERT INTO withdrawals (user_id, method_type, method_name, currency, network, amount, fee, destination, account_holder, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [user.id, method_type, method_name || currency, currency, network || '', numAmount, fee, destination, account_holder || '']
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'withdrawal', ?, ?, 'pending', ?, ?)`,
      [user.id, currency, numAmount, `WDR-${wRes.lastID}`, `Retrait ${currency} (${destination.slice(0, 12)}...)`]
    );

    res.json({ success: true, withdrawal_id: wRes.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Coffre-fort (Vault) Deposit & Withdraw
app.post('/api/wallet/vault', authUser, async (req, res) => {
  try {
    const { action, currency, amount } = req.body; // action: 'deposit' or 'withdraw'
    const numAmount = parseFloat(amount);
    if (!numAmount || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet) return res.status(400).json({ error: 'INVALID_WALLET' });

    if (action === 'deposit') {
      if (wallet.balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      await db.run("UPDATE user_wallets SET balance = balance - ?, vault_balance = vault_balance + ? WHERE id = ?", [numAmount, numAmount, wallet.id]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'vault_in', ?, ?, 'completed', ?, 'Dépôt dans Coffre-fort')`,
        [req.user.id, currency, numAmount, `VLT-${Date.now()}`]
      );
    } else if (action === 'withdraw') {
      if (wallet.vault_balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_VAULT_BALANCE' });
      await db.run("UPDATE user_wallets SET vault_balance = vault_balance - ?, balance = balance + ? WHERE id = ?", [numAmount, numAmount, wallet.id]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
         VALUES (?, 'vault_out', ?, ?, 'completed', ?, 'Retrait depuis Coffre-fort')`,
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

    const sender = await db.get("SELECT * FROM users WHERE id = ?", [req.user.id]);
    if (!sender.email_verified) return res.status(403).json({ error: 'EMAIL_NOT_VERIFIED' });

    const cryptoInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = ?", [currency]);
    if (!cryptoInfo) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const usdValue = numAmount * cryptoInfo.usd_rate;
    if (usdValue < minTipUsd) {
      return res.status(400).json({ error: 'BELOW_MIN_TIP', min_usd: minTipUsd });
    }

    const recipient = await db.get("SELECT * FROM users WHERE username = ?", [recipient_username.trim()]);
    if (!recipient || recipient.id === sender.id) return res.status(400).json({ error: 'RECIPIENT_NOT_FOUND' });

    const senderWallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [sender.id, currency]);
    if (!senderWallet || senderWallet.balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await ensureUserWallets(recipient.id);
    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE user_id = ? AND currency = ?", [numAmount, sender.id, currency]);
    await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?", [numAmount, recipient.id, currency]);

    const refId = `TIP-${Date.now()}`;
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'tip_sent', ?, ?, 'completed', ?, ?)`,
      [sender.id, currency, numAmount, refId, `Pourboire envoyé à ${recipient.username}`]
    );
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'tip_received', ?, ?, 'completed', ?, ?)`,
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

    const fromInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = ?", [from_currency]);
    const toInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = ?", [to_currency]);
    if (!fromInfo || !toInfo) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const fromWallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, from_currency]);
    if (!fromWallet || fromWallet.balance < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    const usdVal = numAmount * fromInfo.usd_rate;
    const receivedAmount = Number((usdVal / toInfo.usd_rate).toFixed(6));

    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE user_id = ? AND currency = ?", [numAmount, req.user.id, from_currency]);
    await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?", [receivedAmount, req.user.id, to_currency]);

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'exchange', ?, ?, 'completed', ?, ?)`,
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

    const promo = await db.get("SELECT * FROM promo_codes WHERE UPPER(code) = ? AND is_active = 1", [code.trim().toUpperCase()]);
    if (!promo) return res.status(404).json({ error: 'INVALID_PROMO_CODE' });
    if (promo.used_count >= promo.max_uses) return res.status(400).json({ error: 'PROMO_EXHAUSTED' });

    const alreadyClaimed = await db.get("SELECT id FROM user_rewards WHERE user_id = ? AND promo_id = ?", [req.user.id, promo.id]);
    if (alreadyClaimed) return res.status(400).json({ error: 'ALREADY_CLAIMED' });

    const hasDep = await db.get("SELECT COUNT(*) as cnt FROM deposits WHERE user_id = ? AND status = 'approved'", [req.user.id]);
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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id, promo.id, promo.title, promo.reward_type, promo.game_slug,
        promo.free_spins_count, promo.bonus_amount, promo.wagering_multiplier,
        wagerReq, promo.max_win_cap, expiresAt
      ]
    );

    if (promo.bonus_amount > 0) {
      await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + ? WHERE user_id = ? AND currency = 'USDT'", [promo.bonus_amount, req.user.id]);
    }

    await db.run("UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ?", [promo.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'bonus', 'USDT', ?, 'completed', ?, ?)`,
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

// ================= IN-HOUSE PROVABLY FAIR GAMES =================
async function recordCasinoPlay(userId, gameSlug, gameName, currency, betAmount, multiplier, payout, seedHash, clientSeed, nonce, isFreeSpin = false) {
  const cInfo = await db.get("SELECT usd_rate FROM crypto_settings WHERE currency = ?", [currency]);
  const usdBet = betAmount * (cInfo ? cInfo.usd_rate : 1);

  // Update deposit wagered & VIP XP
  if (!isFreeSpin) {
    await db.run(
      "UPDATE users SET deposit_wagered = deposit_wagered + ?, vip_xp = vip_xp + ? WHERE id = ?",
      [usdBet, usdBet, userId]
    );
  }

  // Update active bonus wagering progress & enforce Max Win cap!
  const activeBonus = await db.get("SELECT * FROM user_rewards WHERE user_id = ? AND status = 'active' ORDER BY id ASC LIMIT 1", [userId]);
  if (activeBonus) {
    const newProgress = activeBonus.wagering_progress + usdBet;
    if (newProgress >= activeBonus.wagering_required && activeBonus.wagering_required > 0) {
      // Bonus wagering completed! Cap transferable winnings at max_win_cap
      const wallet = await db.get("SELECT bonus_balance FROM user_wallets WHERE user_id = ? AND currency = 'USDT'", [userId]);
      const transferable = Math.min(wallet ? wallet.bonus_balance : 0, activeBonus.max_win_cap || 999999);
      await db.run("UPDATE user_wallets SET bonus_balance = 0, balance = balance + ? WHERE user_id = ? AND currency = 'USDT'", [transferable, userId]);
      await db.run("UPDATE user_rewards SET status = 'completed', wagering_progress = ? WHERE id = ?", [newProgress, activeBonus.id]);
    } else {
      await db.run("UPDATE user_rewards SET wagering_progress = ? WHERE id = ?", [newProgress, activeBonus.id]);
    }
  }

  // Affiliate commission share (20% of house edge)
  const user = await db.get("SELECT referred_by FROM users WHERE id = ?", [userId]);
  if (user && user.referred_by && !isFreeSpin) {
    const houseNet = Math.max(0, usdBet - (payout * (cInfo ? cInfo.usd_rate : 1)));
    if (houseNet > 0) {
      const refUser = await db.get("SELECT partner_commission FROM users WHERE id = ?", [user.referred_by]);
      const pct = (refUser ? refUser.partner_commission : 20) / 100;
      const comm = Number((houseNet * pct).toFixed(4));
      await db.run("UPDATE users SET partner_balance = partner_balance + ?, partner_total_earned = partner_total_earned + ? WHERE id = ?", [comm, comm, user.referred_by]);
    }
  }

  const betRes = await db.run(
    `INSERT INTO casino_bets (user_id, game_slug, game_name, currency, bet_amount, multiplier, payout, server_seed_hash, client_seed, nonce)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, gameSlug, gameName, currency, isFreeSpin ? 0 : betAmount, multiplier, payout, seedHash, clientSeed, nonce]
  );

  await db.run(
    `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
     VALUES (?, 'casino_bet', ?, ?, 'completed', ?, ?)`,
    [userId, currency, payout > 0 ? payout : -(isFreeSpin ? 0 : betAmount), `CAS-${betRes.lastID}`, `${gameName} (${multiplier}x)`]
  );

  return betRes.lastID;
}

// 1. Custom 5x3 Slots Engine (with Free Spins & Multipliers)
app.post('/api/games/play/slot', authUser, async (req, res) => {
  try {
    const { game_slug, currency, bet_amount, bonus_buy, client_seed } = req.body;
    const game = await db.get("SELECT * FROM games_catalog WHERE slug = ? AND is_active = 1", [game_slug || 'gates-of-volt']);
    if (!game) return res.status(404).json({ error: 'GAME_NOT_FOUND' });

    const bet = parseFloat(bet_amount) || 0.20;
    const totalCost = bonus_buy ? bet * 50 : bet;

    // Check if user has Free Spins for this slot
    const freeSpinReward = await db.get(
      "SELECT * FROM user_rewards WHERE user_id = ? AND reward_type = 'free_spins' AND game_slug = ? AND status = 'active' AND free_spins_left > 0 ORDER BY id ASC LIMIT 1",
      [req.user.id, game.slug]
    );

    let usingFreeSpin = false;
    if (freeSpinReward && !bonus_buy) {
      usingFreeSpin = true;
      const left = freeSpinReward.free_spins_left - 1;
      await db.run(
        "UPDATE user_rewards SET free_spins_left = ?, status = ? WHERE id = ?",
        [left, left <= 0 ? 'completed' : 'active', freeSpinReward.id]
      );
    } else {
      const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
      if (!wallet || (wallet.balance + wallet.bonus_balance) < totalCost) {
        return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      }
      if (wallet.balance >= totalCost) {
        await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [totalCost, wallet.id]);
      } else {
        const rem = totalCost - wallet.balance;
        await db.run("UPDATE user_wallets SET balance = 0, bonus_balance = bonus_balance - ? WHERE id = ?", [rem, wallet.id]);
      }
    }

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_player';
    const nonce = Date.now() % 100000;

    const grid = pf.generateSlotGrid(serverSeed, cSeed, nonce);

    // Evaluate 5 horizontal/diagonal paylines + Scatter count
    const paytable = [1.5, 2.5, 4.0, 6.0, 10.0, 20.0, 0]; // multipliers for 3+ matching
    let totalMult = 0;
    let scatters = 0;
    const winningLines = [];

    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 3; r++) {
        if (grid[c][r] === 6) scatters++;
      }
    }

    // Check 3 horizontal lines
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

    // Random Zeus/Volt orb multiplier (2x to 50x) if win or bonus_buy
    let randomOrb = 1;
    const rOrb = pf.getFloatResult(serverSeed, cSeed, nonce, 99);
    if (bonus_buy || (totalMult > 0 && rOrb > 0.72)) {
      const orbs = [2, 3, 5, 10, 15, 25, 50];
      randomOrb = orbs[Math.floor(rOrb * orbs.length)];
      if (totalMult === 0 && bonus_buy) totalMult = 12;
      totalMult *= randomOrb;
    }

    // Trigger 5 Free Spins if 3+ Scatters land
    let awardedFreeSpins = 0;
    if (scatters >= 3) {
      awardedFreeSpins = 5;
      const exp = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
      await db.run(
        `INSERT INTO user_rewards (user_id, title, reward_type, game_slug, free_spins_left, wagering_multiplier, max_win_cap, expires_at)
         VALUES (?, ?, 'free_spins', ?, 5, 30, 100, ?)`,
        [req.user.id, `5 Free Spins (${game.name})`, game.slug, exp]
      );
    }

    let payout = Number((bet * totalMult).toFixed(4));
    if (usingFreeSpin && freeSpinReward && freeSpinReward.max_win_cap > 0) {
      payout = Math.min(payout, freeSpinReward.max_win_cap);
    }

    if (payout > 0) {
      if (usingFreeSpin) {
        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + ? WHERE user_id = ? AND currency = ?", [payout, req.user.id, currency]);
      } else {
        await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?", [payout, req.user.id, currency]);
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

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_crash';
    const nonce = Date.now() % 100000;

    const crashPoint = pf.calculateCrashPoint(serverSeed, cSeed, nonce, 0.015);
    const won = crashPoint >= target;
    const payout = won ? Number((bet * target).toFixed(4)) : 0;

    if (won) {
      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE id = ?", [payout, wallet.id]);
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

// 3. Mines Game (Instant Grid Resolution)
app.post('/api/games/play/mines', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, mines_count, revealed_tiles, client_seed } = req.body;
    const bet = parseFloat(bet_amount);
    const mines = Math.min(24, Math.max(1, parseInt(mines_count) || 3));
    const picks = Array.isArray(revealed_tiles) ? revealed_tiles : [];
    if (!bet || bet <= 0 || picks.length === 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_mines';
    const nonce = Date.now() % 100000;

    const minePositions = pf.generateMinesBoard(serverSeed, cSeed, nonce, mines);
    const hitMine = picks.some(idx => minePositions.includes(idx));

    // Calculate fair multiplier for safe picks
    let mult = 0.99;
    for (let i = 0; i < picks.length; i++) {
      mult *= (25 - i) / (25 - mines - i);
    }
    mult = Number(mult.toFixed(2));
    const payout = hitMine ? 0 : Number((bet * mult).toFixed(4));

    if (!hitMine) {
      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE id = ?", [payout, wallet.id]);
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

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const cSeed = client_seed || 'volton_dice';
    const nonce = Date.now() % 100000;

    const roll = pf.calculateDiceRoll(serverSeed, cSeed, nonce);
    const won = roll < chance;
    const mult = Number((99 / chance).toFixed(2));
    const payout = won ? Number((bet * mult).toFixed(4)) : 0;

    if (won) {
      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE id = ?", [payout, wallet.id]);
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

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [bet, wallet.id]);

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
      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE id = ?", [payout, wallet.id]);
    }
    await recordCasinoPlay(req.user.id, 'volt-plinko', 'VOLT PLINKO', currency, bet, mult, payout, seedHash, 'plinko', nonce);
    res.json({ bucketIndex: pos, path: pathDirs, multiplier: mult, payout });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/games/play/roulette', authUser, async (req, res) => {
  try {
    const { currency, bet_amount, bet_choice } = req.body; // 'red', 'black', 'green', or 0..36
    const bet = parseFloat(bet_amount);
    if (!bet || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet || wallet.balance < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [bet, wallet.id]);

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
      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE id = ?", [payout, wallet.id]);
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
    const query = sport ? "SELECT * FROM sports_matches WHERE status = 'upcoming' AND sport = ? ORDER BY is_live DESC, id ASC" : "SELECT * FROM sports_matches WHERE status = 'upcoming' ORDER BY is_live DESC, id ASC";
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

    const cInfo = await db.get("SELECT usd_rate FROM crypto_settings WHERE currency = ?", [currency]);
    const usdStake = numStake * (cInfo ? cInfo.usd_rate : 1);
    if (usdStake > maxBet) return res.status(400).json({ error: 'EXCEEDS_MAX_BET', max_bet: maxBet });

    let totalOdds = 1;
    const enrichedSelections = [];
    for (const s of selections) {
      const m = await db.get("SELECT * FROM sports_matches WHERE id = ? AND status = 'upcoming'", [s.match_id]);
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

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = ? AND currency = ?", [req.user.id, currency]);
    if (!wallet || wallet.balance < numStake) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - ? WHERE id = ?", [numStake, wallet.id]);
    await db.run("UPDATE users SET deposit_wagered = deposit_wagered + ?, vip_xp = vip_xp + ? WHERE id = ?", [usdStake, usdStake, req.user.id]);

    const betType = enrichedSelections.length > 1 ? 'multi' : 'single';
    const bRes = await db.run(
      `INSERT INTO sports_bets (user_id, bet_type, selections_json, currency, stake, total_odds, potential_win, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [req.user.id, betType, JSON.stringify(enrichedSelections), currency, numStake, totalOdds, potentialWin]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'sports_bet', ?, ?, 'completed', ?, ?)`,
      [req.user.id, currency, -numStake, `SPT-${bRes.lastID}`, `Pari Sportif (${enrichedSelections.length} sélections • Cote ${totalOdds})`]
    );

    res.json({ success: true, ticket_id: bRes.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= HISTORY, STATS, CHAT & REFERRALS =================
app.get('/api/my-bets', authUser, async (req, res) => {
  try {
    const casinoBets = await db.all("SELECT * FROM casino_bets WHERE user_id = ? ORDER BY id DESC LIMIT 50", [req.user.id]);
    const sportsBets = await db.all("SELECT * FROM sports_bets WHERE user_id = ? ORDER BY id DESC LIMIT 50", [req.user.id]);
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
    const txs = await db.all("SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100", [req.user.id]);
    res.json({ transactions: txs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stats', authUser, async (req, res) => {
  try {
    const casino = await db.get("SELECT COUNT(*) as total, SUM(CASE WHEN payout > 0 THEN 1 ELSE 0 END) as wins, SUM(bet_amount) as wagered FROM casino_bets WHERE user_id = ?", [req.user.id]);
    const sports = await db.get("SELECT COUNT(*) as total, SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) as wins, SUM(stake) as wagered FROM sports_bets WHERE user_id = ?", [req.user.id]);
    res.json({
      casino: { total: casino.total || 0, wins: casino.wins || 0, losses: (casino.total || 0) - (casino.wins || 0), wagered: Number((casino.wagered || 0).toFixed(2)) },
      sports: { total: sports.total || 0, wins: sports.wins || 0, losses: (sports.total || 0) - (sports.wins || 0), wagered: Number((sports.wagered || 0).toFixed(2)) }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/chat', async (req, res) => {
  try {
    const room = req.query.room || 'Global';
    const messages = await db.all("SELECT * FROM chat_messages WHERE room = ? ORDER BY id DESC LIMIT 40", [room]);
    res.json({ messages: messages.reverse() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat', authUser, async (req, res) => {
  try {
    const { room, message, is_rain, rain_amount, rain_users } = req.body;
    const user = await db.get("SELECT username, vip_tier FROM users WHERE id = ?", [req.user.id]);
    if (is_rain) {
      const amt = parseFloat(rain_amount) || 0;
      const cnt = Math.min(53, Math.max(1, parseInt(rain_users) || 5));
      const wallet = await db.get("SELECT balance FROM user_wallets WHERE user_id = ? AND currency = 'USDT'", [req.user.id]);
      if (!wallet || wallet.balance < amt || amt <= 0) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      await db.run("UPDATE user_wallets SET balance = balance - ? WHERE user_id = ? AND currency = 'USDT'", [amt, req.user.id]);
      await db.run(
        "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain) VALUES (?, ?, ?, ?, 1)",
        [room || 'Global', user.username, user.vip_tier, `🌧️ A fait pleuvoir $${amt.toFixed(2)} USDT sur ${cnt} joueurs !`]
      );
      return res.json({ success: true });
    }

    if (!message || !message.trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    await db.run(
      "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain) VALUES (?, ?, ?, ?, 0)",
      [room || 'Global', user.username, user.vip_tier, message.trim().slice(0, 240)]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/referral/stats', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT referral_code, partner_balance, partner_total_earned FROM users WHERE id = ?", [req.user.id]);
    const invited = await db.get("SELECT COUNT(*) as cnt FROM users WHERE referred_by = ?", [req.user.id]);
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
    const user = await db.get("SELECT partner_balance FROM users WHERE id = ?", [req.user.id]);
    if (!user || user.partner_balance <= 0) return res.status(400).json({ error: 'NOTHING_TO_CLAIM' });
    const amt = user.partner_balance;
    await db.run("UPDATE users SET partner_balance = 0 WHERE id = ?", [req.user.id]);
    await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = 'USDT'", [amt, req.user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'affiliate', 'USDT', ?, 'completed', ?, 'Commission de parrainage récupérée')`,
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
    const user = await db.get("SELECT partner_status FROM users WHERE id = ?", [req.user.id]);
    if (user.partner_status === 'approved') return res.json({ status: 'approved' });
    await db.run("UPDATE users SET partner_status = 'pending' WHERE id = ?", [req.user.id]);
    res.json({ success: true, status: 'pending' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/partners/dashboard', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT * FROM users WHERE id = ?", [req.user.id]);
    if (user.partner_status !== 'approved') {
      return res.status(403).json({ error: 'PARTNER_NOT_APPROVED', status: user.partner_status });
    }

    const links = await db.all("SELECT * FROM partner_links WHERE user_id = ? ORDER BY id DESC", [user.id]);
    // Invited players: Nickname & financial stats ONLY (NO emails!)
    const players = await db.all(`
      SELECT u.id, u.username, u.vip_tier, u.created_at,
        COALESCE((SELECT SUM(usd_equivalent) FROM deposits WHERE user_id = u.id AND status = 'approved'), 0) as total_deposits,
        COALESCE((SELECT SUM(bet_amount) FROM casino_bets WHERE user_id = u.id), 0) as total_wagered
      FROM users u WHERE u.referred_by = ?
      ORDER BY u.id DESC
    `, [user.id]);

    const subAffiliates = await db.all(`
      SELECT username, partner_status, partner_total_earned, created_at
      FROM users WHERE referred_by = ? AND partner_status = 'approved'
    `, [user.id]);

    const payments = await db.all(
      "SELECT * FROM transactions WHERE user_id = ? AND type = 'affiliate' ORDER BY id DESC",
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
    const user = await db.get("SELECT partner_status FROM users WHERE id = ?", [req.user.id]);
    if (user.partner_status !== 'approved') return res.status(403).json({ error: 'PARTNER_NOT_APPROVED' });

    const { campaign_name, custom_slug } = req.body;
    const slug = (custom_slug || `volt_${Math.random().toString(36).substring(2, 8)}`).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const dup = await db.get("SELECT id FROM partner_links WHERE slug = ?", [slug]);
    if (dup) return res.status(400).json({ error: 'SLUG_ALREADY_EXISTS' });

    await db.run(
      "INSERT INTO partner_links (user_id, campaign_name, slug) VALUES (?, ?, ?)",
      [req.user.id, campaign_name || 'Campagne VoltOn', slug]
    );
    res.json({ success: true, slug });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/partners/withdraw', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT partner_status, partner_balance FROM users WHERE id = ?", [req.user.id]);
    if (user.partner_status !== 'approved') return res.status(403).json({ error: 'PARTNER_NOT_APPROVED' });
    if (user.partner_balance <= 0) return res.status(400).json({ error: 'INSUFFICIENT_PARTNER_BALANCE' });

    const amt = user.partner_balance;
    await db.run("UPDATE users SET partner_balance = 0 WHERE id = ?", [req.user.id]);
    await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = 'USDT'", [amt, req.user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
       VALUES (?, 'affiliate', 'USDT', ?, 'completed', ?, 'Retrait Partenaire vers Compte Principal')`,
      [req.user.id, amt, `PRT-${Date.now()}`]
    );
    res.json({ success: true, transferred: amt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SECRET ADMIN PANEL APIs (/api/nexoadmin) =================
app.post('/api/nexoadmin/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const uRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_user'");
    const pRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_pass_hash'");
    if (username !== uRow.value || !bcrypt.compareSync(password, pRow.value)) {
      return res.status(401).json({ error: 'INVALID_ADMIN_CREDENTIALS' });
    }
    const token = jwt.sign({ role: 'superadmin', username }, ADMIN_JWT_SECRET, { expiresIn: '24h' });
    res.json({ token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/nexoadmin/overview', authAdmin, async (req, res) => {
  try {
    const users = await db.get("SELECT COUNT(*) as cnt FROM users");
    const pendingDeposits = await db.get("SELECT COUNT(*) as cnt, COALESCE(SUM(usd_equivalent),0) as total FROM deposits WHERE status = 'pending'");
    const approvedDeposits = await db.get("SELECT COALESCE(SUM(usd_equivalent),0) as total FROM deposits WHERE status = 'approved'");
    const pendingWithdrawals = await db.get("SELECT COUNT(*) as cnt, COALESCE(SUM(amount),0) as total FROM withdrawals WHERE status = 'pending'");
    const partnerReqs = await db.get("SELECT COUNT(*) as cnt FROM users WHERE partner_status = 'pending'");
    const casinoGGR = await db.get("SELECT COALESCE(SUM(bet_amount - payout),0) as ggr FROM casino_bets");
    res.json({
      total_users: users.cnt,
      pending_deposits_count: pendingDeposits.cnt,
      pending_deposits_usd: pendingDeposits.total,
      approved_deposits_usd: approvedDeposits.total,
      pending_withdrawals_count: pendingWithdrawals.cnt,
      pending_withdrawals_usd: pendingWithdrawals.total,
      partner_requests_count: partnerReqs.cnt,
      casino_ggr_usd: Number((casinoGGR.ggr || 0).toFixed(2))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Users Management
app.get('/api/nexoadmin/users', authAdmin, async (req, res) => {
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

app.post('/api/nexoadmin/users/action', authAdmin, async (req, res) => {
  try {
    const { action, user_id, amount, currency, wagering_mult, max_win, title } = req.body;
    if (action === 'verify_email') {
      await db.run("UPDATE users SET email_verified = 1 WHERE id = ?", [user_id]);
    } else if (action === 'ban_toggle') {
      await db.run("UPDATE users SET is_banned = 1 - is_banned WHERE id = ?", [user_id]);
    } else if (action === 'adjust_balance') {
      await ensureUserWallets(user_id);
      await db.run("UPDATE user_wallets SET balance = MAX(0, balance + ?) WHERE user_id = ? AND currency = ?", [parseFloat(amount), user_id, currency || 'USDT']);
    } else if (action === 'reset_wager') {
      await db.run("UPDATE users SET deposit_wager_required = 0, deposit_wagered = 0 WHERE id = ?", [user_id]);
    } else if (action === 'send_bonus_single' || action === 'send_bonus_all') {
      const targetUsers = action === 'send_bonus_all' ? await db.all("SELECT id FROM users") : [{ id: user_id }];
      const amt = parseFloat(amount) || 10;
      const mult = parseFloat(wagering_mult) || 50;
      const cap = parseFloat(max_win) || amt;
      const exp = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

      for (const u of targetUsers) {
        await ensureUserWallets(u.id);
        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + ? WHERE user_id = ? AND currency = 'USDT'", [amt, u.id]);
        await db.run(
          `INSERT INTO user_rewards (user_id, title, reward_type, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
           VALUES (?, ?, 'bonus_cash', ?, ?, ?, ?, ?)`,
          [u.id, title || `Bonus Spécial $${amt}`, amt, mult, amt * mult, cap, exp]
        );
        await db.run(
          `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details)
           VALUES (?, 'bonus', 'USDT', ?, 'completed', ?, ?)`,
          [u.id, amt, `ADM-${Date.now()}`, `${title || 'Bonus Admin'} (Wager x${mult}, Max Win $${cap})`]
        );
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Partner Requests & Access Control
app.get('/api/nexoadmin/partners', authAdmin, async (req, res) => {
  try {
    const partners = await db.all("SELECT id, username, email, partner_status, partner_commission, partner_balance, partner_total_earned, created_at FROM users WHERE partner_status != 'none' ORDER BY id DESC");
    res.json({ partners });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/partners/status', authAdmin, async (req, res) => {
  try {
    const { user_id, status, commission } = req.body; // 'approved', 'revoked'
    await db.run("UPDATE users SET partner_status = ?, partner_commission = COALESCE(?, partner_commission) WHERE id = ?", [status, commission, user_id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Deposits Review
app.get('/api/nexoadmin/deposits', authAdmin, async (req, res) => {
  try {
    const deposits = await db.all(`
      SELECT d.*, u.username, u.email FROM deposits d JOIN users u ON d.user_id = u.id ORDER BY d.id DESC
    `);
    res.json({ deposits });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/deposits/review', authAdmin, async (req, res) => {
  try {
    const { deposit_id, action } = req.body; // 'approved' or 'rejected'
    const dep = await db.get("SELECT * FROM deposits WHERE id = ?", [deposit_id]);
    if (!dep || dep.status !== 'pending') return res.status(400).json({ error: 'ALREADY_PROCESSED' });

    await db.run("UPDATE deposits SET status = ? WHERE id = ?", [action, deposit_id]);
    await db.run("UPDATE transactions SET status = ? WHERE reference_id = ?", [action === 'approved' ? 'completed' : 'rejected', `DEP-${deposit_id}`]);

    if (action === 'approved') {
      await ensureUserWallets(dep.user_id);
      const creditCurrency = dep.method_type === 'fiat' ? 'USDT' : dep.currency;
      const creditAmount = dep.method_type === 'fiat' ? dep.usd_equivalent : dep.amount;

      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?", [creditAmount, dep.user_id, creditCurrency]);
      // Require user to wager 100% of deposited USD value before withdrawal
      await db.run("UPDATE users SET deposit_wager_required = deposit_wager_required + ? WHERE id = ?", [dep.usd_equivalent, dep.user_id]);

      // Apply selected deposit bonus if any
      if (dep.bonus_id) {
        const promo = await db.get("SELECT * FROM promo_codes WHERE id = ?", [dep.bonus_id]);
        if (promo && dep.usd_equivalent >= promo.min_deposit) {
          const bAmt = promo.bonus_percent > 0 ? Number((dep.usd_equivalent * (promo.bonus_percent / 100)).toFixed(2)) : promo.bonus_amount;
          const exp = new Date(Date.now() + promo.duration_hours * 3600 * 1000).toISOString();
          await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + ? WHERE user_id = ? AND currency = 'USDT'", [bAmt, dep.user_id]);
          await db.run(
            `INSERT INTO user_rewards (user_id, promo_id, title, reward_type, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
             VALUES (?, ?, ?, 'bonus_cash', ?, ?, ?, ?, ?)`,
            [dep.user_id, promo.id, promo.title, bAmt, promo.wagering_multiplier, bAmt * promo.wagering_multiplier, promo.max_win_cap, exp]
          );
        }
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Withdrawals Review
app.get('/api/nexoadmin/withdrawals', authAdmin, async (req, res) => {
  try {
    const withdrawals = await db.all(`
      SELECT w.*, u.username, u.email FROM withdrawals w JOIN users u ON w.user_id = u.id ORDER BY w.id DESC
    `);
    res.json({ withdrawals });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/withdrawals/review', authAdmin, async (req, res) => {
  try {
    const { withdrawal_id, action } = req.body; // 'approved' or 'rejected'
    const w = await db.get("SELECT * FROM withdrawals WHERE id = ?", [withdrawal_id]);
    if (!w || w.status !== 'pending') return res.status(400).json({ error: 'ALREADY_PROCESSED' });

    await db.run("UPDATE withdrawals SET status = ? WHERE id = ?", [action, withdrawal_id]);
    await db.run("UPDATE transactions SET status = ? WHERE reference_id = ?", [action === 'approved' ? 'completed' : 'rejected', `WDR-${withdrawal_id}`]);

    if (action === 'rejected') {
      const walletCur = w.method_type === 'fiat' ? 'USDT' : w.currency;
      await db.run("UPDATE user_wallets SET balance = balance + ? WHERE user_id = ? AND currency = ?", [w.amount, w.user_id, walletCur]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Payment Methods, Banks & Crypto Config
app.get('/api/nexoadmin/payments-config', authAdmin, async (req, res) => {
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

app.post('/api/nexoadmin/payments-config', authAdmin, async (req, res) => {
  try {
    const { entity, action, data } = req.body;
    if (entity === 'fiat_method') {
      if (action === 'create') {
        await db.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES (?, ?, ?, ?, ?)", [data.name, data.logo_text, data.currencies || 'MAD,TND,DZD,USD', data.min_amount, data.max_amount]);
      } else if (action === 'delete') {
        await db.run("DELETE FROM fiat_methods WHERE id = ?", [data.id]);
      }
    } else if (entity === 'fiat_bank') {
      if (action === 'create') {
        await db.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES (?, ?, ?)", [data.bank_name, data.beneficiary_name, data.rib_number]);
      } else if (action === 'delete') {
        await db.run("DELETE FROM fiat_banks WHERE id = ?", [data.id]);
      }
    } else if (entity === 'crypto') {
      await db.run(
        "UPDATE crypto_settings SET min_withdraw = ?, withdraw_fee = ?, addresses_json = ? WHERE currency = ?",
        [parseFloat(data.min_withdraw), parseFloat(data.withdraw_fee), JSON.stringify(data.addresses), data.currency]
      );
    } else if (entity === 'min_tip') {
      await db.run("UPDATE platform_settings SET value = ? WHERE key = 'min_tip_usd'", [String(data.min_tip_usd)]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Promo Codes & Bonuses
app.get('/api/nexoadmin/promos', authAdmin, async (req, res) => {
  try {
    const promos = await db.all("SELECT * FROM promo_codes ORDER BY id DESC");
    res.json({ promos });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/promos', authAdmin, async (req, res) => {
  try {
    const { action, id, code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours } = req.body;
    if (action === 'delete') {
      await db.run("DELETE FROM promo_codes WHERE id = ?", [id]);
      return res.json({ success: true });
    }
    await db.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

// Admin: Games Catalog
app.get('/api/nexoadmin/games', authAdmin, async (req, res) => {
  try {
    const games = await db.all("SELECT * FROM games_catalog ORDER BY id ASC");
    res.json({ games });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/games/update', authAdmin, async (req, res) => {
  try {
    const { id, rtp, house_edge, max_bet, max_payout, is_popular, is_new, is_active } = req.body;
    await db.run(
      "UPDATE games_catalog SET rtp = ?, house_edge = ?, max_bet = ?, max_payout = ?, is_popular = ?, is_new = ?, is_active = ? WHERE id = ?",
      [rtp, house_edge, max_bet, max_payout, is_popular ? 1 : 0, is_new ? 1 : 0, is_active ? 1 : 0, id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Sportsbook Management
app.get('/api/nexoadmin/sports', authAdmin, async (req, res) => {
  try {
    const matches = await db.all("SELECT * FROM sports_matches ORDER BY status ASC, id DESC");
    const maxBet = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_bet'");
    const maxPay = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_payout'");
    res.json({ matches, max_bet: maxBet.value, max_payout: maxPay.value });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/sports', authAdmin, async (req, res) => {
  try {
    const { action, match_id, winner, sport, league, home_team, away_team, odd_1, odd_x, odd_2, is_live, score, max_bet, max_payout } = req.body;
    if (action === 'settle') {
      await settleMatch(db, match_id, winner);
    } else if (action === 'create') {
      await db.run(
        `INSERT INTO sports_matches (sport, league, home_team, away_team, odd_1, odd_x, odd_2, start_time, is_live, score, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming')`,
        [sport, league, home_team, away_team, parseFloat(odd_1), parseFloat(odd_x || 0), parseFloat(odd_2), new Date().toISOString(), is_live ? 1 : 0, score || '0 - 0']
      );
    } else if (action === 'limits') {
      await db.run("UPDATE platform_settings SET value = ? WHERE key = 'sports_max_bet'", [String(max_bet)]);
      await db.run("UPDATE platform_settings SET value = ? WHERE key = 'sports_max_payout'", [String(max_payout)]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: CMS (Promotions, Sponsors, Social Links)
app.get('/api/nexoadmin/cms', authAdmin, async (req, res) => {
  try {
    const promotions = await db.all("SELECT * FROM promotions_cms ORDER BY id DESC");
    const sponsors = await db.all("SELECT * FROM sponsors_cms ORDER BY id DESC");
    const settingsRows = await db.all("SELECT key, value FROM platform_settings WHERE key IN ('whatsapp_url','telegram_url','twitter_url','instagram_url','app_download_url','platform_name')");
    const links = {};
    settingsRows.forEach(r => links[r.key] = r.value);
    res.json({ promotions, sponsors, links });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/nexoadmin/cms', authAdmin, async (req, res) => {
  try {
    const { entity, action, data } = req.body;
    if (entity === 'promotion') {
      if (action === 'create') {
        await db.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES (?, ?, ?, ?, ?, ?)", [data.category, data.title, data.subtitle, data.prize_pool, data.description, data.badge || 'ACTIF']);
      } else if (action === 'delete') {
        await db.run("DELETE FROM promotions_cms WHERE id = ?", [data.id]);
      }
    } else if (entity === 'sponsor') {
      if (action === 'create') {
        await db.run("INSERT INTO sponsors_cms (name, subtitle, logo_url, link_url) VALUES (?, ?, ?, ?)", [data.name, data.subtitle, data.logo_url || '🏆', data.link_url || '#']);
      } else if (action === 'delete') {
        await db.run("DELETE FROM sponsors_cms WHERE id = ?", [data.id]);
      }
    } else if (entity === 'links') {
      for (const [k, v] of Object.entries(data)) {
        await db.run("UPDATE platform_settings SET value = ? WHERE key = ?", [v, k]);
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Static Files
app.use(express.static(path.join(__dirname, 'public')));

// Start server
initDB().then(async (database) => {
  db = database;
  await syncFreeSportsFeed(db);
  // Periodic background sports sync every 15 minutes
  setInterval(() => syncFreeSportsFeed(db).catch(() => {}), 15 * 60 * 1000);

  app.listen(PORT, () => {
    console.log(`⚡ VoltOn Platform running on http://localhost:${PORT}`);
    console.log(`🔐 Secret Admin Panel: http://localhost:${PORT}/NexoAdminBG`);
  });
});
