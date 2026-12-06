const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const bcrypt = require('bcryptjs');
const path = require('path');

let dbInstance = null;

async function initDB() {
  if (dbInstance) return dbInstance;
  dbInstance = await open({
    filename: path.join(__dirname, 'volton.db'),
    driver: sqlite3.Database
  });

  await dbInstance.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      phone TEXT DEFAULT '',
      email_verified INTEGER DEFAULT 0,
      email_verify_code TEXT DEFAULT '',
      phone_verified INTEGER DEFAULT 0,
      language TEXT DEFAULT 'fr',
      display_currency TEXT DEFAULT 'USD',
      ghost_mode INTEGER DEFAULT 0,
      username_changed INTEGER DEFAULT 0,
      two_fa_enabled INTEGER DEFAULT 0,
      vip_xp REAL DEFAULT 0,
      vip_tier TEXT DEFAULT 'Bronze I',
      deposit_wager_required REAL DEFAULT 0,
      deposit_wagered REAL DEFAULT 0,
      referral_code TEXT UNIQUE,
      referred_by INTEGER DEFAULT NULL,
      partner_status TEXT DEFAULT 'none', -- none, pending, approved, revoked
      partner_commission REAL DEFAULT 25.0,
      partner_balance REAL DEFAULT 0,
      partner_total_earned REAL DEFAULT 0,
      is_banned INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_wallets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      currency TEXT NOT NULL,
      balance REAL DEFAULT 0,
      bonus_balance REAL DEFAULT 0,
      vault_balance REAL DEFAULT 0,
      UNIQUE(user_id, currency)
    );

    CREATE TABLE IF NOT EXISTS user_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      promo_id INTEGER DEFAULT NULL,
      title TEXT NOT NULL,
      reward_type TEXT NOT NULL, -- 'free_spins' or 'bonus_cash'
      game_slug TEXT DEFAULT NULL,
      free_spins_left INTEGER DEFAULT 0,
      bonus_amount REAL DEFAULT 0,
      wagering_multiplier REAL DEFAULT 1,
      wagering_required REAL DEFAULT 0,
      wagering_progress REAL DEFAULT 0,
      max_win_cap REAL DEFAULT 0,
      status TEXT DEFAULT 'active', -- active, completed, expired
      expires_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      reward_type TEXT NOT NULL, -- 'free_spins', 'bonus_cash', 'deposit_bonus'
      game_slug TEXT DEFAULT NULL,
      free_spins_count INTEGER DEFAULT 0,
      bonus_amount REAL DEFAULT 0,
      bonus_percent REAL DEFAULT 0,
      min_deposit REAL DEFAULT 0,
      wagering_multiplier REAL DEFAULT 50,
      max_win_cap REAL DEFAULT 50,
      target_audience TEXT DEFAULT 'all', -- 'all', 'depositors', 'non_depositors'
      duration_hours INTEGER DEFAULT 72,
      max_uses INTEGER DEFAULT 1000,
      used_count INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      method_type TEXT NOT NULL, -- 'fiat' or 'crypto'
      method_name TEXT NOT NULL,
      currency TEXT NOT NULL,
      network TEXT DEFAULT '',
      amount REAL NOT NULL,
      usd_equivalent REAL NOT NULL,
      phone TEXT DEFAULT '',
      bank_selected TEXT DEFAULT '',
      sender_name TEXT DEFAULT '',
      sender_rib TEXT DEFAULT '',
      tx_id TEXT DEFAULT '',
      screenshot_url TEXT DEFAULT '',
      bonus_id INTEGER DEFAULT NULL,
      status TEXT DEFAULT 'pending', -- pending, approved, rejected
      admin_note TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS withdrawals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      method_type TEXT NOT NULL, -- 'fiat' or 'crypto'
      method_name TEXT NOT NULL,
      currency TEXT NOT NULL,
      network TEXT DEFAULT '',
      amount REAL NOT NULL,
      fee REAL DEFAULT 0,
      destination TEXT NOT NULL, -- IBAN or Crypto address
      account_holder TEXT DEFAULT '',
      status TEXT DEFAULT 'pending', -- pending, approved, rejected
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL, -- deposit, withdrawal, bonus, casino_bet, sports_bet, sports_win, tip_sent, tip_received, vault_in, vault_out, exchange, affiliate
      currency TEXT NOT NULL,
      amount REAL NOT NULL,
      status TEXT DEFAULT 'completed',
      reference_id TEXT DEFAULT '',
      details TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS casino_bets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      game_slug TEXT NOT NULL,
      game_name TEXT NOT NULL,
      currency TEXT NOT NULL,
      bet_amount REAL NOT NULL,
      multiplier REAL NOT NULL,
      payout REAL NOT NULL,
      server_seed_hash TEXT DEFAULT '',
      client_seed TEXT DEFAULT '',
      nonce INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sports_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sport TEXT NOT NULL, -- 'football' or 'tennis'
      league TEXT NOT NULL,
      home_team TEXT NOT NULL,
      away_team TEXT NOT NULL,
      odd_1 REAL NOT NULL,
      odd_x REAL DEFAULT 0,
      odd_2 REAL NOT NULL,
      start_time TEXT NOT NULL,
      is_live INTEGER DEFAULT 0,
      score TEXT DEFAULT '0 - 0',
      result TEXT DEFAULT NULL,
      status TEXT DEFAULT 'upcoming' -- upcoming, finished
    );

    CREATE TABLE IF NOT EXISTS sports_bets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      bet_type TEXT NOT NULL, -- 'single' or 'multi'
      selections_json TEXT NOT NULL,
      currency TEXT NOT NULL,
      stake REAL NOT NULL,
      total_odds REAL NOT NULL,
      potential_win REAL NOT NULL,
      payout REAL DEFAULT 0,
      status TEXT DEFAULT 'pending', -- pending, won, lost
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS games_catalog (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      provider TEXT DEFAULT 'VoltOn Originals',
      category TEXT NOT NULL, -- 'slots', 'crash', 'live', 'gameshow', 'blackjack', 'roulette', 'baccarat'
      image_color TEXT DEFAULT '#c6f135',
      icon TEXT DEFAULT '🎰',
      rtp REAL DEFAULT 97.5,
      house_edge REAL DEFAULT 2.5,
      min_bet REAL DEFAULT 0.1,
      max_bet REAL DEFAULT 500,
      max_payout REAL DEFAULT 10000,
      is_popular INTEGER DEFAULT 1,
      is_new INTEGER DEFAULT 0,
      has_bonus_buy INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      players_online INTEGER DEFAULT 120
    );

    CREATE TABLE IF NOT EXISTS fiat_methods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      logo_text TEXT NOT NULL,
      currencies TEXT DEFAULT 'MAD,TND,DZD,USD',
      min_amount REAL DEFAULT 100,
      max_amount REAL DEFAULT 20000,
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS fiat_banks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bank_name TEXT NOT NULL,
      beneficiary_name TEXT NOT NULL,
      rib_number TEXT NOT NULL,
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS crypto_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      currency TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      networks_json TEXT NOT NULL,
      addresses_json TEXT NOT NULL,
      min_withdraw REAL DEFAULT 5,
      withdraw_fee REAL DEFAULT 0,
      usd_rate REAL DEFAULT 1,
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS promotions_cms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL, -- 'tirage_en_cours', 'tirage_mega', 'gagnants', 'details'
      title TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      prize_pool TEXT DEFAULT '',
      description TEXT DEFAULT '',
      badge TEXT DEFAULT 'ACTIF',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sponsors_cms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      logo_url TEXT DEFAULT '',
      link_url TEXT DEFAULT '#',
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS partner_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      campaign_name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      clicks INTEGER DEFAULT 0,
      signups INTEGER DEFAULT 0,
      ftds INTEGER DEFAULT 0,
      earnings REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room TEXT DEFAULT 'Global', -- 'Global' or 'Sport'
      username TEXT NOT NULL,
      vip_tier TEXT DEFAULT 'Bronze I',
      message TEXT NOT NULL,
      is_rain INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Seed default platform settings
  const defaultSettings = {
    platform_name: 'VoltOn',
    admin_user: 'NexoAdmin',
    admin_pass_hash: bcrypt.hashSync('VoltOn@2026!', 10),
    min_tip_usd: '10',
    sports_max_bet: '500',
    sports_max_payout: '5000',
    whatsapp_url: 'https://whatsapp.com/channel/volton',
    telegram_url: 'https://t.me/volton_official',
    twitter_url: 'https://x.com/volton_casino',
    instagram_url: 'https://instagram.com/volton_casino',
    app_download_url: '#download-apk',
    referral_commission_pct: '20'
  };

  for (const [k, v] of Object.entries(defaultSettings)) {
    await dbInstance.run("INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)", [k, v]);
  }

  // Seed Crypto Currencies (Only popular ones requested by user)
  const cryptos = [
    {
      currency: 'USDT',
      name: 'Tether USD',
      networks: ['TRON', 'BNB SmartChain', 'Polygon', 'Ethereum', 'Solana'],
      addresses: {
        'TRON': 'TY3HK7aLGuJ2ApU4BEpx9reDs2HBkStsdB',
        'BNB SmartChain': '0x8F4a91C2eB773A109dD4e31902bC7A1109eF4412',
        'Polygon': '0x8F4a91C2eB773A109dD4e31902bC7A1109eF4412',
        'Ethereum': '0x8F4a91C2eB773A109dD4e31902bC7A1109eF4412',
        'Solana': '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
      },
      min_withdraw: 10,
      withdraw_fee: 0,
      usd_rate: 1.0
    },
    {
      currency: 'TRX',
      name: 'TRON',
      networks: ['TRON'],
      addresses: { 'TRON': 'TY3HK7aLGuJ2ApU4BEpx9reDs2HBkStsdB' },
      min_withdraw: 20,
      withdraw_fee: 0,
      usd_rate: 0.24
    },
    {
      currency: 'BTC',
      name: 'Bitcoin',
      networks: ['Bitcoin'],
      addresses: { 'Bitcoin': 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' },
      min_withdraw: 0.0002,
      withdraw_fee: 0.00005,
      usd_rate: 94500.0
    },
    {
      currency: 'ETH',
      name: 'Ethereum',
      networks: ['Ethereum'],
      addresses: { 'Ethereum': '0x8F4a91C2eB773A109dD4e31902bC7A1109eF4412' },
      min_withdraw: 0.005,
      withdraw_fee: 0,
      usd_rate: 3350.0
    },
    {
      currency: 'BNB',
      name: 'BNB SmartChain',
      networks: ['BNB SmartChain'],
      addresses: { 'BNB SmartChain': '0x8F4a91C2eB773A109dD4e31902bC7A1109eF4412' },
      min_withdraw: 0.02,
      withdraw_fee: 0,
      usd_rate: 640.0
    },
    {
      currency: 'SOL',
      name: 'Solana',
      networks: ['Solana'],
      addresses: { 'Solana': '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' },
      min_withdraw: 0.05,
      withdraw_fee: 0,
      usd_rate: 195.0
    },
    {
      currency: 'LTC',
      name: 'Litecoin',
      networks: ['Litecoin'],
      addresses: { 'Litecoin': 'ltc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el' },
      min_withdraw: 0.1,
      withdraw_fee: 0,
      usd_rate: 105.0
    },
    {
      currency: 'DOGE',
      name: 'Dogecoin',
      networks: ['Dogecoin'],
      addresses: { 'Dogecoin': 'D8vFz4p1L37jdg9xYq2sK1mN8pQ4rT6wXy' },
      min_withdraw: 30,
      withdraw_fee: 0,
      usd_rate: 0.36
    },
    {
      currency: 'USDC',
      name: 'USD Coin',
      networks: ['TRON'],
      addresses: { 'TRON': 'TY3HK7aLGuJ2ApU4BEpx9reDs2HBkStsdB' },
      min_withdraw: 10,
      withdraw_fee: 0,
      usd_rate: 1.0
    },
    {
      currency: 'EURC',
      name: 'Euro Coin',
      networks: ['Ethereum'],
      addresses: { 'Ethereum': '0x8F4a91C2eB773A109dD4e31902bC7A1109eF4412' },
      min_withdraw: 10,
      withdraw_fee: 0,
      usd_rate: 1.08
    }
  ];

  for (const c of cryptos) {
    await dbInstance.run(
      `INSERT OR IGNORE INTO crypto_settings (currency, name, networks_json, addresses_json, min_withdraw, withdraw_fee, usd_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [c.currency, c.name, JSON.stringify(c.networks), JSON.stringify(c.addresses), c.min_withdraw, c.withdraw_fee, c.usd_rate]
    );
  }

  // Seed Fiat Methods & Banks
  const fiatCount = await dbInstance.get("SELECT COUNT(*) as cnt FROM fiat_methods");
  if (fiatCount.cnt === 0) {
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('Bank Transfer', 'BANK TRANSFER', 'MAD,TND,DZD,USD', 100, 20000)");
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('CashPlus', 'CASHPLUS', 'MAD', 50, 5000)");
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('Visa / Mastercard', 'VISA', 'MAD,TND,DZD,USD', 130, 5000)");
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('Mobile Wallet (Jibi / Inwi)', 'MOBILE WALLET', 'MAD,TND,DZD', 100, 5000)");
  }

  const bankCount = await dbInstance.get("SELECT COUNT(*) as cnt FROM fiat_banks");
  if (bankCount.cnt === 0) {
    await dbInstance.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ('CIH Bank', 'VOLTON DIGITAL SERVICES', '230 780 4591827364500123 88')");
    await dbInstance.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ('BMCE / Bank of Africa', 'VOLTON PAY MAROC', '011 780 0000192837465512 41')");
    await dbInstance.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ('Attijariwafa Bank', 'VOLTON COMMERCE SARL', '007 780 0009182736450918 15')");
  }

  // Seed Games Catalog
  const gameCount = await dbInstance.get("SELECT COUNT(*) as cnt FROM games_catalog");
  if (gameCount.cnt === 0) {
    const games = [
      { slug: 'volt-crash', name: 'VOLT CRASH', provider: 'VoltOn Originals', category: 'crash', image_color: 'linear-gradient(135deg,#ff512f,#dd2476)', icon: '🚀', rtp: 98.5, house_edge: 1.5, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 248 },
      { slug: 'gates-of-volt', name: 'GATES OF VOLT', provider: 'VoltOn Slots', category: 'slots', image_color: 'linear-gradient(135deg,#f7971e,#ffd200)', icon: '⚡', rtp: 96.8, house_edge: 3.2, is_popular: 1, is_new: 1, has_bonus_buy: 1, players_online: 412 },
      { slug: 'volt-mines', name: 'VOLT MINES', provider: 'VoltOn Originals', category: 'crash', image_color: 'linear-gradient(135deg,#00b09b,#96c93d)', icon: '💎', rtp: 99.0, house_edge: 1.0, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 189 },
      { slug: 'sweet-volt-1000', name: 'SWEET VOLT 1000', provider: 'VoltOn Slots', category: 'slots', image_color: 'linear-gradient(135deg,#ff6a88,#ff99ac)', icon: '🍭', rtp: 96.5, house_edge: 3.5, is_popular: 1, is_new: 1, has_bonus_buy: 1, players_online: 534 },
      { slug: 'chicken-volt-2', name: 'CHICKEN VOLT 2', provider: 'VoltOn Originals', category: 'crash', image_color: 'linear-gradient(135deg,#f12711,#f5af19)', icon: '🐔', rtp: 97.5, house_edge: 2.5, is_popular: 1, is_new: 1, has_bonus_buy: 0, players_online: 165 },
      { slug: 'volt-dice', name: 'VOLT DICE', provider: 'VoltOn Originals', category: 'crash', image_color: 'linear-gradient(135deg,#4776E6,#8E54E9)', icon: '🎲', rtp: 99.0, house_edge: 1.0, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 143 },
      { slug: 'volt-plinko', name: 'VOLT PLINKO', provider: 'VoltOn Originals', category: 'crash', image_color: 'linear-gradient(135deg,#11998e,#38ef7d)', icon: '🟢', rtp: 98.0, house_edge: 2.0, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 210 },
      { slug: 'volt-roulette', name: 'VOLT ROULETTE LIVE', provider: 'VoltOn Live', category: 'roulette', image_color: 'linear-gradient(135deg,#cb2d3e,#ef473a)', icon: '🎡', rtp: 97.3, house_edge: 2.7, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 318 },
      { slug: 'sugar-volt-rush', name: 'SUGAR VOLT RUSH', provider: 'VoltOn Slots', category: 'slots', image_color: 'linear-gradient(135deg,#834d9b,#d04ed6)', icon: '🍬', rtp: 96.6, house_edge: 3.4, is_popular: 1, is_new: 0, has_bonus_buy: 1, players_online: 295 },
      { slug: 'volt-blackjack', name: 'BLACKJACK ELITE', provider: 'VoltOn Live', category: 'blackjack', image_color: 'linear-gradient(135deg,#232526,#414345)', icon: '🃏', rtp: 99.2, house_edge: 0.8, is_popular: 0, is_new: 0, has_bonus_buy: 0, players_online: 98 },
      { slug: 'volt-baccarat', name: 'BACCARA VIP', provider: 'VoltOn Live', category: 'baccarat', image_color: 'linear-gradient(135deg,#b79891,#94716b)', icon: '👑', rtp: 98.9, house_edge: 1.1, is_popular: 0, is_new: 0, has_bonus_buy: 0, players_online: 74 },
      { slug: 'mega-volt-wheel', name: 'MEGA VOLT SHOW', provider: 'VoltOn TV', category: 'gameshow', image_color: 'linear-gradient(135deg,#fc4a1a,#f7b733)', icon: '🎪', rtp: 96.5, house_edge: 3.5, is_popular: 0, is_new: 1, has_bonus_buy: 0, players_online: 184 }
    ];
    for (const g of games) {
      await dbInstance.run(
        `INSERT INTO games_catalog (slug, name, provider, category, image_color, icon, rtp, house_edge, is_popular, is_new, has_bonus_buy, players_online)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [g.slug, g.name, g.provider, g.category, g.image_color, g.icon, g.rtp, g.house_edge, g.is_popular, g.is_new, g.has_bonus_buy, g.players_online]
      );
    }
  }

  // Seed Default Promo Codes & Deposit Bonuses
  const promoCount = await dbInstance.get("SELECT COUNT(*) as cnt FROM promo_codes");
  if (promoCount.cnt === 0) {
    await dbInstance.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES ('VOLT5SPINS', '5 Free Spins - Gates of Volt', '5 tours gratuits sur Gates of Volt !', 'free_spins', 'gates-of-volt', 5, 0, 0, 0, 50, 25, 'all', 72)`
    );
    await dbInstance.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES ('WELCOME100', 'Bonus de Bienvenue 100%', 'Bonus de rechargement jusqu\'à 500$ sur votre dépôt', 'deposit_bonus', NULL, 0, 0, 100, 10, 40, 500, 'non_depositors', 168)`
    );
  }

  // Seed Promotions CMS
  const cmsCount = await dbInstance.get("SELECT COUNT(*) as cnt FROM promotions_cms");
  if (cmsCount.cnt === 0) {
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('tirage_en_cours', 'Tirage Hebdomadaire VoltOn', 'Chaque mise de 10$ vous donne 1 ticket de participation', '$50,000 USDT', 'Participez automatiquement en jouant sur les machines à sous et jeux originaux VoltOn.', 'EN COURS')");
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('tirage_mega', 'Tirage au Sort Méga Mensuel', 'Grand tirage VIP avec 100 gagnants garantis', '$250,000 USDT', 'Plus votre niveau Elite Club est élevé, plus vous accumulez de tickets Méga.', 'MÉGA')");
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('gagnants', 'Gagnants des Tirages Précédents', 'Liste officielle vérifiée par Provably Fair', '$50,000 Distribués', '1er: User_9482 ($15,000) • 2ème: AtlasKing ($8,500) • 3ème: CryptoLion ($5,000)', 'VÉRIFIÉ')");
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('details', 'Détails & Règlement du Tirage', 'Transparence totale et tirage cryptographique', '100% Équitable', 'Les gagnants sont crédités instantanément en USDT sans aucune exigence de mise supplémentaire.', 'RÈGLES')");
  }

  // Seed Community Chat
  const chatCount = await dbInstance.get("SELECT COUNT(*) as cnt FROM chat_messages");
  if (chatCount.cnt === 0) {
    const msgs = [
      ['Global', 'VoltAdmin', 'Diamond', 'Bienvenue sur VoltOn ! Bonne chance à tous ⚡🔥'],
      ['Global', 'AtlasBet99', 'Gold II', 'Gates of Volt vient de lâcher un x240 !'],
      ['Global', 'Simo_BM', 'Silver I', 'Les retraits USDT TRON sont ultra rapides 🚀'],
      ['Sport', 'Madridista_MA', 'Gold I', 'Real Madrid vs Man City ce soir va être incroyable ⚽'],
      ['Sport', 'TennisPro', 'Bronze III', 'Alcaraz cote 1.92 très solide aujourd\'hui 🎾']
    ];
    for (const [room, u, tier, m] of msgs) {
      await dbInstance.run("INSERT INTO chat_messages (room, username, vip_tier, message) VALUES (?, ?, ?, ?)", [room, u, tier, m]);
    }
  }

  return dbInstance;
}

module.exports = { initDB };
