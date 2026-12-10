// universal-game-engine.js — محرك موحّد لكل ألعاب الكراش والسلوط المضافة من لوحة التحكم
const crypto = require('crypto');

function initUniversalGameEngine(app, options = {}) {
  const {
    authMiddleware,
    getUserId = (req) => req.user?.id || req.userId || null,
    getGameBySlug,  // async (slug) => ({ slug, rtp, max_bet, max_win, min_bet, is_active, category, categories, custom_html })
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
    if (r < edge) return 1.00;
    return Math.min(1000, Math.max(1.01, Math.floor((100 * (1 - edge)) / (1 - r)) / 100));
  }

  // قراءة إعدادات اللعبة من لوحة التحكم (RTP, Max Bet, Max Win, Min Bet)
  async function getGameLimits(slug) {
    let rtp = 96;
    let minBet = 0.1;
    let maxBet = 10000;
    let maxWin = 50000;
    let isActive = true;

    if (typeof getGameBySlug === 'function') {
      const g = await getGameBySlug(slug).catch(() => null);
      if (g) {
        if (Number(g.is_active) === 0) isActive = false;
        if (g.rtp != null && Number(g.rtp) > 0) rtp = Number(g.rtp);
        if (g.min_bet != null && Number(g.min_bet) > 0) minBet = Number(g.min_bet);
        if (g.max_bet != null && Number(g.max_bet) > 0) maxBet = Number(g.max_bet);
        if (g.max_win != null && Number(g.max_win) > 0) maxWin = Number(g.max_win);
      }
    }

    const edge = Math.min(0.60, Math.max(0.01, (100 - rtp) / 100));
    return { rtp, edge, minBet, maxBet, maxWin, isActive };
  }

  async function startRound(room) {
    const limits = await getGameLimits(room.slug);
    room.limits = limits;
    room.edge = limits.edge;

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
    const limits = await getGameLimits(slug);
    const room = {
      slug,
      limits,
      edge: limits.edge,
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
    const maxWinCap = room.limits?.maxWin || 50000;
    const safeMult = Math.min(m, room.R.crashAt);
    b.at = Math.floor(safeMult * 100) / 100;
    // تطبيق سقف أقصى ربح (Max Win) المحدد في لوحة التحكم
    b.win = Math.min(maxWinCap, Math.floor(b.amount * safeMult * 100) / 100);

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
        const maxWinCap = room.limits?.maxWin || 50000;

        for (const [, b] of room.bets) {
          if (!b.done) {
            // سحب تلقائي إذا وصل للهدف أو إذا بلغ سقف أقصى ربح مسموح به
            const hitAuto = b.auto && b.auto <= R.crashAt && m >= b.auto;
            const hitMaxWin = (b.amount * m) >= maxWinCap;
            if (hitAuto || hitMaxWin) {
              const targetM = hitAuto ? b.auto : (maxWinCap / b.amount);
              settleBet(room, b.userId, targetM);
            }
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

  // 1. حالة الجولة والحدود والرصيد الحقيقي من المحفظة الرئيسية لأي لعبة كراش
  app.get('/api/game/:slug/state', ...guard, async (req, res) => {
    try {
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });

      const slug = String(req.params.slug || 'crash');
      const limits = await getGameLimits(slug);
      if (!limits.isActive) {
        return res.status(403).json({ error: 'هذه اللعبة غير مفعلة حالياً' });
      }

      const room = await getOrCreateRoom(slug);
      room.limits = limits;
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
        limits: {
          rtp: limits.rtp,
          minBet: limits.minBet,
          maxBet: limits.maxBet,
          maxWin: limits.maxWin,
        },
        bet: b ? { amount: b.amount, auto: b.auto, done: b.done, win: b.done ? b.win : 0, at: b.at || 0 } : null,
      });
    } catch (e) {
      res.status(500).json({ error: 'خطأ في السيرفر' });
    }
  });

  // 2. تسجيل رهان وخصمه من المحفظة الرئيسية مع احترام أقصى رهان من لوحة التحكم
  app.post('/api/game/:slug/bet', ...guard, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });

    const slug = String(req.params.slug || 'crash');
    const lockKey = `bet:${slug}:${userId}`;
    if (locks.has(lockKey)) return res.status(429).json({ error: 'الطلب قيد التنفيذ' });
    locks.add(lockKey);

    try {
      const limits = await getGameLimits(slug);
      if (!limits.isActive) return res.status(403).json({ error: 'هذه اللعبة غير مفعلة حالياً' });

      const room = await getOrCreateRoom(slug);
      room.limits = limits;
      const R = room.R;
      const key = String(userId);
      const amount = Math.round(Number(req.body?.amount) * 100) / 100;
      const autoVal = Number(req.body?.auto) >= 1.01 ? Number(req.body.auto) : 0;

      if (R.phase !== 'wait') return res.status(400).json({ error: 'الرهان سد فهاد الجولة' });
      if (room.bets.has(key)) return res.status(400).json({ error: 'عندك رهان مسجل فهاد الجولة' });
      if (!(amount >= limits.minBet && amount <= limits.maxBet)) {
        return res.status(400).json({ error: `الرهان المسموح ما بين ${limits.minBet} و ${limits.maxBet}` });
      }

      const rid = R.id;
      room.bets.set(key, { userId, amount, auto: autoVal, done: false, win: 0, at: 0 });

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

  // 4. محرك موحّد لأي لعبة سلوط (Slots) مضافة من لوحة التحكم (يخضع لـ RTP, Max Bet, Max Win)
  app.post('/api/game/:slug/spin', ...guard, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'سجل الدخول أولاً' });

    const slug = String(req.params.slug || 'slot');
    const lockKey = `spin:${slug}:${userId}`;
    if (locks.has(lockKey)) return res.status(429).json({ error: 'الطلب قيد التنفيذ' });
    locks.add(lockKey);

    try {
      const limits = await getGameLimits(slug);
      if (!limits.isActive) return res.status(403).json({ error: 'هذه اللعبة غير مفعلة حالياً' });

      const amount = Math.round(Number(req.body?.amount) * 100) / 100;
      if (!(amount >= limits.minBet && amount <= limits.maxBet)) {
        return res.status(400).json({ error: `الرهان المسموح ما بين ${limits.minBet} و ${limits.maxBet}` });
      }

      const spinId = crypto.randomUUID();
      let balanceAfterBet;
      try {
        balanceAfterBet = await walletAdapter.debit(userId, amount, `slot:${slug}:${spinId}:${userId}:bet`);
      } catch (err) {
        return res.status(400).json({ error: err.message || 'الرصيد ما كافيش' });
      }

      // حساب نتيجة السلوط بناءً على RTP المحدد في لوحة التحكم
      const r = crypto.randomBytes(4).readUInt32BE(0) / 2 ** 32;
      const rtpRatio = limits.rtp / 100;
      let multWin = 0;

      // توزيع أرباح متوازن يحترم الـ RTP
      if (r < 0.015 * rtpRatio) multWin = 15;
      else if (r < 0.055 * rtpRatio) multWin = 5;
      else if (r < 0.16 * rtpRatio) multWin = 2.2;
      else if (r < 0.36 * rtpRatio) multWin = 1.25;

      const rawWin = Math.floor(amount * multWin * 100) / 100;
      const win = Math.min(limits.maxWin, rawWin);
      let finalBalance = balanceAfterBet;

      if (win > 0) {
        finalBalance = await walletAdapter.credit(userId, win, `slot:${slug}:${spinId}:${userId}:win`);
      }
      if (typeof onBalanceUpdate === 'function') onBalanceUpdate(userId, finalBalance);

      res.json({
        ok: true,
        win,
        multiplier: multWin,
        balance: Number(finalBalance || 0),
        limits: { rtp: limits.rtp, maxBet: limits.maxBet, maxWin: limits.maxWin },
      });
    } finally {
      locks.delete(lockKey);
    }
  });
}

module.exports = { initUniversalGameEngine };