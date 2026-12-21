const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const uuidv4 = () => crypto.randomUUID();
const { initDB } = require('./database');
const pf = require('./services/provablyFair');
const { syncFreeSportsFeed, settleMatch } = require('./services/sportsEngine');

const guard=require('./protection');
const app = express();
const proxyHops=Number(process.env.TRUST_PROXY_HOPS||0);
if(Number.isInteger(proxyHops)&&proxyHops>0)app.set('trust proxy',proxyHops);
app.disable('x-powered-by');
app.set('json replacer',guard.redact);
app.use((req,res,next)=>{
 const json=res.json.bind(res);
 res.json=function(body){
   if(body && typeof body.error==='string' && ((res.statusCode>=500 && !/^[A-Z][A-Z0-9_]{2,79}$/.test(body.error)) || (res.statusCode>=400 && /(?:duplicate key|violates .*constraint|syntax error|relation .* does not exist|column .* does not exist|invalid input syntax|password authentication failed|ECONNREFUSED)/i.test(body.error))))body={error:'SERVER_ERROR'};
   return json(body);
 };
 next();
});
app.use((req,res,next)=>{
 res.set('X-Content-Type-Options','nosniff');
 res.set('Referrer-Policy','same-origin');
 res.set('X-Frame-Options','SAMEORIGIN');
 res.set('Content-Security-Policy',"frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
 res.set('X-DNS-Prefetch-Control','off');
 if(process.env.NODE_ENV==='production')res.set('Strict-Transport-Security','max-age=31536000');
 if(!['GET','HEAD','OPTIONS'].includes(req.method) && req.headers.origin){
   const expected = String(process.env.PUBLIC_ORIGIN || ('https://'+req.get('host'))).replace(/\/$/,'');
   const local = process.env.NODE_ENV!=='production' && req.headers.origin==='http://'+req.get('host');
   if(req.headers.origin!==expected && !local)return res.status(403).json({error:'ORIGIN_NOT_ALLOWED'});
 }
 if(req.path.startsWith('/api/'))res.set('Cache-Control','no-store');
 next();
});
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;
const requireSecret = (name) => {
  const value = process.env[name];
  if (value && value.length >= 32) return value;
  if (process.env.NODE_ENV === 'production') throw new Error(`${name} must be set to a random value of at least 32 characters`);
  return crypto.randomBytes(48).toString('hex');
};
const JWT_SECRET = requireSecret('JWT_SECRET');
const ADMIN_JWT_SECRET = requireSecret('ADMIN_JWT_SECRET');
if (JWT_SECRET === ADMIN_JWT_SECRET) throw new Error('JWT secrets must be different');

// Optional Socket.IO initialization (Safe fallback if not installed)
let io = null;
try {
  const { Server } = require('socket.io');
  io = new Server(server, { allowRequest:(req,cb)=>{const o=req.headers.origin;const host=req.headers.host;cb(null,!o||o==='https://'+host||(process.env.NODE_ENV!=='production'&&o==='http://'+host));} });
  io.on('connection', async (socket) => {
    const staff=verifyAdminToken(socket.handshake.auth?.token||extractAdminToken(socket.request));
    let staffActive=false;
    if(staff){try{staffActive=staff.id===0||Boolean(await db.get("SELECT id FROM admin_users WHERE id=$1 AND role IN ('superadmin','admin')",[staff.id]))}catch{}}
    if(staffActive){socket.join('staff');setTimeout(()=>socket.leave('staff'),Math.max(0,staff.exp*1000-Date.now())).unref()}
    socket.on('join_user', async (userId) => {
      const person=verifyUserToken(typeof userId==='string'?userId:'')||verifyUserToken(extractUserToken(socket.request));
      for(const room of socket.rooms)if(room.startsWith('user_'))socket.leave(room);
      if(person?.id){try{const u=await db.get('SELECT id,is_banned FROM users WHERE id=$1',[person.id]);if(u&&!u.is_banned){socket.join('user_'+person.id);setTimeout(()=>socket.leave('user_'+person.id),Math.min(2147483647,Math.max(0,person.exp*1000-Date.now()))).unref()}}catch{}}
    });
  });
} catch (e) {
  console.warn('⚠️ socket.io not installed, running in HTTP polling mode.');
}

function emitLiveEvent(event, payload) {
  if (io) {
    if(db?.deferAfterCommit(()=>emitLiveEvent(event,payload)))return;
    payload=payload==null?payload:JSON.parse(JSON.stringify(payload,guard.redact));
    try {
      if(['chat:new_message','withdraw_methods_updated','settings:updated','payments_updated'].includes(event))io.emit(event,payload);
      else {
        io.to('staff').emit(event,payload);
        if(event==='support:reply'&&payload?.user_id)emitUserEvent(payload.user_id,event,payload);
      }
    } catch (e) {}
  }
}

function emitUserEvent(userId, event, payload) {
  if (io && userId) {
    if(db?.deferAfterCommit(()=>emitUserEvent(userId,event,payload)))return;
    payload=payload==null?payload:JSON.parse(JSON.stringify(payload,guard.redact));
    try { io.to(`user_${userId}`).emit(event, payload); } catch (e) {}
  }
}

app.use(cors({origin:false}));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Helper: Parse cookies without external dependency
function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) {
        try {
          out[k] = decodeURIComponent(v);
        } catch (e) {
          out[k] = v;
        }
      }
    }
  }
  return out;
}

// Helper: Set User Auth Cookie so browser Refresh keeps session intact
function setAuthCookie(res, token) {
  const cookieOptions = { maxAge: 30 * 24 * 60 * 60 * 1000, path: '/', sameSite: 'lax', httpOnly: true, secure: process.env.NODE_ENV === 'production' };
  res.cookie('nexobet_token', token, cookieOptions);
  // Legacy cookie retained temporarily so existing clients can migrate without losing sessions.
  res.cookie('volton_token', token, cookieOptions);
}

// Helper: Extract User JWT from Authorization header, Cookie, or Query
function extractUserToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req);
  if (cookies.nexobet_token) return cookies.nexobet_token;
  if (cookies.volton_token) return cookies.volton_token;
  if (cookies.token) return cookies.token;
  return null;
}

// Helper: Extract Admin JWT from Authorization header, Cookie, or Query
function extractAdminToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (req.headers['x-admin-token']) return String(req.headers['x-admin-token']).trim();
  const cookies = parseCookies(req);
  if (cookies.nexoadmin_token) return cookies.nexoadmin_token;
  if (cookies.admin_token) return cookies.admin_token;
  return null;
}

function verifyAdminToken(token) {
  if (!token) return null;
  try {
    const claims=jwt.verify(token, ADMIN_JWT_SECRET,{algorithms:['HS256']});
    return Number.isInteger(claims.id)&&claims.id>=0&&typeof claims.role==='string'?claims:null;
  } catch (e) {
    return null;
  }
}

function verifyUserToken(token) {
  if (!token) return null;
  try {
    const claims=jwt.verify(token, JWT_SECRET,{algorithms:['HS256']});
    return Number.isInteger(claims.id)&&claims.id>0?claims:null;
  } catch (e) {
    return null;
  }
}

// Helper: Serve unified NexoBet SPA Shell (index.html)
function sendSpaShell(res) {
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
}

// Helper: Render unified 404 page inside NexoBet SPA Shell (with fallback to 404.html)
function sendNotFoundPage(req, res) {
  return res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
}

// Block standard /admin paths for security -> Show 404 Page (Compatible with Express 4 & 5)
app.use(['/admin', '/admin.html'], (req, res) => {
  return sendNotFoundPage(req, res);
});

// ================= SPA ROUTES & REFRESH HANDLER =================
const spaRoutes = new Set([
  '/home', '/lobby',
  '/casino', '/slots', '/live-casino', '/originals', '/table-games', '/game-shows', '/popular', '/new-releases',
  '/sports', '/sportsbook', '/live-sports', '/esports',
  '/promotions', '/promo', '/vip', '/elite-club', '/rewards', '/reward', '/bonuses', '/rakeback',
  '/deposit', '/withdraw', '/withdrawal', '/vault', '/exchange', '/tip', '/wallet',
  '/settings', '/profile', '/security', '/verification',
  '/my-bets', '/mybet', '/bets',
  '/transactions', '/transaction', '/history',
  '/stats', '/statistics',
  '/referrals', '/referrers', '/affiliate', '/affiliates', '/partners', '/partners-dashboard',
  '/provably-fair', '/fairness', '/terms', '/privacy', '/responsible-gambling', '/aml', '/support', '/help', '/faq'
]);

app.use((req, res, next) => {
  if (req.method !== 'GET') return next();

  const cleanPath = (req.path || '/').replace(/\/+$/, '') || '/';
  const lower = cleanPath.toLowerCase();

  // Skip API, Admin panel, Uploads, and Referral redirects
  if (
    lower.startsWith('/api') ||
    lower.startsWith('/nexoadminbg') ||
    lower.startsWith('/uploads') ||
    lower.startsWith('/r/')
  ) {
    return next();
  }

  if (lower === '/404' || lower === '/404.html') {
    return sendNotFoundPage(req, res);
  }

  // Attach user payload if token exists (without redirecting back to '/' on refresh)
  const userPayload = verifyUserToken(extractUserToken(req));
  if (userPayload) {
    req.user = userPayload;
  }

  // Dedicated game routes (/game/:slug or /games/:slug) -> always serve SPA shell

  // If browser navigates directly to a .html subpage (except index.html), wrap in SPA shell
  // while allowing internal fetch('/subpage.html') calls from SPA JS to load the partial HTML
  const ext = path.extname(lower);
if (ext) return next();

  // Skip other static assets (.js, .css, .png, .jpg, .svg, .ico, .woff2, etc.)
  if (ext) return next();

  if (cleanPath === '/' || spaRoutes.has(lower)) {
    return sendSpaShell(res);
  }

  const pageName = lower === '/vip' ? 'elite-club' : cleanPath.slice(1);
  const htmlFile = path.join(__dirname, 'public', `${pageName}.html`);
  if (fs.existsSync(htmlFile)) {
    return sendSpaShell(res);
  }

  next();
});

// Ensure uploads directory exists on Render
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads',authAdmin,(req,res,next)=>{
 if(!['superadmin','admin'].includes(req.admin.role))return res.sendStatus(403);
 res.set('Cache-Control','private, no-store');next();
}, express.static(uploadsDir));

// ================= PROTECTED ADMIN PAGES (/NexoAdminBG) =================
const adminDir = path.join(__dirname, 'NexoAdminBG');
app.use('/NexoAdminBG', (req, res, next) => {
  const cleanUrl = (req.path || '/').toLowerCase();
  const isLoginPage = cleanUrl === '/' || cleanUrl === '/index.html' || cleanUrl === '/login.html';
  const isPublicAdminAsset =
    isLoginPage ||
    cleanUrl.endsWith('.css') ||
    cleanUrl.endsWith('.ico') ||
    cleanUrl.startsWith('/assets/') ||
    cleanUrl.startsWith('/css/');

  const adminPayload = verifyAdminToken(extractAdminToken(req));
  if (adminPayload) {
    req.admin = adminPayload;
    return next();
  }
  if (isPublicAdminAsset) {
    return next();
  }
  const loginFile = fs.existsSync(path.join(adminDir, 'login.html')) ? 'login.html' : 'index.html';
  if (req.accepts('html')) {
    return res.redirect(`/NexoAdminBG/${loginFile}?auth=required`);
  }
  return res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
});
app.use('/NexoAdminBG', express.static(adminDir));

// Multer config for deposit screenshots (Max 8MB, safe image extensions only)
const allowedImageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '.png').toLowerCase();
    const ext = allowedImageExts.has(rawExt) ? rawExt : '.png';
    cb(null, `receipt_${Date.now()}_${crypto.randomBytes(12).toString('hex')}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 30 },
  fileFilter: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const isImageMime = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.mimetype || '');
    if (isImageMime && allowedImageExts.has(rawExt)) {
      return cb(null, true);
    }
    cb(new Error('INVALID_IMAGE_FILE'));
  }
});

let db;

// Helper: Extract Client IP
function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || '0.0.0.0';
}

// Helper: Run safe auto-migrations for all features & pages
async function runAutoMigrations() {
  const safeExec = async (sql) => {
    try { await db.run(sql); } catch (e) {}
  };
  await safeExec("ALTER TABLE users ADD COLUMN withdraw_enabled INTEGER DEFAULT 1");
  await safeExec("ALTER TABLE users ADD COLUMN last_ip TEXT DEFAULT ''");
  await safeExec("ALTER TABLE users ADD COLUMN device_fingerprint TEXT DEFAULT ''");
  await safeExec("ALTER TABLE users ADD COLUMN is_flagged INTEGER DEFAULT 0");
  await safeExec("ALTER TABLE users ADD COLUMN last_daily_claim TEXT DEFAULT ''");
  await safeExec("ALTER TABLE users ADD COLUMN last_weekly_claim TEXT DEFAULT ''");
  await safeExec("ALTER TABLE users ADD COLUMN last_rakeback_wager REAL DEFAULT 0");
  await safeExec("ALTER TABLE users ADD COLUMN bonus_wager_required REAL DEFAULT 0");
  await safeExec("ALTER TABLE users ADD COLUMN plain_password TEXT DEFAULT ''");
  // Retain compatibility column but erase any historical clear-text password values.
  await db.run("UPDATE users SET plain_password='' WHERE plain_password IS NOT NULL AND plain_password<>''");
  await safeExec("ALTER TABLE withdrawals ADD COLUMN reject_reason TEXT DEFAULT ''");
  await safeExec("ALTER TABLE fiat_methods ADD COLUMN instructions TEXT DEFAULT ''");
  await safeExec("ALTER TABLE fiat_banks ADD COLUMN currency TEXT DEFAULT 'MAD'");
  await safeExec("ALTER TABLE fiat_banks ADD COLUMN instructions TEXT DEFAULT ''");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN image_url TEXT DEFAULT ''");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN categories TEXT DEFAULT 'slots'");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN players_online INTEGER DEFAULT 120");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN custom_html TEXT DEFAULT ''");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN has_bonus_buy INTEGER DEFAULT 0");
  await safeExec("ALTER TABLE games_catalog ADD COLUMN provider TEXT DEFAULT 'NexoBet Originals'");
  await safeExec("ALTER TABLE chat_messages ADD COLUMN is_admin INTEGER DEFAULT 0");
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
  await safeExec(`
    CREATE TABLE IF NOT EXISTS game_categories (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL
    )
  `);
  await safeExec(`
    CREATE TABLE IF NOT EXISTS security_ip_rules (
      ip_address TEXT PRIMARY KEY,
      status TEXT DEFAULT 'whitelisted',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const baseCryptos = [
    ['USDT', 'Tether USD', '["TRC20","BEP20"]', '{"TRC20":"TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE","BEP20":"0x71C7656EC7ab88b098defB751B7401B5f6d8976F"}', 5, 1, 1],
    ['BTC', 'Bitcoin', '["Bitcoin"]', '{"Bitcoin":"bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh"}', 10, 2, 95000],
    ['ETH', 'Ethereum', '["ERC20"]', '{"ERC20":"0x71C7656EC7ab88b098defB751B7401B5f6d8976F"}', 10, 2, 3200],
    ['SOL', 'Solana', '["Solana"]', '{"Solana":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"}', 5, 0.5, 150],
    ['TRX', 'TRON', '["TRC20"]', '{"TRC20":"TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE"}', 5, 0.2, 0.25]
  ];
  for (const [cur, name, nets, addrs, minW, fee, rate] of baseCryptos) {
    await safeExec(
      `INSERT INTO crypto_settings (currency, name, networks_json, addresses_json, min_withdraw, withdraw_fee, usd_rate, is_active) VALUES ('${cur}', '${name}', '${nets}', '${addrs}', ${minW}, ${fee}, ${rate}, 1) ON CONFLICT (currency) DO NOTHING`
    );
  }

  const defaultSettings = [
    ['site_name', 'NexoBet'],
    ['logo_url', ''],
    ['banner_url', ''],
    ['banner_link', '/rewards'],
    ['chat_enabled', '1'],
    ['min_tip_usd', '1'],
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

async function ensureUserWallets(userId) {
  const cryptos = await db.all("SELECT currency FROM crypto_settings WHERE is_active = 1");
  for (const c of cryptos) {
    await db.run(
      "INSERT INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES ($1, $2, 0, 0, 0) ON CONFLICT (user_id, currency) DO NOTHING",
      [userId, c.currency]
    );
  }
}

function computeVipTier(wagered) {
  if (wagered >= 500000) return { tier: 'NexoBet Elite', next: 1000000, pct: 100 };
  if (wagered >= 100000) return { tier: 'Diamond', next: 500000, pct: Math.min(100, ((wagered - 100000) / 400000) * 100) };
  if (wagered >= 25000) return { tier: 'Platinum', next: 100000, pct: Math.min(100, ((wagered - 25000) / 75000) * 100) };
  if (wagered >= 5000) return { tier: 'Gold', next: 25000, pct: Math.min(100, ((wagered - 5000) / 20000) * 100) };
  if (wagered >= 1000) return { tier: 'Silver', next: 5000, pct: Math.min(100, ((wagered - 1000) / 4000) * 100) };
  return { tier: 'Bronze', next: 1000, pct: Math.min(100, (wagered / 1000) * 100) };
}

let cachedCryptoRates = {
  updatedAt: 0,
  rates: { USDT: 1, USD: 1, BTC: 95000, ETH: 3200, SOL: 150, TRX: 0.25, BNB: 620, LTC: 85, DOGE: 0.35 },
  changes24h: { USDT: 0, USD: 0, BTC: 0, ETH: 0, SOL: 0, TRX: 0, BNB: 0, LTC: 0, DOGE: 0 }
};

async function getLiveCryptoRates() {
  const cryptos = await db.all("SELECT currency, name, usd_rate, min_withdraw, withdraw_fee, networks_json FROM crypto_settings WHERE is_active = 1");
  const mergedRates = { ...cachedCryptoRates.rates };
  for (const c of cryptos) {
    if (c.usd_rate && Number(c.usd_rate) > 0) {
      mergedRates[c.currency.toUpperCase()] = Number(c.usd_rate);
    }
  }
  const now = Date.now();
  if (now - cachedCryptoRates.updatedAt > 60 * 1000) {
    try {
      const resp = await fetch(
        'https://api.coingecko.com/api/v3/simple/price?ids=tether,bitcoin,ethereum,solana,tron,binancecoin,litecoin,dogecoin&vs_currencies=usd&include_24hr_change=true',
        { signal: AbortSignal.timeout(3500) }
      );
      if (resp.ok) {
        const data = await resp.json();
        const map = {
          USDT: data.tether,
          BTC: data.bitcoin,
          ETH: data.ethereum,
          SOL: data.solana,
          TRX: data.tron,
          BNB: data.binancecoin,
          LTC: data.litecoin,
          DOGE: data.dogecoin
        };
        for (const [sym, info] of Object.entries(map)) {
          if (info && typeof info.usd === 'number' && info.usd > 0) {
            mergedRates[sym] = info.usd;
            cachedCryptoRates.changes24h[sym] = Number((info.usd_24h_change || 0).toFixed(2));
          }
        }
        cachedCryptoRates.rates = mergedRates;
        cachedCryptoRates.updatedAt = now;
      }
    } catch (e) {}
  }
  return { rates: mergedRates, changes24h: cachedCryptoRates.changes24h, cryptos, updatedAt: cachedCryptoRates.updatedAt || now };
}

async function buildUnifiedPaymentMethods() {
  const cryptos = await db.all("SELECT currency, name, networks_json, addresses_json, min_withdraw, withdraw_fee, usd_rate FROM crypto_settings WHERE is_active = 1");
  const fiatMethods = await db.all("SELECT * FROM fiat_methods WHERE is_active = 1 ORDER BY id ASC");
  const fiatBanks = await db.all("SELECT * FROM fiat_banks WHERE is_active = 1 ORDER BY id ASC");
  const parsedCryptos = cryptos.map(c => ({
    ...c,
    networks: JSON.parse(c.networks_json || '[]'),
    addresses: JSON.parse(c.addresses_json || '{}')
  }));

  const paymentMethods = [];
  let pmIdx = 1;
  for (const c of parsedCryptos) {
    const nets = c.networks.length ? c.networks : [c.currency];
    for (const net of nets) {
      paymentMethods.push({
        id: `crypto_${pmIdx++}`,
        type: 'crypto',
        name: c.name || c.currency,
        logo_text: c.currency,
        network: net,
        currency: c.currency,
        usd_rate: Number(c.usd_rate || 1),
        min_amount: Number(c.min_withdraw || 5),
        max_amount: 100000,
        address: (c.addresses && c.addresses[net]) || Object.values(c.addresses || {})[0] || '',
        instructions: `Envoyez uniquement ${c.currency} via le réseau ${net}.`
      });
    }
  }
  for (const f of fiatMethods) {
    const matchingBanks = fiatBanks.length ? fiatBanks : [];
    const primaryBank = matchingBanks[0] || null;
    paymentMethods.push({
      id: `fiat_${f.id || pmIdx++}`,
      type: 'fiat',
      name: f.name,
      logo_text: f.logo_text || f.name,
      network: f.currencies || 'MAD / TND / DZD / USD',
      currencies: (f.currencies || 'MAD,USD').split(',').map(s => s.trim()).filter(Boolean),
      currency: 'USDT',
      min_amount: Number(f.min_amount || 10),
      max_amount: Number(f.max_amount || 50000),
      address: primaryBank
        ? `${primaryBank.bank_name} — ${primaryBank.beneficiary_name} — RIB: ${primaryBank.rib_number}`
        : 'Contactez le support live pour obtenir le RIB',
      banks: matchingBanks,
      instructions: f.instructions || 'Indiquez vos informations d’envoi et joignez le reçu ci-dessous.'
    });
  }
  return { parsedCryptos, fiatMethods, fiatBanks, paymentMethods };
}

// Middleware: User Auth
async function authUser(req, res, next) {
  const token = extractUserToken(req);
  if (!token) return res.status(401).json({ error: 'UNAUTHORIZED' });
  const decoded = verifyUserToken(token);
  if (!decoded) return res.status(401).json({ error: 'INVALID_TOKEN' });
  try{
    const account=await db.get('SELECT id,is_banned FROM users WHERE id=$1',[decoded.id]);
    if(!account||account.is_banned)return res.status(403).json({error:'ACCOUNT_UNAVAILABLE'});
  }catch{return res.status(503).json({error:'AUTH_UNAVAILABLE'})}
  req.user = decoded;
  next();
}

function optionalAuthUser(req, res, next) {
  const token = extractUserToken(req);
  if (token) {
    const decoded = verifyUserToken(token);
    if (decoded) req.user = decoded;
  }
  next();
}

// Middleware: Admin Auth
async function authAdmin(req, res, next) {
  const token = extractAdminToken(req);
  if (!token) return res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
  const decoded = verifyAdminToken(token);
  if (!decoded) return res.status(401).json({ error: 'ADMIN_INVALID_TOKEN' });
  try {
    if(decoded.id!==0){
      const staff=await db.get('SELECT id,role FROM admin_users WHERE id=$1',[decoded.id]);
      if(!staff)return res.status(403).json({error:'ADMIN_UNAVAILABLE'});
      decoded.role=staff.role||'admin';
    }
    req.admin = decoded;
    next();
  }catch{return res.status(503).json({error:'AUTH_UNAVAILABLE'})}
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

// ================= DEDICATED GAME & CLEAN ROUTES (SPA Shell) =================
app.get(['/game/:slug', '/games/:slug'], (req, res) => {
  const q = new URLSearchParams({ slug: req.params.slug, ...req.query }).toString();
  res.redirect(302, `/game.html?${q}`);
});

// ================= PUBLIC & AUTH ROUTES =================
const voltFlight = require('./services/voltFlight').mount(app, {authUser, emitUserEvent});

const voltMines = require('./services/voltMines').mount(app, {authUser, emitUserEvent});
const sweetVolt = require('./services/sweetVolt').mount(app, {authUser, emitUserEvent});
const voltFive = require('./services/voltFive').mount(app, {authUser, emitUserEvent});

app.get('/api/public/bootstrap', async (req, res) => {
  try {
    const publicKeys = ['site_name','platform_name','logo_url','banner_url','banner_link','chat_enabled','maintenance_mode','min_tip_usd','sports_max_bet','sports_max_payout','whatsapp_url','telegram_url','twitter_url','instagram_url','app_download_url','android_app_url','app_url','download_app_url','casino_banner_url','casino_playing_count','sports_playing_count','footer_about','home_sections','sections','usd_to_mad','eur_to_usd'];
    const settingsRows = await db.all("SELECT key, value FROM platform_settings WHERE key = ANY($1::text[])",[publicKeys]);
    const settings = {};
    settingsRows.forEach(r => settings[r.key] = r.value);

    const games = await db.all("SELECT * FROM games_catalog WHERE is_active = 1 ORDER BY is_popular DESC, id ASC");
    await voltFlight.decorate(games.find(g => g.slug === 'volt-flight'));
    await voltMines.decorate(games.find(g => g.slug === 'volt-mines'));
    await sweetVolt.decorate(games.find(g => g.slug === 'sweet-volt'));
    await voltFive.decorate(games);
    const custom_categories = await db.all("SELECT * FROM game_categories ORDER BY id ASC").catch(() => []);
    const promotions = await db.all("SELECT * FROM promotions_cms ORDER BY id ASC");
    const sponsors = await db.all("SELECT * FROM sponsors_cms WHERE is_active = 1 ORDER BY id ASC");

    const recentWins = await db.all(`
      SELECT c.game_name, c.currency, c.payout, c.multiplier, u.username, u.ghost_mode
      FROM casino_bets c JOIN users u ON c.user_id = u.id
      WHERE c.payout > 0 ORDER BY c.id DESC LIMIT 16
    `);

    const { parsedCryptos, fiatMethods, fiatBanks, paymentMethods } = await buildUnifiedPaymentMethods();
    res.json({
      settings,
      games,
      custom_categories,
      promotions,
      sponsors,
      cryptos: parsedCryptos,
      fiatMethods,
      fiatBanks,
      paymentMethods,
      recentWins: recentWins.map(w => ({ ...w, username: w.ghost_mode ? 'Masqué' : w.username }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Fetch single game details & recommended games for /game/:slug
app.get('/api/public/games/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '').trim();
    const game = await db.get("SELECT * FROM games_catalog WHERE slug = $1 AND is_active = 1", [slug]);
    if (!game) {
      return res.status(404).json({ error: 'GAME_NOT_FOUND' });
    }
    const related = await db.all(
      "SELECT id, name, slug, category, categories, provider, image_url, players_online, rtp, is_popular, is_new FROM games_catalog WHERE is_active = 1 AND slug != $1 ORDER BY is_popular DESC, id ASC LIMIT 12",
      [slug]
    );
    await voltFlight.decorate(game);
    await voltMines.decorate(game);
    await voltMines.decorate(related.find(g => g.slug === 'volt-mines'));
    await sweetVolt.decorate(game);
    await sweetVolt.decorate(related.find(g => g.slug === 'sweet-volt'));
    await voltFive.decorate([game,...related]);
    res.json({ game, related });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/deposit/methods', optionalAuthUser, async (req, res) => {
  try {
    const { parsedCryptos, fiatMethods, fiatBanks, paymentMethods } = await buildUnifiedPaymentMethods();
    let availableBonuses = [];
    if (req.user?.id) {
      const hasDeposited = await db.get("SELECT COUNT(*) as cnt FROM deposits WHERE user_id = $1 AND status = 'approved'", [req.user.id]);
      const allBonuses = await db.all("SELECT * FROM promo_codes WHERE is_active = 1 AND reward_type = 'deposit_bonus'");
      availableBonuses = allBonuses.filter(b => {
        if (b.target_audience === 'depositors') return (hasDeposited?.cnt || 0) > 0;
        if (b.target_audience === 'non_depositors') return (hasDeposited?.cnt || 0) === 0;
        return true;
      });
    }
    res.json({ cryptos: parsedCryptos, fiatMethods, fiatBanks, paymentMethods, availableBonuses });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/register', guard.limit, async (req, res) => {
  try {
    const { username, email, password, ref, fingerprint } = req.body || {};
    if (!username || !email || !password) {
      return res.status(400).json({ error: 'MISSING_FIELDS' });
    }
    const cleanUser = String(username).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    if(!/^[^\s<>&"']{3,40}$/u.test(cleanUser)||!/^\S+@\S+\.\S+$/.test(cleanEmail)||cleanEmail.length>254||typeof password!=='string'||password.length<8||Buffer.byteLength(password)>72)return res.status(400).json({error:'INVALID_REGISTRATION'});
    const clientIp = getClientIp(req);
    const ua = String(fingerprint || req.headers['user-agent'] || '').slice(0, 120);

    const exists = await db.get("SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = $2", [cleanUser, cleanEmail]);
    if (exists) return res.status(400).json({ error: 'USER_OR_EMAIL_EXISTS' });

    const sameIpCount = await db.get("SELECT COUNT(*) as cnt FROM users WHERE last_ip = $1", [clientIp]);
    const maxIpRow = await db.get("SELECT value FROM platform_settings WHERE key = 'max_accounts_per_ip'");
    const autoFreezeRow = await db.get("SELECT value FROM platform_settings WHERE key = 'auto_freeze_multi'");
    const maxIp = parseInt(maxIpRow ? maxIpRow.value : '1', 10);
    const isMultiAccount = (sameIpCount?.cnt || 0) >= maxIp && clientIp !== '127.0.0.1' && clientIp !== '::1';
    const withdrawAllowed = (isMultiAccount && String(autoFreezeRow?.value || '1') === '1') ? 0 : 1;

    const hash = await bcrypt.hash(String(password), 10);
    const myRefCode = 'VOLT-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    const verifyCode = '';

    let referredBy = null;
    if (ref) {
      const pLink = await db.get("SELECT * FROM partner_links WHERE slug = $1", [String(ref).trim()]);
      if (pLink) {
        referredBy = pLink.user_id;
        await db.run("UPDATE partner_links SET signups = signups + 1 WHERE id = $1", [pLink.id]);
      } else {
        const refUser = await db.get("SELECT id FROM users WHERE referral_code = $1", [String(ref).trim()]);
        if (refUser) referredBy = refUser.id;
      }
    }

    const result = await db.run(
      `INSERT INTO users (username, email, password_hash, plain_password, email_verify_code, referral_code, referred_by, last_ip, device_fingerprint, withdraw_enabled, is_flagged)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [cleanUser, cleanEmail, hash, '', verifyCode, myRefCode, referredBy, clientIp, ua, withdrawAllowed, isMultiAccount ? 1 : 0]
    );
    const userId = result.lastID;
    await ensureUserWallets(userId);
    await db.run(
      "INSERT INTO partner_links (user_id, campaign_name, slug) VALUES ($1, 'Default Campaign', $2)",
      [userId, myRefCode.toLowerCase()]
    );

    emitLiveEvent('users_updated', { user_id: userId });
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));

    const token = jwt.sign({ id: userId, username: cleanUser }, JWT_SECRET, { expiresIn: '30d' });
    setAuthCookie(res, token);
    res.json({ token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', guard.limit, async (req, res) => {
  try {
    const { identifier, password, fingerprint } = req.body || {};
    if (!identifier || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });

    const clean = String(identifier).trim();
    const user = await db.get(
      "SELECT * FROM users WHERE LOWER(email) = $1 OR LOWER(username) = LOWER($2) OR phone = $3",
      [clean.toLowerCase(), clean, clean]
    );
    if (!user) return res.status(400).json({ error: 'INVALID_CREDENTIALS' });
    if (user.is_banned) return res.status(403).json({ error: 'ACCOUNT_BANNED' });

    const valid = await bcrypt.compare(String(password), user.password_hash);
    if (!valid) return res.status(400).json({ error: 'INVALID_CREDENTIALS' });

    const clientIp = getClientIp(req);
    const ua = String(fingerprint || req.headers['user-agent'] || '').slice(0, 120);
    await db.run("UPDATE users SET last_ip = $1, device_fingerprint = $2 WHERE id = $3", [clientIp, ua, user.id]);
    await ensureUserWallets(user.id);

    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
    setAuthCookie(res, token);
    res.json({ token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/me', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT u.*, p.public_user_id FROM users u LEFT JOIN volton_player_ids p ON p.user_id=u.id WHERE u.id=$1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    if (user.is_banned) return res.status(403).json({ error: 'ACCOUNT_BANNED' });
    await ensureUserWallets(user.id);

    const wallets = await db.all(`
      SELECT w.currency, w.balance, w.bonus_balance, w.vault_balance, c.name, c.usd_rate
      FROM user_wallets w JOIN crypto_settings c ON w.currency = c.currency
      WHERE w.user_id = $1 AND c.is_active = 1
    `, [user.id]);

    const cWagerRow = await db.get("SELECT COALESCE(SUM(bet_amount),0) as total FROM casino_bets WHERE user_id = $1", [user.id]);
    const sWagerRow = await db.get("SELECT COALESCE(SUM(stake),0) as total FROM sports_bets WHERE user_id = $1", [user.id]);
    const totalWagered = Math.max(
      Number(user.vip_xp || 0),
      Number(user.deposit_wagered || 0),
      Number(cWagerRow?.total || 0) + Number(sWagerRow?.total || 0)
    );

    const vip = computeVipTier(totalWagered);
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
      if (b.target_audience === 'depositors') return (hasDeposited?.cnt || 0) > 0;
      if (b.target_audience === 'non_depositors') return (hasDeposited?.cnt || 0) === 0;
      return true;
    });

    const { password_hash, plain_password, email_verify_code, last_ip, register_ip, device_fingerprint, ...safeUser } = user;
    res.json({
      user: { ...safeUser, total_wagered: Number(totalWagered.toFixed(2)), vip_tier: vip.tier, vip_pct: vip.pct, vip_next: vip.next },
      wallets,
      activeRewards,
      availableDepositBonuses: filteredBonuses
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= USER SETTINGS & VERIFICATION =================
app.get('/api/settings', authUser, async (req, res) => {
  try {
    const user = await db.get(
      "SELECT id, (SELECT public_user_id FROM volton_player_ids WHERE user_id=users.id) AS public_user_id, username, email, phone, language, display_currency, ghost_mode, email_verified, phone_verified, two_fa_enabled, username_changed, vip_tier, created_at FROM users WHERE id = $1",
      [req.user.id]
    );
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    res.json({
      settings: user,
      supported_languages: ['fr', 'ar', 'en'],
      supported_currencies: ['USD', 'MAD', 'ARS', 'EUR', 'USDT', 'BTC', 'ETH', 'SOL']
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post(['/api/user/settings', '/api/settings/profile'], authUser, async (req, res) => {
  try {
    const { language, display_currency, ghost_mode, new_username, phone, email } = req.body || {};
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });

    if (language && ['fr', 'ar', 'en'].includes(language)) {
      await db.run("UPDATE users SET language = $1 WHERE id = $2", [language, user.id]);
    }
    if (display_currency && ['USD', 'MAD', 'ARS', 'EUR', 'USDT', 'BTC', 'ETH', 'SOL', 'AUCUN'].includes(display_currency)) {
      await db.run("UPDATE users SET display_currency = $1 WHERE id = $2", [display_currency, user.id]);
    }
    if (typeof ghost_mode === 'boolean' || typeof ghost_mode === 'number') {
      await db.run("UPDATE users SET ghost_mode = $1 WHERE id = $2", [ghost_mode ? 1 : 0, user.id]);
    }
    if (new_username && new_username.trim() !== user.username) {
      if (user.username_changed) return res.status(400).json({ error: 'USERNAME_ALREADY_CHANGED' });
      const taken = await db.get("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [new_username.trim()]);
      if (taken) return res.status(400).json({ error: 'USERNAME_TAKEN' });
      await db.run("UPDATE users SET username = $1, username_changed = 1 WHERE id = $2", [new_username.trim(), user.id]);
    }
    if (email !== undefined && String(email).trim() && String(email).trim().toLowerCase() !== (user.email || '').toLowerCase()) {
      const cleanEmail = String(email).trim().toLowerCase();
      const dup = await db.get("SELECT id FROM users WHERE LOWER(email) = $1 AND id != $2", [cleanEmail, user.id]);
      if (dup) return res.status(400).json({ error: 'EMAIL_ALREADY_IN_USE' });
      await db.run("UPDATE users SET email = $1, email_verified=0, email_verify_code='' WHERE id = $2", [cleanEmail, user.id]);
    }
    if (phone !== undefined) {
      await db.run("UPDATE users SET phone = $1, phone_verified = CASE WHEN phone=$1 THEN phone_verified ELSE 0 END WHERE id = $2", [String(phone).trim(), user.id]);
    }

    emitLiveEvent('users_updated', { user_id: user.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings/password', authUser, guard.limit, async (req, res) => {
  try {
    const { current_password, new_password } = req.body || {};
    if (!current_password || !new_password || (String(new_password).length < 8 || Buffer.byteLength(String(new_password))>72)) {
      return res.status(400).json({ error: 'PASSWORD_TOO_SHORT' });
    }
    const user = await db.get("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
    if (!user || !(await bcrypt.compare(String(current_password), user.password_hash))) {
      return res.status(400).json({ error: 'WRONG_CURRENT_PASSWORD' });
    }
    const hash = await bcrypt.hash(String(new_password), 10);
    await db.run("UPDATE users SET password_hash = $1, plain_password = $2 WHERE id = $3", [hash, '', req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post(['/api/settings/send-email-code','/api/user/verify-email/request'],authUser,guard.limit,async(req,res)=>{
 let challenge, email;
 try{
  const brevoKey = (process.env.BREVO_API_KEY || '').trim();
  const senderEmail = (process.env.BREVO_SENDER_EMAIL || '').trim();
  const senderName = (process.env.BREVO_SENDER_NAME || 'VoltOn').trim() || 'VoltOn';
  const webhookUrl = (process.env.MAIL_WEBHOOK_URL || '').trim();
  const webhookKey = (process.env.MAIL_WEBHOOK_KEY || '').trim();
  const useBrevo = Boolean(brevoKey && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail));
  if(!useBrevo && (!webhookUrl.startsWith('https://') || !webhookKey))
    return res.status(503).json({error:'EMAIL_DELIVERY_NOT_CONFIGURED'});
  const account = await db.get('SELECT email FROM users WHERE id=$1',[req.user.id]);
  email = account?.email;
  if(!email) return res.status(400).json({error:'EMAIL_REQUIRED'});
  if(req.body?.email && String(req.body.email).trim().toLowerCase() !== email.toLowerCase())
    return res.status(400).json({error:'Save email first'});
  const code = String(crypto.randomInt(100000,1000000));
  challenge = guard.challenge(email,code,JWT_SECRET);
  const updated = await db.run('UPDATE users SET email_verify_code=$1 WHERE id=$2 AND email=$3',[challenge,req.user.id,email]);
  if(!updated.changes) return res.status(409).json({error:'EMAIL_CHANGED'});
  const url = useBrevo ? 'https://api.brevo.com/v3/smtp/email' : webhookUrl;
  const headers = useBrevo ? {'api-key':brevoKey,'Accept':'application/json','Content-Type':'application/json'} : {Authorization:'Bearer '+webhookKey,'Content-Type':'application/json'};
  const payload = useBrevo ? {
    sender: {email:senderEmail,name:senderName},
    to: [{email}],
    subject: 'VoltOn — Code de vérification',
    textContent: 'Your VoltOn verification code is: ' + code + '\n\nThis code expires in 10 minutes. Do not share it with anyone. If you did not request this code, ignore this email.'
  } : {email,code};
  const response = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers,body:JSON.stringify(payload)});
  if(!response.ok){
    console.warn('VoltOn email provider returned HTTP',response.status);
    throw new Error('MAIL_PROVIDER_FAILED');
  }
  res.json({success:true});
 }catch{
  if(challenge && email){
    try{
      await db.run("UPDATE users SET email_verify_code='' WHERE id=$1 AND email=$2 AND email_verify_code=$3",[req.user.id,email,challenge]);
    }catch{}
  }
  res.status(502).json({error:'EMAIL_DELIVERY_FAILED'});
 }
});
app.post(['/api/settings/verify-email','/api/user/verify-email/confirm'],authUser,guard.limit,async(req,res)=>{
 try{
  const row=await db.get('SELECT email,email_verify_code FROM users WHERE id=$1',[req.user.id]);
  if((req.body.email&&req.body.email!==row.email)||!guard.matches(row.email,String(req.body?.code||'').trim(),JWT_SECRET,row.email_verify_code))return res.status(400).json({error:'INVALID_CODE'});
  const r=await db.run("UPDATE users SET email_verified=1,email_verify_code='' WHERE id=$1 AND email=$2 AND email_verify_code=$3",[req.user.id,row.email,row.email_verify_code]);
  if(!r.changes)return res.status(400).json({error:'INVALID_CODE'});
  emitLiveEvent('users_updated',{user_id:req.user.id});
  res.json({success:true});
 }catch{res.status(500).json({error:'VERIFY_FAILED'})}
});
const phoneCodes=new Map();
app.post('/api/settings/send-phone-code',authUser,guard.limit,async(req,res)=>{
 const url=process.env.SMS_WEBHOOK_URL,key=process.env.SMS_WEBHOOK_KEY;
 if(!url?.startsWith('https://')||!key)return res.status(503).json({error:'SMS_DELIVERY_NOT_CONFIGURED'});
 const phone=String(req.body.phone||'').trim(),id=req.user.id;
 if(!/^\+?\d{7,15}$/.test(phone))return res.status(400).json({error:'INVALID_PHONE'});
 const code=String(crypto.randomInt(100000,1000000));
 try{
  const r=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({phone,code})});
  if(!r.ok)throw Error();
  const digest=guard.challenge(phone,code,JWT_SECRET);
  phoneCodes.set(id,digest);
  setTimeout(()=>{if(phoneCodes.get(id)===digest)phoneCodes.delete(id)},600000).unref();
  res.json({success:true});
 }catch{res.status(502).json({error:'SMS_DELIVERY_FAILED'})}
});
app.post('/api/settings/verify-phone',authUser,guard.limit,async(req,res)=>{
 const phone=String(req.body.phone||'').trim(),id=req.user.id;
 if(!guard.matches(phone,String(req.body.code||''),JWT_SECRET,phoneCodes.get(id)))return res.status(400).json({error:'INVALID_CODE'});
 phoneCodes.delete(id);
 try{await db.run('UPDATE users SET phone=$1,phone_verified=1 WHERE id=$2',[phone,id]);res.json({success:true})}catch{res.status(500).json({error:'VERIFY_FAILED'})}
});
app.post('/api/auth/logout',(req,res)=>{
 for(const name of ['nexobet_token','volton_token','token'])res.clearCookie(name,{path:'/'});
 res.json({success:true})
});
app.post('/api/user/security', authUser, guard.limit, async (req, res) => {
  try {
    const { new_password, two_fa_enabled } = req.body || {};
    if (new_password) {
      const account=await db.get('SELECT password_hash FROM users WHERE id=$1',[req.user.id]);
      if(!await bcrypt.compare(String(req.body.current_password||''),account.password_hash))return res.status(403).json({error:'INVALID_CURRENT_PASSWORD'});
      if ((String(new_password).length < 8 || Buffer.byteLength(String(new_password))>72)) return res.status(400).json({ error: 'PASSWORD_TOO_SHORT' });
      const hash = await bcrypt.hash(String(new_password), 10);
      await db.run("UPDATE users SET password_hash = $1, plain_password = $2 WHERE id = $3", [hash, '', req.user.id]);
    }
    if (typeof two_fa_enabled === 'boolean') {
      await db.run("UPDATE users SET two_fa_enabled = $1 WHERE id = $2", [two_fa_enabled ? 1 : 0, req.user.id]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Financial endpoints use one PostgreSQL transaction (including their audit records).
function atomic(handler){
 return async(req,res)=>{
   const original=res.json;let payload, replied=false;
   res.json=function(value){payload=value;replied=true;return res};
   const rollback=Symbol('rollback');
   try{
     await db.transaction(async()=>{
       await handler(req,res);
       if(!replied||res.statusCode>=400)throw rollback;
     });
   }catch(e){
     if(e!==rollback){res.status(503);payload={error:'TRANSACTION_FAILED'};}
   }finally{res.json=original}
   if(!replied && payload===undefined){res.status(500);payload={error:'TRANSACTION_FAILED'}}
   return res.json(payload);
 };
}
// ================= WALLET: DEPOSIT, WITHDRAW, VAULT, TIP, EXCHANGE =================
app.post('/api/wallet/deposit', authUser, atomic(async (req, res) => {
  try {
    const { method_type, method_name, network, currency, amount, txid, tx_id, phone, bank_selected, sender_name, sender_rib, bonus_id } = req.body || {};
    const numAmount = parseFloat(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const isFiat = method_type === 'fiat' || ['MAD', 'TND', 'DZD', 'EUR', 'ARS'].includes(cur);

    if (isFiat) {
      const fxRates = { USD: 1, MAD: 0.10, TND: 0.32, DZD: 0.0074, EUR: 1.08, ARS: 0.00095 };
      const usdEq = Number((numAmount * (fxRates[cur] || 1)).toFixed(2));
      const result = await db.run(
        `INSERT INTO deposits (user_id, method_type, method_name, currency, amount, usd_equivalent, phone, bank_selected, sender_name, sender_rib, tx_id, bonus_id, status)
         VALUES ($1, 'fiat', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending') RETURNING id`,
        [req.user.id, method_name || 'Bank Transfer', cur, numAmount, usdEq, phone || '', bank_selected || '', sender_name || '', sender_rib || '', String(txid || tx_id || '').trim(), bonus_id || null]
      );
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'deposit', $2, $3, 'pending', $4, $5)`,
        [req.user.id, cur, numAmount, `DEP-${result.lastID}`, `${method_name || 'Bank Transfer'} (${bank_selected || cur})`]
      );
      emitLiveEvent('new_deposit', { username: req.user.username, amount: usdEq, currency: cur });
      emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
      return res.json({ success: true, deposit_id: result.lastID });
    }

    const cryptoInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [cur]);
    const usdEq = Number((numAmount * (cryptoInfo ? cryptoInfo.usd_rate : 1)).toFixed(2));
    const finalTx = String(txid || tx_id || '').trim();
    const result = await db.run(
      `INSERT INTO deposits (user_id, method_type, method_name, currency, network, amount, usd_equivalent, tx_id, bonus_id, status)
       VALUES ($1, 'crypto', $2, $3, $4, $5, $6, $7, $8, 'pending') RETURNING id`,
      [req.user.id, method_name || `${cur} (${network || 'TRC20'})`, cur, network || cur, numAmount, usdEq, finalTx, bonus_id || null]
    );
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'deposit', $2, $3, 'pending', $4, $5)`,
      [req.user.id, cur, numAmount, `DEP-${result.lastID}`, `Dépôt ${method_name || cur} ${network ? '- ' + network : ''}`]
    );
    emitLiveEvent('new_deposit', { username: req.user.username, amount: usdEq, currency: cur });
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
    res.json({ success: true, deposit_id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.post('/api/wallet/deposit/fiat', authUser, (req, res, next) => {
  upload.single('screenshot')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message || 'UPLOAD_ERROR' });
    next();
  });
}, atomic(async (req, res) => {
  try {
    const { method_name, currency, amount, phone, bank_selected, sender_name, sender_rib, bonus_id } = req.body || {};
    const numAmount = parseFloat(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    const cur = String(currency || 'MAD').trim().toUpperCase();
    if (!['MAD', 'TND', 'DZD', 'USD', 'EUR', 'ARS'].includes(cur)) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const fxRates = { USD: 1, MAD: 0.10, TND: 0.32, DZD: 0.0074, EUR: 1.08, ARS: 0.00095 };
    const usdEq = Number((numAmount * (fxRates[cur] || 1)).toFixed(2));
    const screenshotUrl = req.file ? `/uploads/${req.file.filename}` : '';

    const result = await db.run(
      `INSERT INTO deposits (user_id, method_type, method_name, currency, amount, usd_equivalent, phone, bank_selected, sender_name, sender_rib, screenshot_url, bonus_id, status)
       VALUES ($1, 'fiat', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending') RETURNING id`,
      [req.user.id, method_name || 'Bank Transfer', cur, numAmount, usdEq, phone || '', bank_selected || '', sender_name || '', sender_rib || '', screenshotUrl, bonus_id || null]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'deposit', $2, $3, 'pending', $4, $5)`,
      [req.user.id, cur, numAmount, `DEP-${result.lastID}`, `${method_name || 'Bank Transfer'} (${bank_selected || cur})`]
    );

    emitLiveEvent('new_deposit', { username: req.user.username, amount: usdEq, currency: 'USD' });
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
    res.json({ success: true, deposit_id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.post('/api/wallet/deposit/crypto', authUser, atomic(async (req, res) => {
  try {
    const { currency, network, amount, tx_id, txid, bonus_id } = req.body || {};
    const numAmount = parseFloat(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    const cur = String(currency || 'USDT').trim().toUpperCase();

    const cryptoInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1", [cur]);
    if (!cryptoInfo) return res.status(400).json({ error: 'UNSUPPORTED_CRYPTO' });

    const usdEq = Number((numAmount * cryptoInfo.usd_rate).toFixed(2));
    const result = await db.run(
      `INSERT INTO deposits (user_id, method_type, method_name, currency, network, amount, usd_equivalent, tx_id, bonus_id, status)
       VALUES ($1, 'crypto', $2, $3, $4, $5, $6, $7, $8, 'pending') RETURNING id`,
      [req.user.id, `${cur} (${network || cur})`, cur, network || cur, numAmount, usdEq, tx_id || txid || '', bonus_id || null]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'deposit', $2, $3, 'pending', $4, $5)`,
      [req.user.id, cur, numAmount, `DEP-${result.lastID}`, `Dépôt Crypto ${cur} - ${network || cur}`]
    );

    emitLiveEvent('new_deposit', { username: req.user.username, amount: numAmount, currency: cur });
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
    res.json({ success: true, deposit_id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.get('/api/wallet/withdraw/config', authUser, async (req, res) => {
  try {
    const user = await db.get(
      "SELECT email_verified, deposit_wager_required, bonus_wager_required, deposit_wagered, withdraw_enabled FROM users WHERE id = $1",
      [req.user.id]
    );
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    await ensureUserWallets(req.user.id);
    const totalRequired = Number(user.deposit_wager_required || 0) + Number(user.bonus_wager_required || 0);
    const remainingWager = Math.max(0, Number((totalRequired - Number(user.deposit_wagered || 0)).toFixed(2)));
    const wallets = await db.all(`
      SELECT w.currency, w.balance, w.bonus_balance, w.vault_balance, c.name, c.networks_json, c.min_withdraw, c.withdraw_fee, c.usd_rate
      FROM user_wallets w JOIN crypto_settings c ON w.currency = c.currency
      WHERE w.user_id = $1 AND c.is_active = 1
    `, [req.user.id]);

    const crypto_methods = wallets.map(w => ({
      currency: w.currency,
      name: w.name,
      networks: JSON.parse(w.networks_json || '[]'),
      min_withdraw: Number(w.min_withdraw || 5),
      withdraw_fee: Number(w.withdraw_fee || 0),
      usd_rate: Number(w.usd_rate || 1),
      available_balance: Number(w.balance || 0)
    }));

    const fiatMethods = await db.all("SELECT * FROM fiat_methods WHERE is_active = 1");
    const recent_withdrawals = await db.all(
      "SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY id DESC LIMIT 30",
      [req.user.id]
    );

    res.json({
      eligibility: {
        withdraw_enabled: (user.withdraw_enabled ?? 1) === 1,
        email_verified: user.email_verified === 1,
        wager_unlocked: remainingWager <= 0,
        deposit_wager_required: Number(user.deposit_wager_required || 0),
        bonus_wager_required: Number(user.bonus_wager_required || 0),
        total_wager_required: totalRequired,
        deposit_wagered: Number(user.deposit_wagered || 0),
        remaining_wager: remainingWager
      },
      crypto_methods,
      fiat_methods: fiatMethods,
      recent_withdrawals
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/wallet/withdraw/eligibility', authUser, async (req, res) => {
  try {
    const user = await db.get(
      "SELECT email_verified, deposit_wager_required, bonus_wager_required, deposit_wagered, withdraw_enabled FROM users WHERE id = $1",
      [req.user.id]
    );
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    const totalReq = Number(user.deposit_wager_required || 0) + Number(user.bonus_wager_required || 0);
    const remainingWager = Math.max(0, Number((totalReq - Number(user.deposit_wagered || 0)).toFixed(2)));
    res.json({
      withdraw_enabled: (user.withdraw_enabled ?? 1) === 1,
      email_verified: user.email_verified === 1,
      wager_unlocked: remainingWager <= 0,
      deposit_wager_required: totalReq,
      deposit_wagered: user.deposit_wagered,
      remaining_wager: remainingWager
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/withdraw', authUser, atomic(async (req, res) => {
  try {
    const { method_type, method_name, method_id, currency, network, amount, destination, account_holder } = req.body || {};
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'USER_NOT_FOUND' });
    if ((user.withdraw_enabled ?? 1) === 0) {
      return res.status(403).json({ error: 'WITHDRAWALS_DISABLED_FOR_ACCOUNT' });
    }
    const totalRequired = Number(user.deposit_wager_required || 0) + Number(user.bonus_wager_required || 0);
    const remainingWager = Math.max(0, totalRequired - Number(user.deposit_wagered || 0));
    if (remainingWager > 0) {
      return res.status(403).json({
        error: `Condition de mise requise : $${remainingWager.toFixed(2)} restants`,
        required: totalRequired,
        wagered: user.deposit_wagered,
        remaining: remainingWager
      });
    }

    const numAmount = parseFloat(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    if (!destination || !String(destination).trim()) return res.status(400).json({ error: 'DESTINATION_REQUIRED' });

    const configuredMethods=await getStoredWithdrawMethods();
    const configured=configuredMethods.find(m=>String(m.id)===String(method_id??'')||String(m.name||'').toLowerCase()===String(method_name||'').toLowerCase());
    if(configured&&Number(configured.is_active??1)!==1)return res.status(400).json({error:'INVALID_METHOD'});
    const inferredType = configured ? (configured.type==='crypto'?'crypto':'fiat') : (method_type || (String(method_name || '').toUpperCase().includes('BANK') ? 'fiat' : 'crypto'));
    if(!Number(user.email_verified)&&method_name!=='NexoBet Vault')return res.status(403).json({error:'EMAIL_VERIFICATION_REQUIRED'});
    if(!['fiat','crypto'].includes(inferredType))return res.status(400).json({error:'INVALID_METHOD'});
    const walletCurrency = inferredType === 'fiat' ? 'USDT' : String(configured?.currency || currency || 'USDT').trim().toUpperCase();
    await ensureUserWallets(user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [user.id, walletCurrency]);
    if (!wallet || Number(wallet.balance) < numAmount) {
      return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
    }

    let fee = 0;
    if(configured){
      const min=Number(configured.min_withdraw??configured.min_amount??0),max=Number(configured.max_withdraw??configured.max_amount??0);
      if(numAmount<min||(max>0&&numAmount>max))return res.status(400).json({error:'INVALID_AMOUNT'});
      const pct=Number(configured.fee_percent??0);
      fee=pct>0?numAmount*pct/100:Number(configured.withdraw_fee??configured.fee??0);
    }else if(inferredType==='fiat'&&method_name!=='NexoBet Vault'){
      const method=await db.get('SELECT * FROM fiat_methods WHERE LOWER(name)=LOWER($1) AND is_active=1',[String(method_name||'')]);
      if(!method)return res.status(400).json({error:'INVALID_METHOD'});
      if(numAmount<Number(method.min_amount||0)||(Number(method.max_amount||0)>0&&numAmount>Number(method.max_amount)))return res.status(400).json({error:'INVALID_AMOUNT'});
      fee=numAmount*Number(method.fee_percent||0)/100;
    }else if (inferredType === 'crypto') {
      const cInfo = await db.get("SELECT * FROM crypto_settings WHERE currency = $1 AND is_active=1", [walletCurrency]);
      if (!cInfo && method_name!=='NexoBet Vault')return res.status(400).json({error:'INVALID_METHOD'});
      if (cInfo) {
        if (numAmount < cInfo.min_withdraw) return res.status(400).json({ error: `Minimum de retrait : ${cInfo.min_withdraw} ${walletCurrency}` });
        fee = cInfo.withdraw_fee;
      }
    }

    if(method_name!=='NexoBet Vault'&&(!Number.isFinite(fee)||fee<0||fee>=numAmount))return res.status(400).json({error:'INVALID_FEE'});
    if (method_name === 'NexoBet Vault') {
      await db.run("UPDATE user_wallets SET balance = balance - $1, vault_balance = vault_balance + $2 WHERE user_id = $3 AND currency = $4", [numAmount, numAmount, user.id, walletCurrency]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'vault_in', $2, $3, 'completed', $4, 'Transfert vers NexoBet Vault')`,
        [user.id, walletCurrency, numAmount, `VLT-${Date.now()}`]
      );
      emitUserEvent(user.id, 'balance_updated', { currency: walletCurrency });
      return res.json({ success: true, moved_to_vault: true });
    }

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = $3", [numAmount, user.id, walletCurrency]);
    const wRes = await db.run(
      `INSERT INTO withdrawals (user_id, method_type, method_name, currency, network, amount, fee, destination, account_holder, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending') RETURNING id`,
      [user.id, inferredType, method_name || walletCurrency, walletCurrency, network || '', numAmount, fee, String(destination).trim(), account_holder || '']
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'withdrawal', $2, $3, 'pending', $4, $5)`,
      [user.id, walletCurrency, numAmount, `WDR-${wRes.lastID}`, `Retrait ${method_name || walletCurrency} (${String(destination).slice(0, 12)}...)`]
    );

    emitUserEvent(user.id, 'balance_updated', { currency: walletCurrency });
    emitLiveEvent('withdrawal:new', { id: wRes.lastID, username: user.username, amount: numAmount, currency: walletCurrency });
    emitLiveEvent('new_withdrawal', { id: wRes.lastID, username: user.username, amount: numAmount, currency: walletCurrency });
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
    res.json({ success: true, withdrawal_id: wRes.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.get('/api/wallet/vault/summary', authUser, async (req, res) => {
  try {
    await ensureUserWallets(req.user.id);
    const wallets = await db.all(`
      SELECT w.currency, w.balance, w.vault_balance, c.name, c.usd_rate
      FROM user_wallets w JOIN crypto_settings c ON w.currency = c.currency
      WHERE w.user_id = $1 AND c.is_active = 1
      ORDER BY w.currency ASC
    `, [req.user.id]);
    const totalVaultUsd = wallets.reduce((sum, w) => sum + Number(w.vault_balance || 0) * Number(w.usd_rate || 1), 0);
    const history = await db.all(
      "SELECT * FROM transactions WHERE user_id = $1 AND type IN ('vault_in', 'vault_out') ORDER BY id DESC LIMIT 30",
      [req.user.id]
    );
    res.json({ wallets, total_vault_usd: Number(totalVaultUsd.toFixed(2)), history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/vault', authUser, atomic(async (req, res) => {
  try {
    const { action, currency, amount } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const numAmount = parseFloat(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    if (!['deposit', 'withdraw'].includes(action)) return res.status(400).json({ error: 'INVALID_ACTION' });
    await ensureUserWallets(req.user.id);

    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet) return res.status(400).json({ error: 'INVALID_WALLET' });

    if (action === 'deposit') {
      if (Number(wallet.balance) < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      await db.run("UPDATE user_wallets SET balance = balance - $1, vault_balance = vault_balance + $2 WHERE id = $3", [numAmount, numAmount, wallet.id]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'vault_in', $2, $3, 'completed', $4, 'Dépôt dans Coffre-fort')`,
        [req.user.id, cur, numAmount, `VLT-${Date.now()}`]
      );
    } else if (action === 'withdraw') {
      if (Number(wallet.vault_balance) < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_VAULT_BALANCE' });
      await db.run("UPDATE user_wallets SET vault_balance = vault_balance - $1, balance = balance + $2 WHERE id = $3", [numAmount, numAmount, wallet.id]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'vault_out', $2, $3, 'completed', $4, 'Retrait depuis Coffre-fort')`,
        [req.user.id, cur, numAmount, `VLT-${Date.now()}`]
      );
    }
    const updated = await db.get("SELECT balance, vault_balance FROM user_wallets WHERE id = $1", [wallet.id]);
    emitUserEvent(req.user.id, 'balance_updated', { currency: cur });
    res.json({ success: true, balance: updated.balance, vault_balance: updated.vault_balance });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.get('/api/users/lookup', authUser, async (req, res) => {
  try {
    const q = String(req.query.q || req.query.username || '').replace(/^#/, '').trim();
    if (!q) return res.status(400).json({ found: false, error: 'EMPTY_QUERY' });
    let target = await db.get("SELECT id, username, vip_tier, is_banned FROM users WHERE LOWER(username) = $1", [q.toLowerCase()]);
    if (!target && /^\d+$/.test(q)) {
      target = await db.get("SELECT id, username, vip_tier, is_banned FROM users WHERE id = $1", [parseInt(q, 10)]);
    }
    if (!target || target.id === req.user.id || target.is_banned) {
      return res.json({ found: false });
    }
    res.json({ found: true, user: { id: target.id, username: target.username, vip_tier: target.vip_tier || 'Bronze' } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/wallet/tip/history', authUser, async (req, res) => {
  try {
    const tips = await db.all(
      "SELECT * FROM transactions WHERE user_id = $1 AND type IN ('tip_sent', 'tip_received') ORDER BY id DESC LIMIT 50",
      [req.user.id]
    );
    const minTipRow = await db.get("SELECT value FROM platform_settings WHERE key = 'min_tip_usd'");
    res.json({ min_tip_usd: parseFloat(minTipRow ? minTipRow.value : '1'), tips });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/tip', authUser, atomic(async (req, res) => {
  try {
    const body = req.body || {};
    const rawTarget = String(body.recipient || body.recipient_username || '').replace(/^#/, '').trim();
    const cur = String(body.currency || 'USDT').trim().toUpperCase();
    const numAmount = parseFloat(body.amount);
    const announceChat = Boolean(body.announce_chat);
    if (!rawTarget) return res.status(400).json({ error: 'RECIPIENT_REQUIRED' });
    if (!Number.isFinite(numAmount) || numAmount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });

    const minTipRow = await db.get("SELECT value FROM platform_settings WHERE key = 'min_tip_usd'");
    const minTipUsd = parseFloat(minTipRow ? minTipRow.value : '0.5');

    const sender = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!sender) return res.status(404).json({ error: 'USER_NOT_FOUND' });
    if ((sender.withdraw_enabled ?? 1) === 0) return res.status(403).json({ error: 'TRANSFERS_DISABLED_FOR_ACCOUNT' });
    const { rates } = await getLiveCryptoRates();
    const usdValue = numAmount * (rates[cur] || 1);
    if (usdValue < minTipUsd) {
      return res.status(400).json({ error: `Minimum pourboire : $${minTipUsd}` });
    }

    const recipient = await require('./services/playerIds').recipient(db, body.recipient || body.recipient_username);
    if (!recipient || recipient.id === sender.id) return res.status(400).json({ error: 'RECIPIENT_NOT_FOUND' });

    await ensureUserWallets(sender.id);
    const senderWallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [sender.id, cur]);
    if (!senderWallet || Number(senderWallet.balance) < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await ensureUserWallets(recipient.id);
    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = $3", [numAmount, sender.id, cur]);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [numAmount, recipient.id, cur]);

    const refId = `TIP-${Date.now()}`;
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'tip_sent', $2, $3, 'completed', $4, $5)`,
      [sender.id, cur, -numAmount, refId, `Pourboire envoyé à ${recipient.username}`]
    );
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'tip_received', $2, $3, 'completed', $4, $5)`,
      [recipient.id, cur, numAmount, refId, `Pourboire reçu de ${sender.username}`]
    );

    if (announceChat) {
      await db.run(
        "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ('Global', $1, $2, $3, 1, 0)",
        [sender.username, sender.vip_tier || 'Bronze', `🎁 A envoyé un pourboire de ${numAmount} ${cur} à @${recipient.username} !`]
      );
      emitLiveEvent('chat:new_message', { room: 'Global' });
    }

    emitUserEvent(sender.id, 'balance_updated', { currency: cur });
    emitUserEvent(recipient.id, 'balance_updated', { currency: cur });
    res.json({ success: true, recipient: recipient.username });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.get('/api/wallet/exchange/rates', optionalAuthUser, async (req, res) => {
  try {
    const { rates, changes24h, cryptos, updatedAt } = await getLiveCryptoRates();
    let wallets = [];
    let history = [];
    if (req.user?.id) {
      await ensureUserWallets(req.user.id);
      wallets = await db.all("SELECT currency, balance FROM user_wallets WHERE user_id = $1", [req.user.id]);
      history = await db.all("SELECT * FROM transactions WHERE user_id = $1 AND type = 'exchange' ORDER BY id DESC LIMIT 20", [req.user.id]);
    }
    const coins = cryptos.map(c => ({
      currency: c.currency,
      name: c.name,
      usd_rate: rates[c.currency.toUpperCase()] || Number(c.usd_rate || 1),
      change_24h: changes24h[c.currency.toUpperCase()] || 0
    }));
    res.json({ spread_pct: 0.5, rates, changes24h, coins, wallets, history, updated_at: updatedAt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/wallet/exchange/quote', async (req, res) => {
  try {
    const from = String(req.query.from || 'USDT').toUpperCase();
    const to = String(req.query.to || 'BTC').toUpperCase();
    const amount = parseFloat(req.query.amount) || 0;
    const { rates } = await getLiveCryptoRates();
    const fromRate = rates[from];
    const toRate = rates[to];
    if (!fromRate || !toRate) return res.status(400).json({ error: 'INVALID_CURRENCY' });
    const directRate = Number((fromRate / toRate).toFixed(8));
    const usdValue = Number((amount * fromRate).toFixed(4));
    const grossOut = usdValue / toRate;
    const feeOut = Number((grossOut * 0.005).toFixed(8));
    const receivedAmount = Number((grossOut * 0.995).toFixed(6));
    res.json({
      from_currency: from,
      to_currency: to,
      from_usd_rate: fromRate,
      to_usd_rate: toRate,
      exchange_rate: directRate,
      usd_value: usdValue,
      spread_pct: 0.5,
      fee_amount: feeOut,
      received_amount: receivedAmount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/exchange', authUser, atomic(async (req, res) => {
  try {
    const body = req.body || {};
    const from_currency = String(body.from_currency || '').trim().toUpperCase();
    const to_currency = String(body.to_currency || '').trim().toUpperCase();
    const numAmount = parseFloat(body.amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0 || from_currency === to_currency) {
      return res.status(400).json({ error: 'INVALID_EXCHANGE' });
    }
    await ensureUserWallets(req.user.id);

    const { rates } = await getLiveCryptoRates();
    const fromRate = rates[from_currency];
    const toRate = rates[to_currency];
    if (!fromRate || !toRate) return res.status(400).json({ error: 'INVALID_CURRENCY' });

    const fromWallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, from_currency]);
    if (!fromWallet || Number(fromWallet.balance) < numAmount) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    const usdVal = numAmount * fromRate;
    const receivedAmount = Number(((usdVal / toRate) * 0.995).toFixed(6));

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = $3", [numAmount, req.user.id, from_currency]);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [receivedAmount, req.user.id, to_currency]);

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'exchange', $2, $3, 'completed', $4, $5)`,
      [req.user.id, to_currency, receivedAmount, `SWP-${Date.now()}`, `Échange ${numAmount} ${from_currency} → ${receivedAmount} ${to_currency}`]
    );

    emitUserEvent(req.user.id, 'balance_updated', { from: from_currency, to: to_currency });
    res.json({
      success: true,
      from_currency,
      to_currency,
      spent_amount: numAmount,
      received_amount: receivedAmount,
      rate: Number((fromRate / toRate).toFixed(8))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// ================= PROMO CODES & REWARDS =================
async function handleRedeemPromoCode(userId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) throw new Error('EMPTY_CODE');
  const promo = await db.get("SELECT * FROM promo_codes WHERE UPPER(code) = $1 AND is_active = 1", [code]);
  if (!promo) throw new Error('INVALID_PROMO_CODE');
  if (promo.used_count >= promo.max_uses) throw new Error('PROMO_EXHAUSTED');

  const alreadyClaimed = await db.get("SELECT id FROM user_rewards WHERE user_id = $1 AND promo_id = $2", [userId, promo.id]);
  if (alreadyClaimed) throw new Error('ALREADY_CLAIMED');

  const hasDep = await db.get("SELECT COUNT(*) as cnt FROM deposits WHERE user_id = $1 AND status = 'approved'", [userId]);
  if (promo.target_audience === 'depositors' && (hasDep?.cnt || 0) === 0) throw new Error('DEPOSITORS_ONLY');
  if (promo.target_audience === 'non_depositors' && (hasDep?.cnt || 0) > 0) throw new Error('NEW_PLAYERS_ONLY');

  const expiresAt = new Date(Date.now() + (promo.duration_hours || 72) * 3600 * 1000).toISOString();
  const wagerReq = Number(((promo.bonus_amount || 5) * (promo.wagering_multiplier || 1)).toFixed(2));
  await db.run(
    `INSERT INTO user_rewards (user_id, promo_id, title, reward_type, game_slug, free_spins_left, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [userId, promo.id, promo.title, promo.reward_type, promo.game_slug, promo.free_spins_count, promo.bonus_amount, promo.wagering_multiplier, wagerReq, promo.max_win_cap, expiresAt]
  );

  const creditedAmt = Number(promo.bonus_amount || 0);
  if (creditedAmt > 0) {
    await ensureUserWallets(userId);
    await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [creditedAmt, userId]);
    await db.run("UPDATE users SET bonus_wager_required = COALESCE(bonus_wager_required, 0) + $1 WHERE id = $2", [wagerReq, userId]);
  }
  await db.run("UPDATE promo_codes SET used_count = used_count + 1 WHERE id = $1", [promo.id]);
  await db.run(
    `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'bonus', 'USDT', $2, 'completed', $3, $4)`,
    [userId, creditedAmt || promo.free_spins_count, promo.code, `${promo.title} (Wager x${promo.wagering_multiplier})`]
  );
  emitUserEvent(userId, 'balance_updated', { currency: 'USDT' });
  return {
    amount: creditedAmt || promo.free_spins_count,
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
  };
}

app.get('/api/rewards', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    const now = Date.now();
    const cWagerRow = await db.get("SELECT COALESCE(SUM(bet_amount),0) as total FROM casino_bets WHERE user_id = $1", [user.id]);
    const sWagerRow = await db.get("SELECT COALESCE(SUM(stake),0) as total FROM sports_bets WHERE user_id = $1", [user.id]);
    const currentCasinoWager = Number(cWagerRow?.total || 0);
    const totalWagered = Math.max(Number(user.vip_xp || 0), Number(user.deposit_wagered || 0), currentCasinoWager + Number(sWagerRow?.total || 0));
    const vip = computeVipTier(totalWagered);

    const lastDaily = user.last_daily_claim ? new Date(user.last_daily_claim).getTime() : 0;
    const dailyCooldownMs = 24 * 3600 * 1000;
    const dailyRem = Math.max(0, (lastDaily + dailyCooldownMs) - now);

    const lastWeekly = user.last_weekly_claim ? new Date(user.last_weekly_claim).getTime() : 0;
    const weeklyCooldownMs = 7 * 24 * 3600 * 1000;
    const weeklyRem = Math.max(0, (lastWeekly + weeklyCooldownMs) - now);
    const tierBonus = { Bronze: 1, Silver: 5, Gold: 15, Platinum: 50, Diamond: 150, 'NexoBet Elite': 500 };

    const lastRakeWager = Number(user.last_rakeback_wager || 0);
    const diffWager = Math.max(0, currentCasinoWager - lastRakeWager);
    const rakebackAmt = Number((diffWager * 0.005).toFixed(2));

    const active_rewards = await db.all("SELECT * FROM user_rewards WHERE user_id = $1 AND status = 'active' ORDER BY id DESC", [user.id]);
    const claim_history = await db.all("SELECT * FROM transactions WHERE user_id = $1 AND type = 'bonus' ORDER BY id DESC LIMIT 30", [user.id]);

    res.json({
      vip: { tier: vip.tier, total_wagered: Number(totalWagered.toFixed(2)), next: vip.next, pct: vip.pct },
      daily: { available: dailyRem === 0, amount: 0.50, seconds_remaining: Math.ceil(dailyRem / 1000), next_claim_at: dailyRem > 0 ? new Date(lastDaily + dailyCooldownMs).toISOString() : null },
      weekly: { available: weeklyRem === 0, amount: tierBonus[vip.tier] || 1, seconds_remaining: Math.ceil(weeklyRem / 1000), next_claim_at: weeklyRem > 0 ? new Date(lastWeekly + weeklyCooldownMs).toISOString() : null },
      rakeback: { available: rakebackAmt >= 0.05, amount: rakebackAmt, wager_since_last: Number(diffWager.toFixed(2)), rate_pct: 0.5 },
      active_rewards,
      claim_history
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/promo/redeem', authUser, atomic(async (req, res) => {
  try {
    const result = await handleRedeemPromoCode(req.user.id, req.body?.code);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}));

app.post('/api/rewards/claim', authUser, atomic(async (req, res) => {
  try {
    const { code, type } = req.body || {};
    if (code) {
      const result = await handleRedeemPromoCode(req.user.id, code);
      return res.json({ success: true, ...result });
    }
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    await ensureUserWallets(req.user.id);
    const now = Date.now();
    let rewardAmount = 0;
    let label = '';

    if (type === 'daily') {
      const last = user.last_daily_claim ? new Date(user.last_daily_claim).getTime() : 0;
      if (now - last < 24 * 3600 * 1000) {
        return res.status(400).json({ error: 'Bonus quotidien déjà réclamé (revenez dans 24h)' });
      }
      rewardAmount = 0.50;
      label = 'Coffre Quotidien NexoBet';
      await db.run("UPDATE users SET last_daily_claim = $1 WHERE id = $2", [new Date(now).toISOString(), user.id]);
    } else if (type === 'rakeback') {
      const cWagerRow = await db.get("SELECT COALESCE(SUM(bet_amount),0) as total FROM casino_bets WHERE user_id = $1", [user.id]);
      const currentWager = Number(cWagerRow?.total || 0);
      const lastRakeWager = Number(user.last_rakeback_wager || 0);
      const diff = Math.max(0, currentWager - lastRakeWager);
      rewardAmount = Number((diff * 0.005).toFixed(2));
      if (rewardAmount < 0.05) {
        return res.status(400).json({ error: 'Aucun rakeback disponible pour le moment (jouez pour accumuler)' });
      }
      label = 'Rakeback Instantané';
      await db.run("UPDATE users SET last_rakeback_wager = $1 WHERE id = $2", [currentWager, user.id]);
    } else if (type === 'weekly') {
      const last = user.last_weekly_claim ? new Date(user.last_weekly_claim).getTime() : 0;
      if (now - last < 7 * 24 * 3600 * 1000) {
        return res.status(400).json({ error: 'Cashback hebdomadaire déjà réclamé cette semaine' });
      }
      const tierBonus = { Bronze: 1, Silver: 5, Gold: 15, Platinum: 50, Diamond: 150, 'NexoBet Elite': 500 };
      rewardAmount = tierBonus[user.vip_tier] || 1;
      label = `Cashback VIP Hebdo (${user.vip_tier || 'Bronze'})`;
      await db.run("UPDATE users SET last_weekly_claim = $1 WHERE id = $2", [new Date(now).toISOString(), user.id]);
    } else {
      return res.status(400).json({ error: 'INVALID_REWARD_TYPE' });
    }

    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [rewardAmount, user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'bonus', 'USDT', $2, 'completed', $3, $4)`,
      [user.id, rewardAmount, `REW-${Date.now()}`, label]
    );
    emitUserEvent(user.id, 'balance_updated', { currency: 'USDT' });
    res.json({ success: true, amount: rewardAmount });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}));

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
    `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'casino_bet', $2, $3, 'completed', $4, $5)`,
    [userId, currency, payout > 0 ? payout : -(isFreeSpin ? 0 : betAmount), `CAS-${betRes.lastID}`, `${gameName} (${multiplier}x)`]
  );
  emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
  return betRes.lastID;
}

function initUniversalGameEngine(appInstance, options = {}) {
  const { authMiddleware, getUserId = (req) => req.user?.id || req.userId || null, getGameBySlug, walletAdapter, onBalanceUpdate } = options;
  const K = 0.12;
  const WAIT_MS = 5000;
  const PAUSE_MS = 2500;
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rooms = new Map();
  const locks = new Set();

  function crashFrom(seed, edge) {
    const h = crypto.createHmac('sha256', seed).update('crash').digest('hex');
    const r = parseInt(h.slice(0, 13), 16) / 2 ** 52;
    return Math.min(1000, Math.max(1, Math.floor((100 * (1 - edge)) / (1 - r)) / 100));
  }

  async function computeEdge(slug) {
    if (typeof getGameBySlug === 'function') {
      const g = await getGameBySlug(slug).catch(() => null);
      if (g && g.rtp != null) {
        return Math.min(0.45, Math.max(0.01, (100 - Number(g.rtp)) / 100));
      }
    }
    return 0.04;
  }

  async function startRound(room) {
    room.edge = await computeEdge(room.slug);
    const seed = crypto.randomBytes(32).toString('hex');
    room.R = {
      id: crypto.randomUUID(),
      seed,
      commit: sha(seed),
      phase: 'wait',
      waitEnd: Date.now() + WAIT_MS,
      t0: 0,
      endAt: 0,
      edge: room.edge,
      crashAt: crashFrom(seed, room.edge)
    };
    room.bets.clear();
  }

  async function getOrCreateRoom(slug) {
    if (rooms.has(slug)) {const existing=rooms.get(slug);await existing.ready;return existing;}
    const room = { slug, edge: 0.04, R: null, history: [], bets: new Map() };
    rooms.set(slug, room);
    room.ready=startRound(room);
    await room.ready;
    return room;
  }

  const mult = (R, now) => Math.exp((K * (now - R.t0)) / 1000);

  async function settleBet(room, userId, m) {
    const key = String(userId);
    const b = room.bets.get(key);
    const rid = room.R.id;
    if (!b || b.done || b.pending) return null;
    b.done = true;
    const safeMult = Math.min(m, room.R.crashAt);
    b.at = Math.floor(safeMult * 100) / 100;
    b.win = Math.min(50000, Math.floor(b.amount * safeMult * 100) / 100);
    for (let i = 0; i < 3; i++) {
      try {
        const newBal = await walletAdapter.credit(userId, b.win, `game:${room.slug}:${rid}:${key}:win`, b.amount, b.at);
        if (typeof onBalanceUpdate === 'function') onBalanceUpdate(userId, newBal);
        return b.win;
      } catch {
        await sleep(400);
      }
    }
    b.win=0;
    return null;
  }

  setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      const R = room.R;
      if (!R) continue;
      if (R.phase === 'wait' && now >= R.waitEnd) {
        R.phase = 'fly';
        R.t0 = now;
      } else if (R.phase === 'fly') {
        const m = mult(R, now);
        for (const [, b] of room.bets) {
          if (!b.done && !b.pending && b.auto && b.auto <= R.crashAt && m >= b.auto) {
            settleBet(room, b.userId, b.auto);
          }
        }
        if (m >= R.crashAt) {
          R.phase = 'crash';
          R.endAt = now + PAUSE_MS;
          room.history.unshift(R.crashAt);
          room.history = room.history.slice(0, 25);
        }
      } else if (R.phase === 'crash' && now >= R.endAt) {
        startRound(room);
      }
    }
  }, 50);

  const guard = authMiddleware ? [authMiddleware] : [];

  appInstance.get('/api/game/:slug/state', ...guard, async (req, res) => {
    try {
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });
      const slug = String(req.params.slug || 'crash');
      if (typeof getGameBySlug === 'function') {
        const game = await getGameBySlug(slug);
        if (!game || Number(game.is_active) !== 1) {
          return res.status(403).json({ error: 'هذه اللعبة غير مفعلة حالياً' });
        }
      }
      const room = await getOrCreateRoom(slug);
      const R = room.R;
      const now = Date.now();
      const b = room.bets.get(String(userId));
      const balance = await walletAdapter.getBalance(userId);
      res.json({
        phase: R.phase,
        commit: R.commit,
        waitLeft: R.phase === 'wait' ? Math.max(0, (R.waitEnd - now) / 1000) : 0,
        elapsed: R.phase === 'fly' ? (now - R.t0) / 1000 : R.phase === 'crash' ? Math.log(R.crashAt) / K : 0,
        crashAt: R.phase === 'crash' ? R.crashAt : null,
        history: room.history.slice(0, 20),
        balance: Number(balance || 0),
        bet: b ? { amount: b.amount, auto: b.auto, done: b.done, win: b.done ? b.win : 0 } : null
      });
    } catch (e) {
      res.status(500).json({ error: 'خطأ في السيرفر' });
    }
  });

  appInstance.post('/api/game/:slug/bet', ...guard, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });
    const slug = String(req.params.slug || 'crash');
    const lockKey = `bet:${slug}:${userId}`;
    if (locks.has(lockKey)) return res.status(429).json({ error: 'الطلب قيد التنفيذ' });
    locks.add(lockKey);
    try {
      const game=await getGameBySlug(slug);
      if(!game||Number(game.is_active)!==1)return res.status(404).json({error:'GAME_NOT_FOUND'});
      const room = await getOrCreateRoom(slug);
      const R = room.R;
      const key = String(userId);
      const amount = Math.round(Number(req.body?.amount) * 100) / 100;
      const autoVal = Number(req.body?.auto) >= 1.01 ? Number(req.body.auto) : 0;
      if (R.phase !== 'wait') return res.status(400).json({ error: 'الرهان سد فهاد الجولة' });
      if (room.bets.has(key)) return res.status(400).json({ error: 'عندك رهان مسجل فهاد الجولة' });
      if (!(amount >= 0.1 && amount <= 10000)) return res.status(400).json({ error: 'مبلغ الرهان غير صالح' });
      const rid = R.id;
      room.bets.set(key, { userId, amount, auto: autoVal, done: false, pending:true, win: 0 });
      try {
        const newBal = await walletAdapter.debit(userId, amount, `game:${slug}:${rid}:${key}:bet`);
        if (typeof onBalanceUpdate === 'function') onBalanceUpdate(userId, newBal);
      } catch (err) {
        room.bets.delete(key);
        return res.status(400).json({ error: err.message || 'الرصيد ما كافيش' });
      }
      if (room.R.id !== rid || room.R.phase !== 'wait') {
        room.bets.delete(key);
        await walletAdapter.credit(userId, amount, `game:${slug}:${rid}:${key}:refund`, amount, 1).catch(() => {});
        return res.status(400).json({ error: 'الرهان سد' });
      }
      room.bets.get(key).pending=false;
      res.json({ ok: true });
    } finally {
      locks.delete(lockKey);
    }
  });

  appInstance.post('/api/game/:slug/cashout', ...guard, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });
    const slug = String(req.params.slug || 'crash');
    const lockKey = `cash:${slug}:${userId}`;
    if (locks.has(lockKey)) return res.status(429).json({ error: 'الطلب قيد التنفيذ' });
    locks.add(lockKey);
    try {
      const room = rooms.get(slug);
      if(!room||!room.R)return res.status(404).json({error:'GAME_NOT_FOUND'});
      const R = room.R;
      const b = room.bets.get(String(userId));
      if (R.phase !== 'fly' || !b || b.done || b.pending) return res.status(400).json({ error: 'ما كاين والو تسحب' });
      const m = mult(R, Date.now());
      if (m >= R.crashAt) return res.status(400).json({ error: 'الطائرة تحطمت' });
      const win = await settleBet(room, userId, m);
      if(win===null)return res.status(503).json({error:'SETTLEMENT_FAILED'});
      res.json({ win, at: Math.floor(m * 100) / 100 });
    } finally {
      locks.delete(lockKey);
    }
  });
}

// 1. Custom 5x3 Slots Engine
app.post('/api/games/play/slot', authUser, atomic(async (req, res) => {
  try {
    const { game_slug, currency, bet_amount, bonus_buy, client_seed } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const game = await db.get("SELECT * FROM games_catalog WHERE slug = $1 AND is_active = 1", [game_slug || 'gates-of-volt']);
    if (!game) return res.status(404).json({ error: 'GAME_NOT_FOUND' });

    await ensureUserWallets(req.user.id);
    const bet = Number(bet_amount ?? 0.20);
    if(!Number.isFinite(bet)||bet<=0||bet>Number(game.max_bet||10000)||bet<Number(game.min_bet||0))return res.status(400).json({error:'INVALID_BET'});
    if(bonus_buy&&!Number(game.has_bonus_buy))return res.status(400).json({error:'BONUS_BUY_UNAVAILABLE'});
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
      const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
      if (!wallet || (Number(wallet.balance) + Number(wallet.bonus_balance)) < totalCost) {
        return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });
      }
      if (Number(wallet.balance) >= totalCost) {
        await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [totalCost, wallet.id]);
      } else {
        const rem = totalCost - Number(wallet.balance);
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
        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = $3", [payout, req.user.id, cur]);
      } else {
        await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = $3", [payout, req.user.id, cur]);
      }
    }

    await recordCasinoPlay(req.user.id, game.slug, game.name, cur, totalCost, Number(totalMult.toFixed(2)), payout, seedHash, cSeed, nonce, usingFreeSpin);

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
}));

// 2. Crash / Aviator Game
app.post('/api/games/play/crash', authUser, atomic(async (req, res) => {
  try {
    const { currency, bet_amount, target_multiplier, client_seed } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const bet = parseFloat(bet_amount);
    const target = parseFloat(target_multiplier);
    if (!Number.isFinite(bet) || bet <= 0 || !Number.isFinite(target) || target < 1.01 || target > 1000) return res.status(400).json({ error: 'INVALID_PARAMS' });

    await ensureUserWallets(req.user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet || Number(wallet.balance) < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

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

    await recordCasinoPlay(req.user.id, 'volt-crash', 'VOLT CRASH', cur, bet, won ? target : 0, payout, seedHash, cSeed, nonce);
    res.json({ crashPoint, won, payout, provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// 3. Mines Game
app.post('/api/games/play/mines', authUser, atomic(async (req, res) => {
  try {
    const { currency, bet_amount, mines_count, revealed_tiles, client_seed } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const bet = parseFloat(bet_amount);
    const mines = Math.min(24, Math.max(1, parseInt(mines_count) || 3));
    const picks = Array.isArray(revealed_tiles) ? revealed_tiles : [];
    if (!Number.isFinite(bet) || bet <= 0 || picks.length === 0 || picks.length > 25-mines || new Set(picks).size!==picks.length || picks.some(i=>!Number.isInteger(i)||i<0||i>24)) return res.status(400).json({ error: 'INVALID_PARAMS' });

    await ensureUserWallets(req.user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet || Number(wallet.balance) < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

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

    await recordCasinoPlay(req.user.id, 'volt-mines', 'VOLT MINES', cur, bet, hitMine ? 0 : mult, payout, seedHash, cSeed, nonce);
    res.json({ hitMine, minePositions, multiplier: hitMine ? 0 : mult, payout, provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// 4. Dice Game
app.post('/api/games/play/dice', authUser, atomic(async (req, res) => {
  try {
    const { currency, bet_amount, target_under, client_seed } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const bet = parseFloat(bet_amount);
    const chance = Math.min(98, Math.max(2, parseFloat(target_under) || 50));
    if (!Number.isFinite(bet) || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    await ensureUserWallets(req.user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet || Number(wallet.balance) < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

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

    await recordCasinoPlay(req.user.id, 'volt-dice', 'VOLT DICE', cur, bet, won ? mult : 0, payout, seedHash, cSeed, nonce);
    res.json({ roll, won, multiplier: won ? mult : 0, payout, provablyFair: { serverSeed, seedHash, clientSeed: cSeed, nonce } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// 5. Plinko & Roulette
app.post('/api/games/play/plinko', authUser, atomic(async (req, res) => {
  try {
    const { currency, bet_amount, risk } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const bet = parseFloat(bet_amount);
    if (!Number.isFinite(bet) || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    await ensureUserWallets(req.user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet || Number(wallet.balance) < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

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

    await recordCasinoPlay(req.user.id, 'volt-plinko', 'VOLT PLINKO', cur, bet, mult, payout, seedHash, 'plinko', nonce);
    res.json({ bucketIndex: pos, path: pathDirs, multiplier: mult, payout });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.post('/api/games/play/roulette', authUser, atomic(async (req, res) => {
  try {
    const { currency, bet_amount, bet_choice } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const bet = parseFloat(bet_amount);
    if (!Number.isFinite(bet) || bet <= 0) return res.status(400).json({ error: 'INVALID_PARAMS' });

    await ensureUserWallets(req.user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet || Number(wallet.balance) < bet) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [bet, wallet.id]);

    const serverSeed = pf.generateServerSeed();
    const seedHash = pf.hashSeed(serverSeed);
    const nonce = Date.now() % 100000;
    const r = pf.getFloatResult(serverSeed, 'roulette', nonce, 0);
    const number = Math.floor(r * 37);
    const reds = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
    const color = number === 0 ? 'green' : reds.includes(number) ? 'red' : 'black';

    let mult = 0;
    if (bet_choice === color) mult = color === 'green' ? 36 : 2;
    else if (String(bet_choice) === String(number)) mult = 36;

    const payout = Number((bet * mult).toFixed(4));
    if (payout > 0) {
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE id = $2", [payout, wallet.id]);
    }

    await recordCasinoPlay(req.user.id, 'volt-roulette', 'VOLT ROULETTE LIVE', cur, bet, mult, payout, seedHash, 'roulette', nonce);
    res.json({ number, color, multiplier: mult, payout });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// ================= SPORTSBOOK =================
app.get('/api/sports/matches', async (req, res) => {
  try {
    const sport = req.query.sport;
    const liveOnly = req.query.live === '1';
    let countRow = await db.get("SELECT COUNT(*) as cnt FROM sports_matches WHERE status = 'upcoming'");
    if (!countRow || Number(countRow.cnt) === 0) {
      await syncFreeSportsFeed(db).catch(() => {});
    }
    let sql = "SELECT * FROM sports_matches WHERE status = 'upcoming'";
    const params = [];
    if (sport && sport !== 'all') {
      params.push(sport);
      sql += ` AND LOWER(sport) = LOWER($${params.length})`;
    }
    if (liveOnly) {
      sql += " AND is_live = 1";
    }
    sql += " ORDER BY is_live DESC, id ASC";
    const matches = await db.all(sql, params);
    const maxBet = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_bet'");
    const maxPay = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_payout'");
    res.json({
      matches,
      limits: {
        max_bet: parseFloat(maxBet ? maxBet.value : '500'),
        max_payout: parseFloat(maxPay ? maxPay.value : '5000')
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sports/sync', authAdmin, guard.limit, async (req, res) => {
  try {
    await syncFreeSportsFeed(db);
    const matches = await db.all("SELECT * FROM sports_matches WHERE status = 'upcoming' ORDER BY is_live DESC, id ASC");
    res.json({ success: true, count: matches.length, matches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sports/bet', authUser, atomic(async (req, res) => {
  try {
    const { selections, currency, stake } = req.body || {};
    const cur = String(currency || 'USDT').trim().toUpperCase();
    const numStake = parseFloat(stake);
    if (!Array.isArray(selections) || selections.length === 0 || !Number.isFinite(numStake) || numStake <= 0) {
      return res.status(400).json({ error: 'INVALID_BET_SLIP' });
    }

    const maxBetRow = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_bet'");
    const maxPayRow = await db.get("SELECT value FROM platform_settings WHERE key = 'sports_max_payout'");
    const maxBet = parseFloat(maxBetRow ? maxBetRow.value : '500');
    const maxPayout = parseFloat(maxPayRow ? maxPayRow.value : '5000');

    const cInfo = await db.get("SELECT usd_rate FROM crypto_settings WHERE currency = $1", [cur]);
    const usdStake = numStake * (cInfo ? cInfo.usd_rate : 1);
    if (usdStake > maxBet) return res.status(400).json({ error: 'EXCEEDS_MAX_BET', max_bet: maxBet });

    let totalOdds = 1;
    const enrichedSelections = [];
    const seenMatchIds = new Set();
    for (const s of selections) {
      if(!s||!['1','X','2'].includes(s.pick)||!Number.isSafeInteger(Number(s.match_id))||Number(s.match_id)<=0)return res.status(400).json({error:'INVALID_SELECTION'});
      s.match_id=Number(s.match_id);
      if (seenMatchIds.has(s.match_id)) {
        return res.status(400).json({ error: 'DUPLICATE_MATCH_IN_SLIP' });
      }
      seenMatchIds.add(s.match_id);
      const m = await db.get("SELECT * FROM sports_matches WHERE id = $1 AND status = 'upcoming'", [s.match_id]);
      if (!m) return res.status(400).json({ error: 'MATCH_CLOSED' });
      const odd = Number(s.pick === '1' ? m.odd_1 : s.pick === 'X' ? m.odd_x : m.odd_2);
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

    await ensureUserWallets(req.user.id);
    const wallet = await db.get("SELECT * FROM user_wallets WHERE user_id = $1 AND currency = $2", [req.user.id, cur]);
    if (!wallet || Number(wallet.balance) < numStake) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

    await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE id = $2", [numStake, wallet.id]);
    await db.run("UPDATE users SET deposit_wagered = deposit_wagered + $1, vip_xp = vip_xp + $2 WHERE id = $3", [usdStake, usdStake, req.user.id]);

    const betType = enrichedSelections.length > 1 ? 'multi' : 'single';
    const bRes = await db.run(
      `INSERT INTO sports_bets (user_id, bet_type, selections_json, currency, stake, total_odds, potential_win, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') RETURNING id`,
      [req.user.id, betType, JSON.stringify(enrichedSelections), cur, numStake, totalOdds, potentialWin]
    );

    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'sports_bet', $2, $3, 'completed', $4, $5)`,
      [req.user.id, cur, -numStake, `SPT-${bRes.lastID}`, `Pari Sportif (${enrichedSelections.length} sélections • Cote ${totalOdds})`]
    );

    emitUserEvent(req.user.id, 'balance_updated', { currency: cur });
    res.json({ success: true, ticket_id: bRes.lastID, total_odds: totalOdds, potential_win: potentialWin });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// ================= HISTORY, STATS, CHAT, SUPPORT & REFERRALS =================
app.get('/api/my-bets', authUser, async (req, res) => {
  try {
    const casinoBets = await db.all("SELECT * FROM casino_bets WHERE user_id = $1 ORDER BY id DESC LIMIT 150", [req.user.id]);
    const sportsBetsRaw = await db.all("SELECT * FROM sports_bets WHERE user_id = $1 ORDER BY id DESC LIMIT 150", [req.user.id]);
    const sportsBets = sportsBetsRaw.map(b => {
      let sels = [];
      try { sels = JSON.parse(b.selections_json || '[]'); } catch (e) {}
      const first = sels[0] || {};
      const matchName = sels.length > 1 ? `Combiné (${sels.length} matchs)` : (first.match_name || 'Pari Sportif');
      const selectionLabel = sels.map(x => `${x.match_name || ''}: ${x.pick}`).join(' | ') || first.pick || '-';
      return {
        ...b,
        selections: sels,
        match_name: matchName,
        selection: selectionLabel,
        odds: b.total_odds || first.odd || 1
      };
    });
    const totalWagered = casinoBets.reduce((s, b) => s + Number(b.bet_amount || 0), 0) +
      sportsBets.reduce((s, b) => s + Number(b.stake || 0), 0);
    const totalPayout = casinoBets.reduce((s, b) => s + Number(b.payout || 0), 0) +
      sportsBets.filter(b => b.status === 'won').reduce((s, b) => s + Number(b.potential_win || 0), 0);
    res.json({
      casinoBets,
      sportsBets,
      summary: {
        total_bets: casinoBets.length + sportsBets.length,
        total_wagered: Number(totalWagered.toFixed(2)),
        total_payout: Number(totalPayout.toFixed(2)),
        net_profit: Number((totalPayout - totalWagered).toFixed(2))
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/transactions', authUser, async (req, res) => {
  try {
    const typeFilter = String(req.query.type || '').trim();
    const curFilter = String(req.query.currency || '').trim().toUpperCase();
    const statusFilter = String(req.query.status || '').trim();

    let sql = "SELECT * FROM transactions WHERE user_id = $1";
    const params = [req.user.id];

    if (typeFilter && typeFilter !== 'all') {
      if (typeFilter === 'tip') {
        sql += " AND type IN ('tip_sent', 'tip_received')";
      } else if (typeFilter === 'vault') {
        sql += " AND type IN ('vault_in', 'vault_out')";
      } else {
        params.push(typeFilter);
        sql += ` AND type = $${params.length}`;
      }
    }
    if (curFilter && curFilter !== 'ALL') {
      params.push(curFilter);
      sql += ` AND UPPER(currency) = $${params.length}`;
    }
    if (statusFilter && statusFilter !== 'all') {
      params.push(statusFilter);
      sql += ` AND status = $${params.length}`;
    }
    sql += " ORDER BY id DESC LIMIT 250";

    const txsRaw = await db.all(sql, params);
    const deposits = await db.all("SELECT * FROM deposits WHERE user_id = $1 ORDER BY id DESC LIMIT 100", [req.user.id]);
    const withdrawals = await db.all("SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY id DESC LIMIT 100", [req.user.id]);
    const transactions = txsRaw.map(t => ({ ...t, description: t.details || t.description || t.type }));
    res.json({ deposits, withdrawals, transactions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stats', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT vip_tier, vip_xp, deposit_wagered, created_at FROM users WHERE id = $1", [req.user.id]);
    const casino = await db.get(
      "SELECT COUNT(*) as total, SUM(CASE WHEN payout > 0 THEN 1 ELSE 0 END) as wins, COALESCE(SUM(bet_amount),0) as wagered, COALESCE(SUM(payout),0) as payout, COALESCE(MAX(payout),0) as biggest_win FROM casino_bets WHERE user_id = $1",
      [req.user.id]
    );
    const sports = await db.get(
      "SELECT COUNT(*) as total, SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) as wins, COALESCE(SUM(stake),0) as wagered, COALESCE(SUM(CASE WHEN status = 'won' THEN potential_win ELSE 0 END),0) as payout FROM sports_bets WHERE user_id = $1",
      [req.user.id]
    );
    const favGame = await db.get(
      "SELECT game_name, COUNT(*) as plays FROM casino_bets WHERE user_id = $1 GROUP BY game_name ORDER BY plays DESC LIMIT 1",
      [req.user.id]
    );

    const totalBets = Number(casino?.total || 0) + Number(sports?.total || 0);
    const totalWins = Number(casino?.wins || 0) + Number(sports?.wins || 0);
    const totalWagered = Number(casino?.wagered || 0) + Number(sports?.wagered || 0);
    const totalPayout = Number(casino?.payout || 0) + Number(sports?.payout || 0);
    const vip = computeVipTier(Math.max(Number(user?.vip_xp || 0), totalWagered));

    res.json({
      overview: {
        total_bets: totalBets,
        total_wins: totalWins,
        total_losses: Math.max(0, totalBets - totalWins),
        win_rate: totalBets > 0 ? Number(((totalWins / totalBets) * 100).toFixed(1)) : 0,
        total_wagered: Number(totalWagered.toFixed(2)),
        total_payout: Number(totalPayout.toFixed(2)),
        net_profit: Number((totalPayout - totalWagered).toFixed(2)),
        biggest_win: Number((casino?.biggest_win || 0).toFixed(2)),
        favorite_game: favGame?.game_name || 'VOLT CRASH',
        member_since: user?.created_at || null
      },
      vip: { tier: vip.tier, pct: vip.pct, next: vip.next },
      casino: {
        total: casino?.total || 0,
        wins: casino?.wins || 0,
        losses: (casino?.total || 0) - (casino?.wins || 0),
        wagered: Number((casino?.wagered || 0).toFixed(2)),
        payout: Number((casino?.payout || 0).toFixed(2))
      },
      sports: {
        total: sports?.total || 0,
        wins: sports?.wins || 0,
        losses: (sports?.total || 0) - (sports?.wins || 0),
        wagered: Number((sports?.wagered || 0).toFixed(2)),
        payout: Number((sports?.payout || 0).toFixed(2))
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/chat', async (req, res) => {
  try {
    const room = req.query.room || 'Global';
    const chatState = await db.get("SELECT value FROM platform_settings WHERE key = 'chat_enabled'");
    const messages = await db.all("SELECT * FROM chat_messages WHERE room = $1 ORDER BY id DESC LIMIT 40", [room]);
    res.json({ chat_enabled: String(chatState?.value ?? '1') !== '0', messages: messages.reverse() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat', authUser, atomic(async (req, res) => {
  try {
    const chatState = await db.get("SELECT value FROM platform_settings WHERE key = 'chat_enabled'");
    if (String(chatState?.value ?? '1') === '0') {
      return res.status(403).json({ error: 'CHAT_DISABLED_BY_ADMIN' });
    }
    const { room, message, is_rain, rain_amount, rain_users } = req.body || {};
    const user = await db.get("SELECT username, vip_tier, is_banned FROM users WHERE id = $1", [req.user.id]);
    if (!user || user.is_banned) return res.status(403).json({ error: 'ACCOUNT_BANNED' });

    if (is_rain) {
      const amt = parseFloat(rain_amount) || 0;
      const cnt = Math.min(53, Math.max(1, parseInt(rain_users) || 5));
      await ensureUserWallets(req.user.id);
      const wallet = await db.get("SELECT balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [req.user.id]);
      if (!wallet || Number(wallet.balance) < amt || amt <= 0) return res.status(400).json({ error: 'INSUFFICIENT_BALANCE' });

      await db.run("UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, req.user.id]);
      const recipients = await db.all(
        "SELECT id, username FROM users WHERE id != $1 AND is_banned = 0 ORDER BY id DESC LIMIT $2",
        [req.user.id, cnt]
      );
      if (recipients.length > 0) {
        const share = Number((amt / recipients.length).toFixed(4));
        for (const r of recipients) {
          await ensureUserWallets(r.id);
          await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [share, r.id]);
          await db.run(
            `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'bonus', 'USDT', $2, 'completed', $3, $4)`,
            [r.id, share, `RAIN-${Date.now()}-${r.id}`, `Pluie Chat reçue de ${user.username}`]
          );
          emitUserEvent(r.id, 'balance_updated', { currency: 'USDT' });
        }
      }
      await db.run(
        "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ($1, $2, $3, $4, 1, 0)",
        [room || 'Global', user.username, user.vip_tier, `🌧️ A fait pleuvoir $${amt.toFixed(2)} USDT sur ${cnt} joueurs !`]
      );
      emitUserEvent(req.user.id, 'balance_updated', { currency: 'USDT' });
      emitLiveEvent('chat:new_message', { room: room || 'Global' });
      return res.json({ success: true });
    }

    if (!message || !String(message).trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    await db.run(
      "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ($1, $2, $3, $4, 0, 0)",
      [room || 'Global', user.username, user.vip_tier, String(message).trim().slice(0, 240)]
    );
    emitLiveEvent('chat:new_message', { room: room || 'Global' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));


// ================= SUPPORT CHAT (ticket-based schema compatibility) =================
async function findOrCreateSupportTicket(userId, identity = {}) {
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid === 0) throw new Error('INVALID_SUPPORT_USER');

  let ticket = await db.get(
    'SELECT * FROM support_tickets WHERE user_id = $1 ORDER BY id DESC LIMIT 1',
    [uid]
  );

  if (!ticket) {
    const username = String(identity.username || (uid < 0 ? `Visiteur #${Math.abs(uid)}` : `Joueur #${uid}`)).slice(0, 80);
    const email = String(identity.email || '').slice(0, 160);
    const inserted = await db.run(
      `INSERT INTO support_tickets (user_id, username, email, subject, category, status, priority, last_message, last_message_at)
       VALUES ($1, $2, $3, 'دعم مباشر', 'general', 'open', 'normal', '', CURRENT_TIMESTAMP)`,
      [uid, username, email]
    );
    ticket = await db.get('SELECT * FROM support_tickets WHERE id = $1', [inserted.lastID]);
  } else if (identity.username || identity.email) {
    await db.run(
      `UPDATE support_tickets
       SET username = COALESCE(NULLIF($1, ''), username),
           email = COALESCE(NULLIF($2, ''), email)
       WHERE id = $3`,
      [String(identity.username || '').slice(0, 80), String(identity.email || '').slice(0, 160), ticket.id]
    );
  }
  return ticket;
}

async function appendSupportMessage(ticket, senderType, senderId, senderName, message) {
  const clean = String(message || '').trim().slice(0, 1000);
  if (!clean) throw new Error('EMPTY_MESSAGE');
  await db.run(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, message)
     VALUES ($1, $2, $3, $4, $5)`,
    [ticket.id, senderType, senderId || null, String(senderName || '').slice(0, 80), clean]
  );
  await db.run(
    `UPDATE support_tickets
     SET last_message = $1, last_message_at = CURRENT_TIMESTAMP,
         unread_admin = CASE WHEN $2 = 'user' THEN unread_admin + 1 ELSE 0 END,
         unread_user = CASE WHEN $2 = 'admin' THEN unread_user + 1 ELSE 0 END,
         status = CASE WHEN $2 = 'user' THEN 'open' ELSE status END
     WHERE id = $3`,
    [clean, senderType, ticket.id]
  );
  return clean;
}

app.get('/api/support/messages', authUser, async (req, res) => {
  try {
    const ticket = await findOrCreateSupportTicket(req.user.id, { username: req.user.username });
    await db.run('UPDATE support_tickets SET unread_user = 0 WHERE id = $1', [ticket.id]);
    const messages = await db.all(
      `SELECT m.*, m.sender_type AS sender, t.user_id
       FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id
       WHERE m.ticket_id = $1 ORDER BY m.id ASC LIMIT 200`,
      [ticket.id]
    );
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message || 'SUPPORT_MESSAGES_LOAD_FAILED' });
  }
});

app.post('/api/support/messages', authUser, async (req, res) => {
  try {
    const { message } = req.body || {};
    if (!String(message || '').trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    const user = await db.get('SELECT username, email FROM users WHERE id = $1', [req.user.id]);
    const ticket = await findOrCreateSupportTicket(req.user.id, user || { username: req.user.username });
    const clean = await appendSupportMessage(ticket, 'user', req.user.id, user?.username || req.user.username || 'User', message);
    emitLiveEvent('support:new_message', { ticket_id: ticket.id, user_id: req.user.id, username: user?.username || req.user.username, message: clean, sender: 'user' });
    res.json({ success: true, ticket_id: ticket.id });
  } catch (err) {
    res.status(500).json({ error: err.message || 'SUPPORT_MESSAGE_SEND_FAILED' });
  }
});

function getGuestSupportId(req){
 try{
  const claims=jwt.verify(parseCookies(req).volton_guest_support,JWT_SECRET,{algorithms:['HS256']});
  return claims.purpose==='guest-support'&&Number.isInteger(claims.guestId)&&claims.guestId>0?claims.guestId:null;
 }catch{return null}
}
app.get('/api/support/guest/:guestId', guard.limit, async (req, res) => {
  try {
    const guestId = getGuestSupportId(req);
    if(!guestId || String(guestId)!==String(req.params.guestId))return res.json({messages:[]});
    if (!guestId) return res.status(400).json({ error: 'INVALID_GUEST_ID' });
    const uid = -guestId;
    const ticket = await db.get('SELECT * FROM support_tickets WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [uid]);
    if (!ticket) return res.json({ messages: [] });
    await db.run('UPDATE support_tickets SET unread_user = 0 WHERE id = $1', [ticket.id]);
    const messages = await db.all(
      `SELECT m.*, m.sender_type AS sender, t.user_id
       FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id
       WHERE m.ticket_id = $1 ORDER BY m.id ASC LIMIT 200`,
      [ticket.id]
    );
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message || 'GUEST_SUPPORT_LOAD_FAILED' });
  }
});

app.post('/api/support/guest', guard.limit, async (req, res) => {
  try {
    const { guest_id, guest_name, message } = req.body || {};
    if (!String(message || '').trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    let guestId=getGuestSupportId(req);
    if(!guestId){
      do{guestId=crypto.randomInt(100000000,2147483647)}while(await db.get('SELECT id FROM support_tickets WHERE user_id=$1',[-guestId]));
      const proof=jwt.sign({guestId,purpose:'guest-support'},JWT_SECRET,{expiresIn:'30d'});
      res.cookie('volton_guest_support',proof,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/api/support/guest',maxAge:30*86400000});
    }
    const uid = -guestId;
    const name = String(guest_name || `Visiteur #${guestId}`).slice(0, 80);
    const ticket = await findOrCreateSupportTicket(uid, { username: name, email: '' });
    const clean = await appendSupportMessage(ticket, 'user', null, name, message);
    emitLiveEvent('support:new_message', { ticket_id: ticket.id, user_id: uid, username: name, message: clean, sender: 'user' });
    res.json({ success: true, guest_id: guestId, ticket_id: ticket.id });
  } catch (err) {
    res.status(500).json({ error: err.message || 'GUEST_SUPPORT_SEND_FAILED' });
  }
});

app.get('/api/referral/stats', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT referral_code, partner_commission, partner_balance, partner_total_earned FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    const invited = await db.get("SELECT COUNT(*) as cnt FROM users WHERE referred_by = $1", [req.user.id]);
    const globalPctRow = await db.get("SELECT value FROM platform_settings WHERE key = 'referral_commission_pct'");
    const commRate = user.partner_commission || parseFloat(globalPctRow ? globalPctRow.value : '20');
    const wagerRow = await db.get(`
      SELECT COALESCE(SUM(c.bet_amount),0) as total
      FROM casino_bets c JOIN users u ON c.user_id = u.id
      WHERE u.referred_by = $1
    `, [req.user.id]);
    const depositorsRow = await db.get(`
      SELECT COUNT(DISTINCT d.user_id) as cnt
      FROM deposits d JOIN users u ON d.user_id = u.id
      WHERE u.referred_by = $1 AND d.status = 'approved'
    `, [req.user.id]);
    res.json({
      referral_code: user.referral_code,
      commission_rate: commRate,
      claimable: Number((user.partner_balance || 0).toFixed(2)),
      total_earned: Number((user.partner_total_earned || 0).toFixed(2)),
      invited_count: invited?.cnt || 0,
      active_depositors_count: depositorsRow?.cnt || 0,
      total_referred_wagered: Number((wagerRow?.total || 0).toFixed(2))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/referral/list', authUser, async (req, res) => {
  try {
    const referrals = await db.all(`
      SELECT u.id, u.username, u.vip_tier, u.created_at,
        COALESCE((SELECT SUM(usd_equivalent) FROM deposits WHERE user_id = u.id AND status = 'approved'), 0) as total_deposits,
        COALESCE((SELECT SUM(bet_amount) FROM casino_bets WHERE user_id = u.id), 0) as total_wagered
      FROM users u WHERE u.referred_by = $1 ORDER BY u.id DESC
    `, [req.user.id]);
    const claims = await db.all(
      "SELECT * FROM transactions WHERE user_id = $1 AND type = 'affiliate' ORDER BY id DESC LIMIT 30",
      [req.user.id]
    );
    res.json({ referrals, claims });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/referral/claim', authUser, atomic(async (req, res) => {
  try {
    const user = await db.get("SELECT partner_balance FROM users WHERE id = $1", [req.user.id]);
    if (!user || Number(user.partner_balance) <= 0) return res.status(400).json({ error: 'NOTHING_TO_CLAIM' });

    const amt = Number(user.partner_balance);
    await db.run("UPDATE users SET partner_balance = 0 WHERE id = $1", [req.user.id]);
    await ensureUserWallets(req.user.id);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, req.user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'affiliate', 'USDT', $2, 'completed', $3, 'Commission de parrainage récupérée')`,
      [req.user.id, amt, `AFF-${Date.now()}`]
    );
    emitUserEvent(req.user.id, 'balance_updated', { currency: 'USDT' });
    res.json({ success: true, claimed: amt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// ================= NEXOBET PARTNERS PORTAL =================
app.post('/api/partners/request', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT username, partner_status FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    if (user.partner_status === 'approved') return res.json({ status: 'approved' });
    await db.run("UPDATE users SET partner_status = 'pending' WHERE id = $1", [req.user.id]);
    emitLiveEvent('new_partner_request', { username: user.username });
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
    res.json({ success: true, status: 'pending' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/partners/dashboard', authUser, async (req, res) => {
  try {
    const user = await db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    if (user.partner_status !== 'approved') {
      return res.status(403).json({ error: 'PARTNER_NOT_APPROVED', status: user.partner_status });
    }

    const links = await db.all("SELECT * FROM partner_links WHERE user_id = $1 ORDER BY id DESC", [user.id]);
    const players = await db.all(`
      SELECT u.id, u.username, u.vip_tier, u.created_at,
        COALESCE((SELECT SUM(usd_equivalent) FROM deposits WHERE user_id = u.id AND status = 'approved'), 0) as total_deposits,
        COALESCE((SELECT SUM(bet_amount) FROM casino_bets WHERE user_id = u.id), 0) as total_wagered
      FROM users u WHERE u.referred_by = $1 ORDER BY u.id DESC
    `, [user.id]);

    const subAffiliates = await db.all(`
      SELECT username, partner_status, partner_total_earned, created_at
      FROM users WHERE referred_by = $1 AND partner_status = 'approved'
    `, [user.id]);

    const payments = await db.all(
      "SELECT * FROM transactions WHERE user_id = $1 AND type = 'affiliate' ORDER BY id DESC",
      [user.id]
    );

    const totalClicks = links.reduce((a, b) => a + Number(b.clicks || 0), 0);
    const totalSignups = players.length;
    const totalFtds = players.filter(p => Number(p.total_deposits) > 0).length;
    const totalDepositsAmt = players.reduce((a, b) => a + Number(b.total_deposits || 0), 0);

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
    if (!user || user.partner_status !== 'approved') return res.status(403).json({ error: 'PARTNER_NOT_APPROVED' });

    const { campaign_name, custom_slug } = req.body || {};
    let slug = String(custom_slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!slug) slug = `volt_${Math.random().toString(36).substring(2, 8)}`;

    const dup = await db.get("SELECT id FROM partner_links WHERE slug = $1", [slug]);
    if (dup) return res.status(400).json({ error: 'SLUG_ALREADY_EXISTS' });

    await db.run(
      "INSERT INTO partner_links (user_id, campaign_name, slug) VALUES ($1, $2, $3)",
      [req.user.id, campaign_name || 'Campagne NexoBet', slug]
    );
    res.json({ success: true, slug });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function handlePartnerWithdrawOrClaim(req, res) {
  try {
    const user = await db.get("SELECT partner_status, partner_balance FROM users WHERE id = $1", [req.user.id]);
    if (!user || user.partner_status !== 'approved') return res.status(403).json({ error: 'PARTNER_NOT_APPROVED' });
    if (Number(user.partner_balance) <= 0) return res.status(400).json({ error: 'INSUFFICIENT_PARTNER_BALANCE' });

    const amt = Number(user.partner_balance);
    await db.run("UPDATE users SET partner_balance = 0 WHERE id = $1", [req.user.id]);
    await ensureUserWallets(req.user.id);
    await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, req.user.id]);
    await db.run(
      `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'affiliate', 'USDT', $2, 'completed', $3, 'Retrait Partenaire vers Compte Principal')`,
      [req.user.id, amt, `PRT-${Date.now()}`]
    );
    emitUserEvent(req.user.id, 'balance_updated', { currency: 'USDT' });
    res.json({ success: true, transferred: amt, claimed: amt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

app.post('/api/partners/withdraw', authUser, atomic(handlePartnerWithdrawOrClaim));
app.post('/api/partners/claim', authUser, atomic(handlePartnerWithdrawOrClaim));

// ================= SECRET ADMIN PANEL ROUTER (/api/nexoadmin & /api/admin) =================
const adminRouter = express.Router();
adminRouter.use('/admins',authAdmin,(req,res,next)=>req.admin.role==='superadmin'?next():res.status(403).json({error:'FORBIDDEN'}));

adminRouter.post('/login', guard.limit, async (req, res) => {
  try {
    const body = req.body || {};
    const identifier = String(body.identifier || body.username || body.email || '').trim();
    const password = String(body.password || '');
    if (!identifier || !password) {
      return res.status(400).json({ error: 'MISSING_CREDENTIALS' });
    }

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

// Moderator is limited to support/chat and the ability to change their own password.
adminRouter.use(authAdmin,(req,res,next)=>{
 const role=req.admin.role;
 if(role==='superadmin'||role==='admin')return next();
 if(role==='moderator'&&(/^\/(chat|support)(\/|$)/.test(req.path)||req.path==='/change-password'))return next();
 return res.status(403).json({error:'FORBIDDEN'});
});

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

  const netDep = Math.max(0, Number(((approvedDeposits?.total || 0) - offDep).toFixed(2)));
  const netGgr = Number(((casinoGGR?.ggr || 0) - offGgr).toFixed(2));

  return {
    total_users: users?.cnt || 0,
    pending_deposits_count: pendingDeposits?.cnt || 0,
    pending_deposits_usd: Number((pendingDeposits?.total || 0).toFixed(2)),
    approved_deposits_usd: netDep,
    pending_withdrawals_count: pendingWithdrawals?.cnt || 0,
    pending_withdrawals_usd: Number((pendingWithdrawals?.total || 0).toFixed(2)),
    partner_requests_count: partnerReqs?.cnt || 0,
    casino_ggr_usd: netGgr,
    pending_deposits: pendingDeposits?.cnt || 0,
    pending_deposits_amount: Number((pendingDeposits?.total || 0).toFixed(2)),
    accepted_deposits: netDep,
    pending_withdrawals: pendingWithdrawals?.cnt || 0,
    pending_withdrawals_amount: Number((pendingWithdrawals?.total || 0).toFixed(2)),
    partner_requests: partnerReqs?.cnt || 0,
    net_profit: netGgr
  };
}

adminRouter.get(['/overview', '/dashboard/live'], authAdmin, async (req, res) => {
  try {
    const overview = await getOverviewPayload();
    const recentOps = await db.all(`
      SELECT t.id, u.username, t.type, t.amount, t.currency, t.details as method, t.status, t.created_at
      FROM transactions t LEFT JOIN users u ON t.user_id = u.id
      WHERE t.type IN ('deposit', 'withdrawal', 'bonus', 'affiliate')
      ORDER BY t.id DESC LIMIT 30
    `);
    res.json({ ...overview, operations: recentOps });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post(['/reset-stats', '/stats/reset'], authAdmin, async (req, res) => {
  try {
    const scope = req.body?.scope || req.body?.target || 'all';
    if (scope === 'deposits' || scope === 'all') {
      const approvedDeposits = await db.get("SELECT COALESCE(SUM(usd_equivalent),0) as total FROM deposits WHERE status = 'approved'");
      await db.run(
        "INSERT INTO platform_settings (key, value) VALUES ('zero_offset_deposits', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [String(approvedDeposits?.total || 0)]
      );
    }
    if (scope === 'ggr' || scope === 'profit' || scope === 'all') {
      const casinoGGR = await db.get("SELECT COALESCE(SUM(bet_amount - payout),0) as ggr FROM casino_bets");
      await db.run(
        "INSERT INTO platform_settings (key, value) VALUES ('zero_offset_ggr', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [String(casinoGGR?.ggr || 0)]
      );
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.get('/reports/financial', authAdmin, async (req, res) => {
  try {
    const overview = await getOverviewPayload();
    const operations = await db.all(`
      SELECT t.id, u.username, t.type, t.amount, t.currency, t.details as method, t.status, t.created_at
      FROM transactions t LEFT JOIN users u ON t.user_id = u.id
      WHERE t.type IN ('deposit', 'withdrawal', 'bonus', 'affiliate')
      ORDER BY t.id DESC LIMIT 500
    `);
    res.json({ overview, operations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
      'referral_commission_pct', 'chat_enabled', 'min_tip_usd',
      'telegram_url', 'whatsapp_url', 'instagram_url', 'twitter_url', 'app_download_url'
    ];
    for (const key of allowedKeys) {
      if (req.body && req.body[key] !== undefined) {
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

adminRouter.post('/change-password', authAdmin, async (req, res) => {
  try {
    const { old_password, new_password } = req.body || {};
    if (!old_password || !new_password || (String(new_password).length < 12 || Buffer.byteLength(String(new_password))>72)) {
      return res.status(400).json({ error: 'INVALID_PASSWORD_LENGTH' });
    }
    if (req.admin.id === 0) {
      const pRow = await db.get("SELECT value FROM platform_settings WHERE key = 'admin_pass_hash'");
      if (!pRow || !(await bcrypt.compare(String(old_password), pRow.value))) {
        return res.status(400).json({ error: 'WRONG_CURRENT_PASSWORD' });
      }
      const newHash = await bcrypt.hash(String(new_password), 10);
      await db.run("UPDATE platform_settings SET value = $1 WHERE key = 'admin_pass_hash'", [newHash]);
    } else {
      const adm = await db.get("SELECT * FROM admin_users WHERE id = $1", [req.admin.id]);
      if (!adm || !(await bcrypt.compare(String(old_password), adm.password_hash))) {
        return res.status(400).json({ error: 'WRONG_CURRENT_PASSWORD' });
      }
      const newHash = await bcrypt.hash(String(new_password), 10);
      await db.run("UPDATE admin_users SET password_hash = $1 WHERE id = $2", [newHash, req.admin.id]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
    const { username, email, password, role } = req.body || {};
    if(role&&!['superadmin','moderator','admin'].includes(role))return res.status(400).json({error:'INVALID_ROLE'});
    if(typeof password!=='string'||password.length<12||Buffer.byteLength(password)>72)return res.status(400).json({error:'PASSWORD_TOO_SHORT'});
    if (!username || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });
    const hash = await bcrypt.hash(String(password), 10);
    await db.run(
      "INSERT INTO admin_users (username, email, password_hash, role) VALUES ($1, $2, $3, $4)",
      [String(username).trim(), email ? String(email).trim().toLowerCase() : null, hash, role || 'superadmin']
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
    const { room, message } = req.body || {};
    if (!message || !String(message).trim()) return res.status(400).json({ error: 'EMPTY_MESSAGE' });
    await db.run(
      "INSERT INTO chat_messages (room, username, vip_tier, message, is_rain, is_admin) VALUES ($1, $2, 'ADMIN', $3, 0, 1)",
      [room || 'Global', req.admin.username || 'ADMIN', String(message).trim()]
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


adminRouter.get('/support/tickets', authAdmin, async (req, res) => {
  try {
    const tickets = await db.all(`
      SELECT t.user_id,
             COALESCE(NULLIF(u.username, ''), NULLIF(t.username, ''), 'Visiteur') AS username,
             COALESCE(NULLIF(u.email, ''), NULLIF(t.email, ''), 'Visiteur non inscrit') AS email,
             t.status, t.priority, t.unread_admin, t.unread_user,
             t.last_message, t.last_message_at AS last_at, t.id AS ticket_id
      FROM support_tickets t
      LEFT JOIN users u ON u.id = t.user_id
      WHERE t.status <> 'deleted'
      ORDER BY t.last_message_at DESC NULLS LAST, t.id DESC
      LIMIT 200
    `);
    res.json({ tickets });
  } catch (err) {
    res.status(500).json({ error: err.message || 'SUPPORT_TICKETS_LOAD_FAILED' });
  }
});

adminRouter.get('/support/tickets/:userId', authAdmin, async (req, res) => {
  try {
    const uid = Number(req.params.userId);
    if (!Number.isSafeInteger(uid) || uid === 0) return res.status(400).json({ error: 'INVALID_USER_ID' });
    const ticket = await db.get(
      'SELECT * FROM support_tickets WHERE user_id = $1 ORDER BY id DESC LIMIT 1',
      [uid]
    );
    if (!ticket) return res.json({ messages: [] });
    await db.run('UPDATE support_tickets SET unread_admin = 0 WHERE id = $1', [ticket.id]);
    const messages = await db.all(
      `SELECT m.*, m.sender_type AS sender, t.user_id
       FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id
       WHERE m.ticket_id = $1 ORDER BY m.id ASC`,
      [ticket.id]
    );
    res.json({ messages, ticket_id: ticket.id });
  } catch (err) {
    res.status(500).json({ error: err.message || 'SUPPORT_THREAD_LOAD_FAILED' });
  }
});

adminRouter.post('/support/reply', authAdmin, async (req, res) => {
  try {
    const { user_id, message } = req.body || {};
    const uid = Number(user_id);
    if (!Number.isSafeInteger(uid) || uid === 0 || !String(message || '').trim()) {
      return res.status(400).json({ error: 'MISSING_FIELDS' });
    }
    const user = uid > 0 ? await db.get('SELECT username, email FROM users WHERE id = $1', [uid]) : null;
    const ticket = await findOrCreateSupportTicket(uid, user || { username: `Visiteur #${Math.abs(uid)}` });
    const clean = await appendSupportMessage(ticket, 'admin', req.admin?.id, req.admin?.username || 'Support', message);
    emitUserEvent(uid, 'support:reply', { ticket_id: ticket.id, user_id: uid, message: clean, sender: 'admin' });
    emitLiveEvent('support:reply', { ticket_id: ticket.id, user_id: uid, message: clean, sender: 'admin' });
    res.json({ success: true, ticket_id: ticket.id });
  } catch (err) {
    res.status(500).json({ error: err.message || 'SUPPORT_REPLY_FAILED' });
  }
});

adminRouter.post('/support/close', authAdmin, async (req, res) => {
  try {
    const uid = Number(req.body?.user_id);
    if (!Number.isSafeInteger(uid) || uid === 0) return res.status(400).json({ error: 'INVALID_USER_ID' });
    const result = await db.run(
      `UPDATE support_tickets SET status = 'closed', unread_admin = 0
       WHERE id = (SELECT id FROM support_tickets WHERE user_id = $1 ORDER BY id DESC LIMIT 1)`,
      [uid]
    );
    res.json({ success: true, updated: result.changes || 0 });
  } catch (err) {
    res.status(500).json({ error: err.message || 'SUPPORT_CLOSE_FAILED' });
  }
});

adminRouter.get('/bets/live', authAdmin, async (req, res) => {
  try {
    const bets = await db.all(`
      SELECT c.*, u.username
      FROM casino_bets c LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.id DESC LIMIT 60
    `);
    res.json({ bets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
    const { max_accounts_per_ip, auto_freeze_multi, wd_review_threshold } = req.body || {};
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
    const { action, ip_address } = req.body || {};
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
    emitLiveEvent('users_updated', null);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.get('/users', authAdmin, async (req, res) => {
  try {
    const users = await db.all(`
      SELECT u.*, (SELECT public_user_id FROM volton_player_ids WHERE user_id=u.id) AS public_user_id,
        COALESCE((SELECT balance FROM user_wallets WHERE user_id = u.id AND currency = 'USDT'), 0) as usdt_balance,
        COALESCE((SELECT bonus_balance FROM user_wallets WHERE user_id = u.id AND currency = 'USDT'), 0) as usdt_bonus,
        COALESCE(u.bonus_wager_required, 0) as bonus_wager_required
      FROM users u ORDER BY u.id DESC
    `);
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/users/create-custom', authAdmin, atomic(async (req, res) => {
  try {
    const { username, email, password, currency, balance, withdraw_enabled } = req.body || {};
    if (!username || !email || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });
    const cleanUser = String(username).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const exists = await db.get("SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = $2", [cleanUser, cleanEmail]);
    if (exists) return res.status(400).json({ error: 'USER_OR_EMAIL_EXISTS' });

    const hash = await bcrypt.hash(String(password), 10);
    const myRefCode = 'VOLT-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    const canWithdraw = Number(withdraw_enabled) === 1 ? 1 : 0;

    const result = await db.run(
      `INSERT INTO users (username, email, password_hash, plain_password, email_verified, referral_code, withdraw_enabled)
       VALUES ($1, $2, $3, $4, 1, $5, $6) RETURNING id`,
      [cleanUser, cleanEmail, hash, '', myRefCode, canWithdraw]
    );
    const userId = result.lastID;
    await ensureUserWallets(userId);
    const initBal = parseFloat(balance) || 0;
    const targetCur = String(currency || 'USDT').trim().toUpperCase();
    if (initBal > 0) {
      await db.run(
        "INSERT INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES ($1, $2, $3, 0, 0) ON CONFLICT (user_id, currency) DO UPDATE SET balance = $3",
        [userId, targetCur, initBal]
      );
    }
    emitLiveEvent('users_updated', { user_id: userId });
    res.json({ success: true, user_id: userId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

adminRouter.post('/users/action', authAdmin, atomic(async (req, res) => {
  try {
    const { action, user_id, amount, currency, wagering_mult, max_win, title, new_password } = req.body || {};
    if (action !== 'send_bonus_all' && !user_id) {
      return res.status(400).json({ error: 'MISSING_USER_ID' });
    }
    if (action === 'verify_email') {
      await db.run("UPDATE users SET email_verified = 1 WHERE id = $1", [user_id]);
    } else if (action === 'ban_toggle') {
      await db.run("UPDATE users SET is_banned = 1 - COALESCE(is_banned, 0) WHERE id = $1", [user_id]);
    } else if (action === 'toggle_withdraw') {
      await db.run("UPDATE users SET withdraw_enabled = 1 - COALESCE(withdraw_enabled, 1) WHERE id = $1", [user_id]);
    } else if (action === 'change_password') {
      if (!new_password || String(new_password).trim().length < 6) {
        return res.status(400).json({ error: 'كلمة السر يجب أن تتكون من 6 أحرف على الأقل' });
      }
      const cleanPass = String(new_password).trim();
      const hash = await bcrypt.hash(cleanPass, 10);
      await db.run("UPDATE users SET password_hash = $1, plain_password = $2 WHERE id = $3", [hash, '', user_id]);
    } else if (action === 'get_password') {
      return res.status(403).json({error:'PASSWORD_RETRIEVAL_DISABLED'});
    } else if (action === 'adjust_balance') {
      const targetCur = String(currency || 'USDT').trim().toUpperCase();
      const delta = parseFloat(amount) || 0;
      await ensureUserWallets(user_id);
      await db.run("UPDATE user_wallets SET balance = GREATEST(0, balance + $1) WHERE user_id = $2 AND currency = $3", [delta, user_id, targetCur]);
      await db.run(
        `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'bonus', $2, $3, 'completed', $4, $5)`,
        [user_id, targetCur, delta, `ADJ-${Date.now()}`, delta >= 0 ? 'إضافة رصيد من الإدارة' : 'خصم رصيد من الإدارة']
      );
      emitUserEvent(user_id, 'balance_updated', { currency: targetCur });
    } else if (action === 'reset_wager') {
      await db.run("UPDATE users SET deposit_wager_required = 0, bonus_wager_required = 0, deposit_wagered = 0 WHERE id = $1", [user_id]);
      await db.run("UPDATE user_rewards SET status = 'completed' WHERE user_id = $1 AND status = 'active'", [user_id]);
    } else if (action === 'send_bonus_single' || action === 'send_bonus_all') {
      const targetUsers = action === 'send_bonus_all'
        ? await db.all("SELECT id FROM users WHERE COALESCE(is_banned, 0) = 0")
        : [{ id: user_id }];
      const amt = parseFloat(amount) || 10;
      const mult = parseFloat(wagering_mult) || 50;
      const cap = parseFloat(max_win) || amt;
      const wagerAdded = Number((amt * mult).toFixed(2));
      const exp = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

      for (const u of targetUsers) {
        await ensureUserWallets(u.id);
        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [amt, u.id]);
        await db.run("UPDATE users SET bonus_wager_required = COALESCE(bonus_wager_required, 0) + $1 WHERE id = $2", [wagerAdded, u.id]);
        await db.run(
          `INSERT INTO user_rewards (user_id, title, reward_type, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
           VALUES ($1, $2, 'bonus_cash', $3, $4, $5, $6, $7)`,
          [u.id, title || `Bonus Spécial $${amt}`, amt, mult, wagerAdded, cap, exp]
        );
        await db.run(
          `INSERT INTO transactions (user_id, type, currency, amount, status, reference_id, details) VALUES ($1, 'bonus', 'USDT', $2, 'completed', $3, $4)`,
          [u.id, amt, `ADM-${uuidv4().slice(0, 8)}`, `${title || 'Bonus Admin'} (Wager x${mult}, Max Win $${cap})`]
        );
        emitUserEvent(u.id, 'balance_updated', { currency: 'USDT' });
      }
    }
    emitLiveEvent('users_updated', { user_id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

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
    const { user_id, status, commission } = req.body || {};
    const commVal = commission !== undefined && commission !== '' && commission !== null ? parseFloat(commission) : null;
    await db.run("UPDATE users SET partner_status = $1, partner_commission = COALESCE($2, partner_commission) WHERE id = $3", [status, commVal, user_id]);
    emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function processDepositReview(deposit_id, action) {
  return db.transaction(async()=>{
  const depId = parseInt(deposit_id, 10);
  if (!depId || (action !== 'approved' && action !== 'rejected')) return { error: 'INVALID_ACTION' };
  const dep = await db.get("SELECT * FROM deposits WHERE id = $1 FOR UPDATE", [depId]);
  if (!dep || dep.status !== 'pending') return { error: 'ALREADY_PROCESSED' };

  if(action==='approved'&&(!Number.isFinite(Number(dep.amount))||Number(dep.amount)<=0||!Number.isFinite(Number(dep.usd_equivalent))||Number(dep.usd_equivalent)<0))return {error:'INVALID_AMOUNT'};
  await db.run("UPDATE deposits SET status = $1 WHERE id = $2", [action, depId]);
  await db.run("UPDATE transactions SET status = $1 WHERE reference_id = $2", [action === 'approved' ? 'completed' : 'rejected', `DEP-${depId}`]);

  if (action === 'approved') {
    await ensureUserWallets(dep.user_id);
    const creditCurrency = dep.method_type === 'fiat' ? 'USDT' : String(dep.currency || 'USDT').toUpperCase();
    const creditAmount = Number(dep.method_type === 'fiat' ? dep.usd_equivalent : dep.amount) || 0;

    await db.run(
      "INSERT INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES ($1, $2, $3, 0, 0) ON CONFLICT (user_id, currency) DO UPDATE SET balance = user_wallets.balance + $3",
      [dep.user_id, creditCurrency, creditAmount]
    );
    await db.run("UPDATE users SET deposit_wager_required = COALESCE(deposit_wager_required, 0) + $1 WHERE id = $2", [dep.usd_equivalent, dep.user_id]);

    if (dep.bonus_id) {
      const promo = await db.get("SELECT * FROM promo_codes WHERE id = $1", [dep.bonus_id]);
      if (promo && dep.usd_equivalent >= promo.min_deposit) {
        const bAmt = promo.bonus_percent > 0 ? Number((dep.usd_equivalent * (promo.bonus_percent / 100)).toFixed(2)) : promo.bonus_amount;
        const bWager = Number((bAmt * promo.wagering_multiplier).toFixed(2));
        const exp = new Date(Date.now() + promo.duration_hours * 3600 * 1000).toISOString();

        await db.run("UPDATE user_wallets SET bonus_balance = bonus_balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [bAmt, dep.user_id]);
        await db.run("UPDATE users SET bonus_wager_required = COALESCE(bonus_wager_required, 0) + $1 WHERE id = $2", [bWager, dep.user_id]);
        await db.run(
          `INSERT INTO user_rewards (user_id, promo_id, title, reward_type, bonus_amount, wagering_multiplier, wagering_required, max_win_cap, expires_at)
           VALUES ($1, $2, $3, 'bonus_cash', $4, $5, $6, $7, $8)`,
          [dep.user_id, promo.id, promo.title, bAmt, promo.wagering_multiplier, bWager, promo.max_win_cap, exp]
        );
      }
    }
    emitUserEvent(dep.user_id, 'balance_updated', { currency: creditCurrency });
  }
  emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
  return { success: true };
  });
}

adminRouter.get('/deposits', authAdmin, async (req, res) => {
  try {
    const deposits = await db.all(`
      SELECT d.*, u.username, u.email
      FROM deposits d JOIN users u ON d.user_id = u.id
      ORDER BY d.id DESC
    `);
    res.json({ deposits });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/deposits/review', authAdmin, async (req, res) => {
  try {
    const result = await processDepositReview(req.body?.deposit_id, req.body?.action);
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/deposits/:id/approve', authAdmin, async (req, res) => {
  try {
    const result = await processDepositReview(req.params.id, 'approved');
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/deposits/:id/reject', authAdmin, async (req, res) => {
  try {
    const result = await processDepositReview(req.params.id, 'rejected');
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function processWithdrawalReview(withdrawal_id, action, reason) {
  return db.transaction(async()=>{
  const wId = parseInt(withdrawal_id, 10);
  if (!wId || (action !== 'approved' && action !== 'rejected')) return { error: 'INVALID_ACTION' };
  const w = await db.get("SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE", [wId]);
  if (!w || w.status !== 'pending') return { error: 'ALREADY_PROCESSED' };

  const cleanReason = String(reason || '').trim();
  await db.run("UPDATE withdrawals SET status = $1, reject_reason = $2 WHERE id = $3", [action, cleanReason, wId]);
  await db.run(
    "UPDATE transactions SET status = $1, details = CASE WHEN $2 != '' THEN details || ' — ' || $2 ELSE details END WHERE reference_id = $3",
    [action === 'approved' ? 'completed' : 'rejected', cleanReason, `WDR-${wId}`]
  );

  if (action === 'rejected') {
    await ensureUserWallets(w.user_id);
    const walletCur = w.method_type === 'fiat' ? 'USDT' : String(w.currency || 'USDT').toUpperCase();
    await db.run(
      "INSERT INTO user_wallets (user_id, currency, balance, bonus_balance, vault_balance) VALUES ($1, $2, $3, 0, 0) ON CONFLICT (user_id, currency) DO UPDATE SET balance = user_wallets.balance + $3",
      [w.user_id, walletCur, Number(w.amount) || 0]
    );
    emitUserEvent(w.user_id, 'balance_updated', { currency: walletCur });
  }
  emitLiveEvent('withdrawal:updated', { withdrawal_id: wId, action });
  emitLiveEvent('withdrawal_updated', { withdrawal_id: wId, action });
  emitLiveEvent('nexoadmin:update', await getOverviewPayload().catch(() => null));
  return { success: true };
  });
}

adminRouter.get('/withdrawals', authAdmin, async (req, res) => {
  try {
    const withdrawals = await db.all(`
      SELECT w.*, u.username, u.email
      FROM withdrawals w JOIN users u ON w.user_id = u.id
      ORDER BY w.id DESC
    `);
    res.json({ withdrawals });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/withdrawals/review', authAdmin, async (req, res) => {
  try {
    const result = await processWithdrawalReview(req.body?.withdrawal_id, req.body?.action, req.body?.reason);
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/withdrawals/:id/approve', authAdmin, async (req, res) => {
  try {
    const result = await processWithdrawalReview(req.params.id, 'approved', req.body?.reason);
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/withdrawals/:id/reject', authAdmin, async (req, res) => {
  try {
    const result = await processWithdrawalReview(req.params.id, 'rejected', req.body?.reason);
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= دوال مساعدة لوسائل السحب وسياسة الإيصالات =================
async function getStoredWithdrawMethods() {
  const row = await db.get("SELECT value FROM platform_settings WHERE key = 'withdraw_methods_json'");
  if (!row || !row.value) return [];
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function saveStoredWithdrawMethods(list) {
  await db.run(
    "INSERT INTO platform_settings (key, value) VALUES ('withdraw_methods_json', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
    [JSON.stringify(list || [])]
  );
}

async function getStoredReceiptPolicy() {
  const row = await db.get("SELECT value FROM platform_settings WHERE key = 'receipt_policy_json'");
  if (!row || !row.value) return { bank_required: true, crypto_required: true };
  try {
    return JSON.parse(row.value);
  } catch (e) {
    return { bank_required: true, crypto_required: true };
  }
}

adminRouter.get('/payments-config', authAdmin, async (req, res) => {
  try {
    const fiatMethods = await db.all("SELECT * FROM fiat_methods ORDER BY id ASC");
    const fiatBanks = await db.all("SELECT * FROM fiat_banks ORDER BY id ASC");
    const cryptos = await db.all("SELECT * FROM crypto_settings ORDER BY id ASC");
    const minTip = await db.get("SELECT value FROM platform_settings WHERE key = 'min_tip_usd'");
    const withdrawMethods = await getStoredWithdrawMethods();
    const receipt_policy = await getStoredReceiptPolicy();

    res.json({
      withdrawMethods,
      fiatMethods,
      fiatBanks,
      cryptos,
      min_tip_usd: minTip ? minTip.value : '10',
      receipt_policy
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/payments-config', authAdmin, async (req, res) => {
  try {
    const { entity, action, data } = req.body || {};

    if (entity === 'withdraw_method') {
      let list = await getStoredWithdrawMethods();

      if (action === 'create') {
        const newItem = {
          id: Number(data.id) || Date.now(),
          type: data.type || 'bank',
          name: String(data.name || '').trim(),
          network: data.type === 'crypto' ? String(data.network || '').trim() : '',
          min_withdraw: parseFloat(data.min_withdraw) || 10,
          max_withdraw: parseFloat(data.max_withdraw) || 5000,
          withdraw_fee: parseFloat(data.withdraw_fee) || 0,
          include_phone: data.include_phone ? 1 : 0,
          fields: Array.isArray(data.fields) ? data.fields : [],
          is_active: 1
        };
        list.unshift(newItem);
        await saveStoredWithdrawMethods(list);
        emitLiveEvent('withdraw_methods_updated', null);
        return res.json({ success: true, id: newItem.id, withdrawMethods: list });
      }

      if (action === 'update') {
        list = list.map((item) => {
          if (Number(item.id) !== Number(data.id)) return item;
          return {
            ...item,
            name: String(data.name ?? item.name).trim(),
            network: data.network !== undefined ? String(data.network).trim() : item.network,
            min_withdraw: data.min_withdraw !== undefined ? parseFloat(data.min_withdraw) : item.min_withdraw,
            max_withdraw: data.max_withdraw !== undefined ? parseFloat(data.max_withdraw) : item.max_withdraw,
            withdraw_fee: data.withdraw_fee !== undefined ? parseFloat(data.withdraw_fee) : item.withdraw_fee,
            fields: Array.isArray(data.fields) ? data.fields : item.fields
          };
        });
        await saveStoredWithdrawMethods(list);
        emitLiveEvent('withdraw_methods_updated', null);
        return res.json({ success: true, withdrawMethods: list });
      }

      if (action === 'toggle_active') {
        list = list.map((item) =>
          Number(item.id) === Number(data.id)
            ? { ...item, is_active: data.is_active ? 1 : 0 }
            : item
        );
        await saveStoredWithdrawMethods(list);
        emitLiveEvent('withdraw_methods_updated', null);
        return res.json({ success: true, withdrawMethods: list });
      }

      if (action === 'delete') {
        list = list.filter((item) => Number(item.id) !== Number(data.id));
        await saveStoredWithdrawMethods(list);
        emitLiveEvent('withdraw_methods_updated', null);
        return res.json({ success: true, withdrawMethods: list });
      }
    } else if (entity === 'fiat_method') {
      if (action === 'create') {
        await db.run(
          "INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount, instructions) VALUES ($1, $2, $3, $4, $5, $6)",
          [data.name, data.logo_text || data.name, data.currencies || 'MAD,TND,DZD,USD', data.min_amount || 10, data.max_amount || 50000, data.instructions || '']
        );
      } else if (action === 'update') {
        await db.run(
          "UPDATE fiat_methods SET name = $1, logo_text = $2, min_amount = $3, max_amount = $4 WHERE id = $5",
          [data.name, data.logo_text, data.min_amount || 0, data.max_amount || 0, data.id]
        );
      } else if (action === 'toggle_active') {
        await db.run("UPDATE fiat_methods SET is_active = $1 WHERE id = $2", [data.is_active ? 1 : 0, data.id]).catch(() => {});
      } else if (action === 'delete') {
        await db.run("DELETE FROM fiat_methods WHERE id = $1", [data.id]);
      }
    } else if (entity === 'fiat_bank') {
      if (action === 'create') {
        await db.run(
          "INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number, currency, instructions) VALUES ($1, $2, $3, $4, $5)",
          [data.bank_name, data.beneficiary_name, data.rib_number, data.currency || 'MAD', data.instructions || '']
        );
      } else if (action === 'update') {
        await db.run(
          "UPDATE fiat_banks SET bank_name = $1, beneficiary_name = $2, rib_number = $3 WHERE id = $4",
          [data.bank_name, data.beneficiary_name, data.rib_number, data.id]
        );
      } else if (action === 'toggle_active') {
        await db.run("UPDATE fiat_banks SET is_active = $1 WHERE id = $2", [data.is_active ? 1 : 0, data.id]).catch(() => {});
      } else if (action === 'delete') {
        await db.run("DELETE FROM fiat_banks WHERE id = $1", [data.id]);
      }
    } else if (entity === 'crypto') {
      await db.run(
        "UPDATE crypto_settings SET min_withdraw = $1, withdraw_fee = $2, addresses_json = $3, usd_rate = COALESCE($4, usd_rate) WHERE currency = $5",
        [parseFloat(data.min_withdraw) || 0, parseFloat(data.withdraw_fee) || 0, JSON.stringify(data.addresses || {}), data.usd_rate ? parseFloat(data.usd_rate) : null, String(data.currency || '').toUpperCase()]
      );
    } else if (entity === 'crypto_toggle') {
      await db.run("UPDATE crypto_settings SET is_active = $1 WHERE currency = $2", [data.is_active ? 1 : 0, String(data.currency || '').toUpperCase()]).catch(() => {});
    } else if (entity === 'min_tip') {
      await db.run(
        "INSERT INTO platform_settings (key, value) VALUES ('min_tip_usd', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [String(data.min_tip_usd)]
      );
    } else if (entity === 'receipt_policy') {
      await db.run(
        "INSERT INTO platform_settings (key, value) VALUES ('receipt_policy_json', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [JSON.stringify(data)]
      );
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
    const { action, id, is_active, code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours } = req.body || {};
    if (action === 'delete') {
      await db.run("DELETE FROM promo_codes WHERE id = $1", [id]);
      return res.json({ success: true });
    }
    if (action === 'toggle_active') {
      await db.run("UPDATE promo_codes SET is_active = $1 WHERE id = $2", [is_active ? 1 : 0, id]);
      return res.json({ success: true });
    }
    await db.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [(code || `VOLT${Date.now().toString().slice(-4)}`).toUpperCase(), title, description || '', reward_type || 'bonus_cash', game_slug || null, parseInt(free_spins_count) || 0, parseFloat(bonus_amount) || 0, parseFloat(bonus_percent) || 0, parseFloat(min_deposit) || 0, parseFloat(wagering_multiplier) || 50, parseFloat(max_win_cap) || 50, target_audience || 'all', parseInt(duration_hours) || 72]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
    const { name, slug, image_url, category, categories, provider, players_online, rtp, house_edge, max_bet, max_payout, is_popular, is_new, has_bonus_buy, is_active, custom_html } = req.body || {};
    if (!name) return res.status(400).json({ error: 'GAME_NAME_REQUIRED' });
    const cleanSlug = (slug || String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')).replace(/(^-|-$)/g, '');
    const calcRtp = parseFloat(rtp) || 96.5;
    const calcEdge = house_edge !== undefined && house_edge !== '' ? parseFloat(house_edge) : Number((100 - calcRtp).toFixed(2));
    await db.run(
      `INSERT INTO games_catalog (name, slug, category, categories, provider, image_url, players_online, rtp, house_edge, max_bet, max_payout, is_popular, is_new, has_bonus_buy, is_active, custom_html)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [String(name).trim(), cleanSlug, category || 'slots', categories || category || 'slots', provider || 'NexoBet Originals', image_url || '', parseInt(players_online, 10) || 120, calcRtp, calcEdge, parseFloat(max_bet) || 500, parseFloat(max_payout) || 25000, is_popular ? 1 : 0, is_new ? 1 : 0, has_bonus_buy ? 1 : 0, is_active !== undefined ? (is_active ? 1 : 0) : 1, custom_html || '']
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/games/update', authAdmin, async (req, res) => {
  try {
    const { id, name, image_url, categories, provider, players_online, rtp, house_edge, max_bet, max_payout, is_popular, is_new, is_active, custom_html } = req.body || {};
    const toNumOrNull = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v))) ? null : Number(v);
    await db.run(
      `UPDATE games_catalog
       SET name = COALESCE($1, name), image_url = COALESCE($2, image_url), categories = COALESCE($3, categories),
           provider = COALESCE($4, provider), players_online = COALESCE($5, players_online),
           rtp = COALESCE($6, rtp), house_edge = COALESCE($7, house_edge),
           max_bet = COALESCE($8, max_bet), max_payout = COALESCE($9, max_payout),
           is_popular = COALESCE($10, is_popular), is_new = COALESCE($11, is_new),
           is_active = COALESCE($12, is_active), custom_html = COALESCE($13, custom_html)
       WHERE id = $14`,
      [
        name ?? null,
        image_url ?? null,
        categories ?? null,
        provider ?? null,
        toNumOrNull(players_online),
        toNumOrNull(rtp),
        toNumOrNull(house_edge),
        toNumOrNull(max_bet),
        toNumOrNull(max_payout),
        is_popular === undefined ? null : (is_popular ? 1 : 0),
        is_new === undefined ? null : (is_new ? 1 : 0),
        is_active === undefined ? null : (is_active ? 1 : 0),
        custom_html ?? null,
        id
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
    const { name, slug } = req.body || {};
    if (!name || !slug) return res.status(400).json({ error: 'MISSING_CATEGORY_FIELDS' });
    await db.run("INSERT INTO game_categories (name, slug) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING", [String(name).trim(), String(slug).trim()]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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

adminRouter.post('/sports', authAdmin, atomic(async (req, res) => {
  try {
    const { action, match_id, id, winner, sport, league, home_team, away_team, odd_1, odd_x, odd_2, is_live, score, max_bet, max_payout } = req.body || {};
    if (action === 'delete') {
      const deleteId = Number(match_id ?? id);
      if (!Number.isSafeInteger(deleteId) || deleteId <= 0) {
        return res.status(400).json({ error: 'INVALID_MATCH_ID' });
      }
      const deleted = await db.run('DELETE FROM sports_matches WHERE id = $1', [deleteId]);
      if (!deleted.changes) return res.status(404).json({ error: 'MATCH_NOT_FOUND' });
    } else if (action === 'settle') {
      await settleMatch(db, match_id, winner);
    } else if (action === 'sync') {
      await syncFreeSportsFeed(db);
    } else if (action === 'create') {
      await db.run(
        `INSERT INTO sports_matches (sport, league, home_team, away_team, odd_1, odd_x, odd_2, start_time, is_live, score, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'upcoming')`,
        [sport, league, home_team, away_team, parseFloat(odd_1), parseFloat(odd_x || 0), parseFloat(odd_2), new Date().toISOString(), is_live ? 1 : 0, score || '0 - 0']
      );
    } else if (action === 'limits') {
      if (max_bet !== undefined) {
        await db.run("INSERT INTO platform_settings (key, value) VALUES ('sports_max_bet', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [String(max_bet)]);
      }
      if (max_payout !== undefined) {
        await db.run("INSERT INTO platform_settings (key, value) VALUES ('sports_max_payout', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [String(max_payout)]);
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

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
    const { entity, action, data } = req.body || {};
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
    } else if (entity === 'links' && data && typeof data === 'object') {
      for (const [k, v] of Object.entries(data)) {
        await db.run("INSERT INTO platform_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [k, String(v ?? '')]);
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Player notification inbox: authenticated read and acknowledgement endpoints.
app.get('/api/notifications', authUser, async (req, res) => {
  try {
    const rows = await db.all('SELECT id,title,message,type,is_read,created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC,id DESC LIMIT 50', [req.user.id]);
    res.json({ notifications: rows || [] });
  } catch (err) { res.status(500).json({ error: 'NOTIFICATIONS_LOAD_FAILED' }); }
});
app.post('/api/notifications/read', authUser, async (req, res) => {
  try {
    const id = Number(req.body?.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'INVALID_NOTIFICATION_ID' });
    await db.run('UPDATE notifications SET is_read = 1 WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'NOTIFICATION_UPDATE_FAILED' }); }
});
app.post('/api/notifications/read-all', authUser, async (req, res) => {
  try {
    await db.run('UPDATE notifications SET is_read = 1 WHERE user_id = $1 AND is_read = 0', [req.user.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'NOTIFICATIONS_UPDATE_FAILED' }); }
});

// NexoBet homepage announcement CMS (admin-managed, public read-only).
adminRouter.get('/announcements', authAdmin, async (req, res) => {
  try {
    const rows = await db.all('SELECT * FROM site_announcements ORDER BY created_at DESC, id DESC');
    res.json({ announcements: rows || [] });
  } catch (err) { res.status(500).json({ error: 'ANNOUNCEMENTS_LOAD_FAILED' }); }
});
adminRouter.post('/announcements', authAdmin, async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim().slice(0, 120);
    const message = String(req.body?.message || '').trim().slice(0, 1000);
    const type = ['info','success','warning','promo'].includes(String(req.body?.type)) ? String(req.body.type) : 'info';
    const targetUrl = String(req.body?.target_url || '').trim().slice(0, 500);
    const isActive = req.body?.is_active === false || Number(req.body?.is_active) === 0 ? 0 : 1;
    if (!title || !message) return res.status(400).json({ error: 'TITLE_AND_MESSAGE_REQUIRED' });
    if (targetUrl && !/^\/(?!\/)|^https:\/\//i.test(targetUrl)) return res.status(400).json({ error: 'INVALID_TARGET_URL' });
    const result = await db.run('INSERT INTO site_announcements (title,message,type,target_url,is_active) VALUES ($1,$2,$3,$4,$5) RETURNING id', [title,message,type,targetUrl,isActive]);
    if (isActive) {
      await db.run(
        `INSERT INTO notifications (user_id, title, message, type)
         SELECT id, $1, $2, $3 FROM users`,
        [title, message, type || 'info']
      );
    }
    res.status(201).json({ success: true, id: result?.lastID || null });
  } catch (err) { res.status(500).json({ error: 'ANNOUNCEMENT_SAVE_FAILED' }); }
});
adminRouter.post('/announcements/:id/toggle', authAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id); if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'INVALID_ID' });
    const active = req.body?.is_active ? 1 : 0;
    await db.run('UPDATE site_announcements SET is_active = $1 WHERE id = $2', [active,id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'ANNOUNCEMENT_UPDATE_FAILED' }); }
});
adminRouter.delete('/announcements/:id', authAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id); if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'INVALID_ID' });
    await db.run('DELETE FROM site_announcements WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'ANNOUNCEMENT_DELETE_FAILED' }); }
});
app.get('/api/public/announcements', async (req, res) => {
  try {
    const rows = await db.all(`SELECT id,title,message,type,target_url,created_at FROM site_announcements
      WHERE is_active = 1 AND (starts_at IS NULL OR starts_at <= CURRENT_TIMESTAMP)
      AND (ends_at IS NULL OR ends_at > CURRENT_TIMESTAMP) ORDER BY created_at DESC LIMIT 10`);
    res.set('Cache-Control', 'public, max-age=30');
    res.json({ announcements: rows || [] });
  } catch (err) { res.status(500).json({ error: 'ANNOUNCEMENTS_UNAVAILABLE' }); }
});

app.use('/api/nexoadmin', adminRouter);
app.use('/api/admin', adminRouter);

// Wire Universal Game Engine to Main Database & Wallets
initUniversalGameEngine(app, {
  authMiddleware: authUser,
  getUserId: (req) => req.user?.id || null,
  getGameBySlug: async (slug) => db.get("SELECT * FROM games_catalog WHERE slug = $1", [slug]),
  walletAdapter: {
    getBalance: async (userId) => {
      await ensureUserWallets(userId);
      const w = await db.get("SELECT balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [userId]);
      return Number(w?.balance || 0);
    },
    debit: async (userId, amount, ref) => db.transaction(async()=>{
      await ensureUserWallets(userId);
      const betAmt = Number(amount) || 0;
      const current = await db.get("SELECT balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [userId]);
      if (!current || Number(current.balance) < betAmt) throw new Error('الرصيد غير كافٍ');
      const upd = await db.run(
        "UPDATE user_wallets SET balance = balance - $1 WHERE user_id = $2 AND currency = 'USDT' AND balance >= $1",
        [betAmt, userId]
      );
      const affected = upd?.rowCount ?? upd?.changes ?? 1;
      if (!upd || affected === 0) throw new Error('الرصيد غير كافٍ');
      const slug = String(ref || '').split(':')[1] || 'crash';
      await recordCasinoPlay(userId, slug, slug.toUpperCase(), 'USDT', betAmt, 0, 0, 'universal', 'volton', Date.now() % 100000);
      const updated = await db.get("SELECT balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [userId]);
      return Number(updated?.balance || 0);
    }),
    credit: async (userId, amount, ref, origBet = 0, mult = 1) => db.transaction(async()=>{
      await ensureUserWallets(userId);
      const winAmt = Number(amount) || 0;
      await db.run("UPDATE user_wallets SET balance = balance + $1 WHERE user_id = $2 AND currency = 'USDT'", [winAmt, userId]);
      const slug = String(ref || '').split(':')[1] || 'crash';
      await recordCasinoPlay(userId, slug, slug.toUpperCase(), 'USDT', 0, mult, winAmt, 'universal', 'volton', Date.now() % 100000);
      const updated = await db.get("SELECT balance FROM user_wallets WHERE user_id = $1 AND currency = 'USDT'", [userId]);
      return Number(updated?.balance || 0);
    })
  }
});

// ================= مسار عام لوسائل السحب المفعلة لصفحة اللاعبين =================
app.get(['/api/withdraw/methods', '/api/public/payments-config'], async (req, res) => {
  try {
    const allMethods = await getStoredWithdrawMethods();
    const activeWithdrawMethods = allMethods.filter((m) => Number(m.is_active ?? 1) === 1);
    const receipt_policy = await getStoredReceiptPolicy();
    res.json({
      withdraw_methods: activeWithdrawMethods,
      withdrawMethods: activeWithdrawMethods,
      receipt_policy
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Static Files (supports both /page.html and /page)
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ================= FULL-PAGE ROUTING (NO SPA SHELL FALLBACK) =================
// Static middleware above serves the real standalone *.html files.
// Keep extensionless legacy URLs working by redirecting them to those files.
const STANDALONE_ROUTES = new Set([
  'casino', 'sports', 'promotions', 'rewards', 'elite-club', 'vip',
  'deposit', 'withdraw', 'tip', 'vault', 'exchange', 'transactions',
  'my-bets', 'currency', 'settings', 'stats', 'referrals',
  'partners', 'partners-dashboard', 'game'
]);

app.get(['/:spaRoute', '/game/:slug'], (req, res, next) => {
  const routeName = String(req.params.spaRoute || (req.params.slug ? 'game' : ''))
    .replace(/\.html$/i, '')
    .toLowerCase();

  if (!STANDALONE_ROUTES.has(routeName)) return next();

  if (routeName === 'game' && req.params.slug) {
    const query = new URLSearchParams({ slug: req.params.slug, ...req.query }).toString();
    return res.redirect(302, `/game.html?${query}`);
  }

  const target = routeName === 'vip' ? 'elite-club' : routeName;
  const query = new URLSearchParams(req.query).toString();
  return res.redirect(302, `/${target}.html${query ? `?${query}` : ''}`);
});

// ================= GLOBAL JSON ERROR HANDLER & 404 CATCH-ALL =================
app.use((err, req, res, next) => {
  if (req.path && req.path.startsWith('/api')) {
    return res.status(err.status || 400).json({ error: err.message || 'SERVER_ERROR' });
  }
  next(err);
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API_NOT_FOUND' });
});

app.use((req, res) => {
  return sendNotFoundPage(req, res);
});

// Start server
initDB().then(async (database) => {
  db = database;
  await runAutoMigrations();
  await require('./services/playerIds').init(db);
  await voltFlight.init(db);
  await voltMines.init(db);
  await sweetVolt.init(db);
  await voltFive.init(db);
  await syncFreeSportsFeed(db);
  setInterval(() => syncFreeSportsFeed(db).catch(() => {}), 15 * 60 * 1000);
  server.listen(PORT, () => {
    console.log(`⚡ NexoBet Platform running on http://localhost:${PORT}`);
    console.log(`🔐 Secret Admin Panel: http://localhost:${PORT}/NexoAdminBG`);
  });
}).catch((err) => {
  console.error('❌ Failed to start server:', err);
  process.exit(1);
});
