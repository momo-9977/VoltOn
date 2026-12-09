// universal-game-engine.js — محرك موحّد لكل ألعاب الكراش والألعاب المضافة من لوحة التحكم
const crypto = require('crypto');

function initUniversalGameEngine(app, options = {}) {
  const {
    authMiddleware,
    getUserId = (req) => req.user?.id || req.userId || null,
    getGameBySlug,  // دالة كتجيب اللعبة من جدول games: async (slug) => ({ slug, rtp, is_active, category, categories, custom_html })
    walletAdapter,  // { getBalance(userId), debit(userId, amount, ref), credit(userId, amount, ref) }
    onBalanceUpdate,
  } = options;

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
      crashAt: crashFrom(seed, room.edge),
    };
    room.bets.clear();
  }

  async function getOrCreateRoom(slug) {
    if (rooms.has(slug)) return rooms.get(slug);
    const room = {
      slug,
      edge: 0.04,
      R: null,
      history: [],
      bets: new Map(),
    };
    rooms.set(slug, room);
    await startRound(room);
    return room;
  }

  const mult = (R, now) => Math.exp((K * (now - R.t0)) / 1000);

  async function settleBet(room, userId, m) {
    const key = String(userId);
    const b = room.bets.get(key);
    const rid = room.R.id;
    if (!b || b.done) return null;

    b.done = true;
    const safeMult = Math.min(m, room.R.crashAt);
    b.at = Math.floor(safeMult * 100) / 100;
    b.win = Math.min(50000, Math.floor(b.amount * safeMult * 100) / 100);

    for (let i = 0; i < 3; i++) {
      try {
        const newBal = await walletAdapter.credit(userId, b.win, `game:${room.slug}:${rid}:${key}:win`);
        if (typeof onBalanceUpdate === 'function') onBalanceUpdate(userId, newBal);
        return b.win;
      } catch {
        await sleep(400);
      }
    }
    return b.win;
  }

  // حلقة تحديث موحّدة لكل غرف الكراش النشطة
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
          if (!b.done && b.auto && b.auto <= R.crashAt && m >= b.auto) {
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

  // 1. حالة الجولة والرصيد الحقيقي من المحفظة الرئيسية لأي لعبة كراش
  app.get('/api/game/:slug/state', ...guard, async (req, res) => {
    try {
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });

      const slug = String(req.params.slug || 'crash');
      if (typeof getGameBySlug === 'function') {
        const game = await getGameBySlug(slug);
        if (!game || Number(game.is_active) === 0) {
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
        bet: b ? { amount: b.amount, auto: b.auto, done: b.done, win: b.done ? b.win : 0 } : null,
      });
    } catch (e) {
      res.status(500).json({ error: 'خطأ في السيرفر' });
    }
  });

  // 2. تسجيل رهان وخصمه من المحفظة الرئيسية
  app.post('/api/game/:slug/bet', ...guard, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });

    const slug = String(req.params.slug || 'crash');
    const lockKey = `bet:${slug}:${userId}`;
    if (locks.has(lockKey)) return res.status(429).json({ error: 'الطلب قيد التنفيذ' });
    locks.add(lockKey);

    try {
      const room = await getOrCreateRoom(slug);
      const R = room.R;
      const key = String(userId);
      const amount = Math.round(Number(req.body?.amount) * 100) / 100;
      const autoVal = Number(req.body?.auto) >= 1.01 ? Number(req.body.auto) : 0;

      if (R.phase !== 'wait') return res.status(400).json({ error: 'الرهان سد فهاد الجولة' });
      if (room.bets.has(key)) return res.status(400).json({ error: 'عندك رهان مسجل فهاد الجولة' });
      if (!(amount >= 1 && amount <= 10000)) return res.status(400).json({ error: 'مبلغ الرهان غير صالح' });

      const rid = R.id;
      room.bets.set(key, { userId, amount, auto: autoVal, done: false, win: 0 });

      try {
        const newBal = await walletAdapter.debit(userId, amount, `game:${slug}:${rid}:${key}:bet`);
        if (typeof onBalanceUpdate === 'function') onBalanceUpdate(userId, newBal);
      } catch (err) {
        room.bets.delete(key);
        return res.status(400).json({ error: err.message || 'الرصيد ما كافيش' });
      }

      if (room.R.id !== rid || room.R.phase !== 'wait') {
        room.bets.delete(key);
        await walletAdapter.credit(userId, amount, `game:${slug}:${rid}:${key}:refund`).catch(() => {});
        return res.status(400).json({ error: 'الرهان سد' });
      }

      res.json({ ok: true });
    } finally {
      locks.delete(lockKey);
    }
  });

  // 3. السحب وإضافة الربح للمحفظة الرئيسية
  app.post('/api/game/:slug/cashout', ...guard, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });

    const slug = String(req.params.slug || 'crash');
    const lockKey = `cash:${slug}:${userId}`;
    if (locks.has(lockKey)) return res.status(429).json({ error: 'الطلب قيد التنفيذ' });
    locks.add(lockKey);

    try {
      const room = await getOrCreateRoom(slug);
      const R = room.R;
      const b = room.bets.get(String(userId));
      if (R.phase !== 'fly' || !b || b.done) return res.status(400).json({ error: 'ما كاين والو تسحب' });

      const m = mult(R, Date.now());
      if (m >= R.crashAt) return res.status(400).json({ error: 'الطائرة تحطمت' });

      const win = await settleBet(room, userId, m);
      res.json({ win, at: Math.floor(m * 100) / 100 });
    } finally {
      locks.delete(lockKey);
    }
  });
}

module.exports = { initUniversalGameEngine };