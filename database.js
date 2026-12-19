const { Pool, types } = require('pg');
const bcrypt = require('bcryptjs');
const { AsyncLocalStorage } = require('node:async_hooks');
const transactionContext = new AsyncLocalStorage();
const queryClient=()=>transactionContext.getStore()?.client||pool;

// تحويل BIGINT (مثل نتائج COUNT و SUM) إلى أرقام JavaScript تلقائياً
types.setTypeParser(20, (val) => parseInt(val, 10));

let pool = null;
let dbInstance = null;

function normalizeParams(args) {
  if (args.length === 0) return [];
  if (args.length === 1 && Array.isArray(args[0])) return args[0];
  return args;
}

// تحويل استعلامات SQLite تلقائياً لتعمل بدون أخطاء على PostgreSQL
function formatSQL(sql) {
  let index = 0;
  let formatted = '';
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    if (char === "'" && sql[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      formatted += char;
    } else if (char === '?' && !inSingleQuote) {
      index++;
      formatted += `$${index}`;
    } else {
      formatted += char;
    }
  }

  // تحويل INSERT OR IGNORE إلى ON CONFLICT DO NOTHING
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO/i.test(formatted)) {
    formatted = formatted.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO/i, 'INSERT INTO');
    if (!/ON\s+CONFLICT/i.test(formatted)) {
      formatted = formatted.replace(/;\s*$/, '') + ' ON CONFLICT DO NOTHING';
    }
  }

  // تحويل دوال SQLite الشائعة إلى ما يقابلها في PostgreSQL
  formatted = formatted.replace(/\bMAX\s*\(\s*0\s*,/gi, 'GREATEST(0,');
  formatted = formatted.replace(/datetime\(\s*'now'\s*\)/gi, 'CURRENT_TIMESTAMP');

  return formatted;
}

async function initDB() {
  if (dbInstance) return dbInstance;

  if (!process.env.DATABASE_URL) {
    throw new Error('❌ متغير DATABASE_URL غير موجود في إعدادات Render Environment!');
  }

  const needsSSL =
    process.env.DATABASE_URL.includes('.render.com') ||
    process.env.DATABASE_URL.includes('sslmode=require');

  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: needsSSL ? { rejectUnauthorized: false } : false
  });

  // اختبار الاتصال بقاعدة البيانات فوراً
  await pool.query('SELECT 1');
  console.log('✅ Connected to PostgreSQL successfully');

  dbInstance = {
    pool,
    deferAfterCommit(fn){
      const ctx=transactionContext.getStore();
      if(!ctx)return false;
      ctx.after.push(fn);return true;
    },
    async transaction(fn) {
      if(transactionContext.getStore())return fn();
      const client=await pool.connect(), after=[];
      let result;
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '8s'");
        await client.query("SET LOCAL statement_timeout = '25s'");
        // Serialize ledger writers across worker processes; all participants share this lock.
        await client.query('SELECT pg_advisory_xact_lock(84723019)');
        result=await transactionContext.run({client,after},fn);
        if((await client.query('COMMIT')).command!=='COMMIT')throw new Error('TRANSACTION_NOT_COMMITTED');
      }catch(e){
        try{await client.query('ROLLBACK')}catch{}
        throw e;
      }finally{client.release()}
      for(const cb of after){try{cb()}catch{}}
      return result;
    },
    async query(sql, ...args) {
      const params = normalizeParams(args);
      const pgSql = formatSQL(sql);
      return await queryClient().query(pgSql, params);
    },
    async get(sql, ...args) {
      const params = normalizeParams(args);
      const pgSql = formatSQL(sql);
      const res = await queryClient().query(pgSql, params);
      return res.rows[0];
    },
    async all(sql, ...args) {
      const params = normalizeParams(args);
      const pgSql = formatSQL(sql);
      const res = await queryClient().query(pgSql, params);
      return res.rows;
    },
    async run(sql, ...args) {
      const params = normalizeParams(args);
      let pgSql = formatSQL(sql);
      const isInsert = /^\s*INSERT\s+INTO/i.test(pgSql);
      if (isInsert && !/RETURNING\s+/i.test(pgSql)) {
        pgSql = pgSql.replace(/;\s*$/, '') + ' RETURNING *';
      }
      const res = await queryClient().query(pgSql, params);
      return {
        lastID: res.rows && res.rows[0] && res.rows[0].id ? res.rows[0].id : null,
        changes: res.rowCount
      };
    },
    async exec(sql) {
      await queryClient().query(sql);
    }
  };

  // ================= 1. إنشاء جميع الجداول (28 جدولاً متكاملاً) =================
  const tables = [
    {
      name: 'users',
      sql: `CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        plain_password TEXT DEFAULT '',
        phone TEXT DEFAULT '',
        email_verified INTEGER DEFAULT 0,
        email_verify_code TEXT DEFAULT '',
        phone_verified INTEGER DEFAULT 0,
        language TEXT DEFAULT 'fr',
        display_currency TEXT DEFAULT 'USD',
        avatar_url TEXT DEFAULT '',
        ghost_mode INTEGER DEFAULT 0,
        username_changed INTEGER DEFAULT 0,
        two_fa_enabled INTEGER DEFAULT 0,
        vip_xp DOUBLE PRECISION DEFAULT 0,
        vip_tier TEXT DEFAULT 'Bronze I',
        deposit_wager_required DOUBLE PRECISION DEFAULT 0,
        deposit_wagered DOUBLE PRECISION DEFAULT 0,
        bonus_wager_required DOUBLE PRECISION DEFAULT 0,
        withdraw_enabled INTEGER DEFAULT 1,
        referral_code TEXT UNIQUE,
        referred_by INTEGER DEFAULT NULL,
        partner_status TEXT DEFAULT 'none',
        partner_commission DOUBLE PRECISION DEFAULT 25.0,
        partner_balance DOUBLE PRECISION DEFAULT 0,
        partner_total_earned DOUBLE PRECISION DEFAULT 0,
        last_ip TEXT DEFAULT '',
        register_ip TEXT DEFAULT '',
        device_fingerprint TEXT DEFAULT '',
        last_login TIMESTAMP DEFAULT NULL,
        is_banned INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'admins',
      sql: `CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        email TEXT DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT DEFAULT 'superadmin',
        is_primary INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        last_login TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'user_wallets',
      sql: `CREATE TABLE IF NOT EXISTS user_wallets (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        currency TEXT NOT NULL,
        balance DOUBLE PRECISION DEFAULT 0,
        bonus_balance DOUBLE PRECISION DEFAULT 0,
        vault_balance DOUBLE PRECISION DEFAULT 0,
        UNIQUE(user_id, currency)
      );`
    },
    {
      name: 'user_rewards',
      sql: `CREATE TABLE IF NOT EXISTS user_rewards (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        promo_id INTEGER DEFAULT NULL,
        title TEXT NOT NULL,
        reward_type TEXT NOT NULL,
        game_slug TEXT DEFAULT NULL,
        free_spins_left INTEGER DEFAULT 0,
        bonus_amount DOUBLE PRECISION DEFAULT 0,
        wagering_multiplier DOUBLE PRECISION DEFAULT 1,
        wagering_required DOUBLE PRECISION DEFAULT 0,
        wagering_progress DOUBLE PRECISION DEFAULT 0,
        max_win_cap DOUBLE PRECISION DEFAULT 0,
        status TEXT DEFAULT 'active',
        expires_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'promo_codes',
      sql: `CREATE TABLE IF NOT EXISTS promo_codes (
        id SERIAL PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        reward_type TEXT NOT NULL,
        game_slug TEXT DEFAULT NULL,
        free_spins_count INTEGER DEFAULT 0,
        bonus_amount DOUBLE PRECISION DEFAULT 0,
        bonus_percent DOUBLE PRECISION DEFAULT 0,
        min_deposit DOUBLE PRECISION DEFAULT 0,
        wagering_multiplier DOUBLE PRECISION DEFAULT 50,
        max_win_cap DOUBLE PRECISION DEFAULT 50,
        target_audience TEXT DEFAULT 'all',
        duration_hours INTEGER DEFAULT 72,
        max_uses INTEGER DEFAULT 1000,
        used_count INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'promo_claims',
      sql: `CREATE TABLE IF NOT EXISTS promo_claims (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        promo_id INTEGER NOT NULL,
        code TEXT NOT NULL,
        reward_id INTEGER DEFAULT NULL,
        claimed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, promo_id)
      );`
    },
    {
      name: 'deposits',
      sql: `CREATE TABLE IF NOT EXISTS deposits (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        method_type TEXT NOT NULL,
        method_name TEXT NOT NULL,
        currency TEXT NOT NULL,
        network TEXT DEFAULT '',
        amount DOUBLE PRECISION NOT NULL,
        usd_equivalent DOUBLE PRECISION NOT NULL,
        phone TEXT DEFAULT '',
        bank_selected TEXT DEFAULT '',
        sender_name TEXT DEFAULT '',
        sender_rib TEXT DEFAULT '',
        tx_id TEXT DEFAULT '',
        screenshot_url TEXT DEFAULT '',
        bonus_id INTEGER DEFAULT NULL,
        status TEXT DEFAULT 'pending',
        admin_note TEXT DEFAULT '',
        processed_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'withdrawals',
      sql: `CREATE TABLE IF NOT EXISTS withdrawals (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        method_type TEXT NOT NULL,
        method_name TEXT NOT NULL,
        currency TEXT NOT NULL,
        network TEXT DEFAULT '',
        amount DOUBLE PRECISION NOT NULL,
        fee DOUBLE PRECISION DEFAULT 0,
        destination TEXT NOT NULL,
        account_holder TEXT DEFAULT '',
        tx_hash TEXT DEFAULT '',
        status TEXT DEFAULT 'pending',
        admin_note TEXT DEFAULT '',
        processed_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'transactions',
      sql: `CREATE TABLE IF NOT EXISTS transactions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        currency TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        status TEXT DEFAULT 'completed',
        reference_id TEXT DEFAULT '',
        details TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'casino_bets',
      sql: `CREATE TABLE IF NOT EXISTS casino_bets (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        game_slug TEXT NOT NULL,
        game_name TEXT NOT NULL,
        currency TEXT NOT NULL,
        bet_amount DOUBLE PRECISION NOT NULL,
        multiplier DOUBLE PRECISION NOT NULL,
        payout DOUBLE PRECISION NOT NULL,
        server_seed_hash TEXT DEFAULT '',
        client_seed TEXT DEFAULT '',
        nonce INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'user_seeds',
      sql: `CREATE TABLE IF NOT EXISTS user_seeds (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        server_seed TEXT NOT NULL,
        server_seed_hash TEXT NOT NULL,
        client_seed TEXT NOT NULL,
        nonce INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        revealed_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'sports_matches',
      sql: `CREATE TABLE IF NOT EXISTS sports_matches (
        id SERIAL PRIMARY KEY,
        sport TEXT NOT NULL,
        league TEXT NOT NULL,
        home_team TEXT NOT NULL,
        away_team TEXT NOT NULL,
        odd_1 DOUBLE PRECISION NOT NULL,
        odd_x DOUBLE PRECISION DEFAULT 0,
        odd_2 DOUBLE PRECISION NOT NULL,
        start_time TEXT NOT NULL,
        is_live INTEGER DEFAULT 0,
        score TEXT DEFAULT '0 - 0',
        result TEXT DEFAULT NULL,
        status TEXT DEFAULT 'upcoming'
      );`
    },
    {
      name: 'sports_bets',
      sql: `CREATE TABLE IF NOT EXISTS sports_bets (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        bet_type TEXT NOT NULL,
        selections_json TEXT NOT NULL,
        currency TEXT NOT NULL,
        stake DOUBLE PRECISION NOT NULL,
        total_odds DOUBLE PRECISION NOT NULL,
        potential_win DOUBLE PRECISION NOT NULL,
        payout DOUBLE PRECISION DEFAULT 0,
        status TEXT DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'games_catalog',
      sql: `CREATE TABLE IF NOT EXISTS games_catalog (
        id SERIAL PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        provider TEXT DEFAULT 'NexoBet Originals',
        category TEXT NOT NULL,
        image_url TEXT DEFAULT '',
        image_color TEXT DEFAULT '#c6f135',
        icon TEXT DEFAULT '🎰',
        description TEXT DEFAULT '',
        rtp DOUBLE PRECISION DEFAULT 97.5,
        house_edge DOUBLE PRECISION DEFAULT 2.5,
        min_bet DOUBLE PRECISION DEFAULT 0.1,
        max_bet DOUBLE PRECISION DEFAULT 500,
        max_payout DOUBLE PRECISION DEFAULT 10000,
        is_popular INTEGER DEFAULT 1,
        is_new INTEGER DEFAULT 0,
        has_bonus_buy INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        players_online INTEGER DEFAULT 120
      );`
    },
    {
      name: 'fiat_methods',
      sql: `CREATE TABLE IF NOT EXISTS fiat_methods (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        logo_text TEXT NOT NULL,
        currencies TEXT DEFAULT 'MAD,TND,DZD,USD',
        method_direction TEXT DEFAULT 'both',
        min_amount DOUBLE PRECISION DEFAULT 100,
        max_amount DOUBLE PRECISION DEFAULT 20000,
        fee_percent DOUBLE PRECISION DEFAULT 0,
        instructions TEXT DEFAULT '',
        is_active INTEGER DEFAULT 1
      );`
    },
    {
      name: 'fiat_banks',
      sql: `CREATE TABLE IF NOT EXISTS fiat_banks (
        id SERIAL PRIMARY KEY,
        bank_name TEXT NOT NULL,
        beneficiary_name TEXT NOT NULL,
        rib_number TEXT NOT NULL,
        is_active INTEGER DEFAULT 1
      );`
    },
    {
      name: 'crypto_settings',
      sql: `CREATE TABLE IF NOT EXISTS crypto_settings (
        id SERIAL PRIMARY KEY,
        currency TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        networks_json TEXT NOT NULL,
        addresses_json TEXT NOT NULL,
        min_withdraw DOUBLE PRECISION DEFAULT 5,
        withdraw_fee DOUBLE PRECISION DEFAULT 0,
        usd_rate DOUBLE PRECISION DEFAULT 1,
        is_active INTEGER DEFAULT 1
      );`
    },
    {
      name: 'promotions_cms',
      sql: `CREATE TABLE IF NOT EXISTS promotions_cms (
        id SERIAL PRIMARY KEY,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT DEFAULT '',
        prize_pool TEXT DEFAULT '',
        description TEXT DEFAULT '',
        image_url TEXT DEFAULT '',
        cta_text TEXT DEFAULT '',
        cta_link TEXT DEFAULT '',
        badge TEXT DEFAULT 'ACTIF',
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'sponsors_cms',
      sql: `CREATE TABLE IF NOT EXISTS sponsors_cms (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        subtitle TEXT DEFAULT '',
        logo_url TEXT DEFAULT '',
        link_url TEXT DEFAULT '#',
        is_active INTEGER DEFAULT 1
      );`
    },
    {
      name: 'partner_links',
      sql: `CREATE TABLE IF NOT EXISTS partner_links (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        campaign_name TEXT NOT NULL,
        slug TEXT UNIQUE NOT NULL,
        clicks INTEGER DEFAULT 0,
        signups INTEGER DEFAULT 0,
        ftds INTEGER DEFAULT 0,
        earnings DOUBLE PRECISION DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'partner_requests',
      sql: `CREATE TABLE IF NOT EXISTS partner_requests (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        username TEXT DEFAULT '',
        email TEXT DEFAULT '',
        telegram TEXT DEFAULT '',
        traffic_source TEXT DEFAULT '',
        monthly_volume TEXT DEFAULT '',
        message TEXT DEFAULT '',
        commission_rate DOUBLE PRECISION DEFAULT 25.0,
        status TEXT DEFAULT 'pending',
        admin_note TEXT DEFAULT '',
        reviewed_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'chat_messages',
      sql: `CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        user_id INTEGER DEFAULT NULL,
        room TEXT DEFAULT 'Global',
        username TEXT NOT NULL,
        vip_tier TEXT DEFAULT 'Bronze I',
        message TEXT NOT NULL,
        type TEXT DEFAULT 'message',
        is_admin INTEGER DEFAULT 0,
        is_rain INTEGER DEFAULT 0,
        is_drop INTEGER DEFAULT 0,
        drop_amount DOUBLE PRECISION DEFAULT 0,
        max_users INTEGER DEFAULT 0,
        claimed_by_json TEXT DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'support_tickets',
      sql: `CREATE TABLE IF NOT EXISTS support_tickets (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        username TEXT DEFAULT '',
        email TEXT DEFAULT '',
        subject TEXT DEFAULT 'طلب مساعدة',
        category TEXT DEFAULT 'general',
        status TEXT DEFAULT 'open',
        priority TEXT DEFAULT 'normal',
        unread_admin INTEGER DEFAULT 1,
        unread_user INTEGER DEFAULT 0,
        last_message TEXT DEFAULT '',
        last_message_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'support_messages',
      sql: `CREATE TABLE IF NOT EXISTS support_messages (
        id SERIAL PRIMARY KEY,
        ticket_id INTEGER NOT NULL,
        sender_type TEXT NOT NULL,
        sender_id INTEGER DEFAULT NULL,
        sender_name TEXT DEFAULT '',
        message TEXT NOT NULL,
        attachment_url TEXT DEFAULT '',
        is_read INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'security_logs',
      sql: `CREATE TABLE IF NOT EXISTS security_logs (
        id SERIAL PRIMARY KEY,
        user_id INTEGER DEFAULT NULL,
        username TEXT DEFAULT '',
        event_type TEXT NOT NULL,
        severity TEXT DEFAULT 'medium',
        ip_address TEXT DEFAULT '',
        user_agent TEXT DEFAULT '',
        fingerprint TEXT DEFAULT '',
        details TEXT DEFAULT '',
        status TEXT DEFAULT 'open',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'blocked_ips',
      sql: `CREATE TABLE IF NOT EXISTS blocked_ips (
        id SERIAL PRIMARY KEY,
        ip_address TEXT UNIQUE NOT NULL,
        reason TEXT DEFAULT '',
        blocked_by TEXT DEFAULT 'Admin',
        expires_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'notifications',
      sql: `CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        type TEXT DEFAULT 'info',
        is_read INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'site_announcements',
      sql: `CREATE TABLE IF NOT EXISTS site_announcements (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        type TEXT DEFAULT 'info',
        target_url TEXT DEFAULT '',
        is_active INTEGER DEFAULT 1,
        starts_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        ends_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    },
    {
      name: 'platform_settings',
      sql: `CREATE TABLE IF NOT EXISTS platform_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );`
    }
  ];

  for (const t of tables) {
    await pool.query(t.sql);
    console.log(`✅ Table verified/created: ${t.name}`);
  }

  // ================= 2. ترقية الأعمدة الناقصة للجداول المنشأة مسبقاً =================
  const columnMigrations = [
    // جدول المستخدمين
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS plain_password TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS bonus_wager_required DOUBLE PRECISION DEFAULT 0",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS withdraw_enabled INTEGER DEFAULT 1",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_ip TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS register_ip TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS device_fingerprint TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login TIMESTAMP DEFAULT NULL",
    // جدول الشات العام
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS user_id INTEGER DEFAULT NULL",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'message'",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_admin INTEGER DEFAULT 0",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_drop INTEGER DEFAULT 0",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS drop_amount DOUBLE PRECISION DEFAULT 0",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS max_users INTEGER DEFAULT 0",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS claimed_by_json TEXT DEFAULT '[]'",
    // جدول الألعاب
    "ALTER TABLE games_catalog ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT ''",
    "ALTER TABLE games_catalog ADD COLUMN IF NOT EXISTS description TEXT DEFAULT ''",
    "ALTER TABLE games_catalog ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0",
    // جدول طرق الدفع
    "ALTER TABLE fiat_methods ADD COLUMN IF NOT EXISTS method_direction TEXT DEFAULT 'both'",
    "ALTER TABLE fiat_methods ADD COLUMN IF NOT EXISTS fee_percent DOUBLE PRECISION DEFAULT 0",
    "ALTER TABLE fiat_methods ADD COLUMN IF NOT EXISTS instructions TEXT DEFAULT ''",
    // جدول العروض CMS
    "ALTER TABLE promotions_cms ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT ''",
    "ALTER TABLE promotions_cms ADD COLUMN IF NOT EXISTS cta_text TEXT DEFAULT ''",
    "ALTER TABLE promotions_cms ADD COLUMN IF NOT EXISTS cta_link TEXT DEFAULT ''",
    "ALTER TABLE promotions_cms ADD COLUMN IF NOT EXISTS is_active INTEGER DEFAULT 1",
    // جدول الإيداعات والسحوبات
    "ALTER TABLE deposits ADD COLUMN IF NOT EXISTS processed_at TIMESTAMP DEFAULT NULL",
    "ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS tx_hash TEXT DEFAULT ''",
    "ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS admin_note TEXT DEFAULT ''",
    "ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS processed_at TIMESTAMP DEFAULT NULL"
  ];

  for (const alterSql of columnMigrations) {
    try {
      await pool.query(alterSql);
    } catch (err) {
      console.warn(`⚠️ Column migration skipped (${alterSql}): ${err.message}`);
    }
  }

  // ================= 3. الإعدادات الافتراضية والمدير الأساسي =================
  const configuredAdminPassword = String(process.env.ADMIN_PASSWORD || '');
  const defaultAdminPassHash = configuredAdminPassword.length >= 12 ? bcrypt.hashSync(configuredAdminPassword, 12) : null;

  const defaultSettings = {
    site_name: 'NexoBet',
    platform_name: 'NexoBet',
    logo_url: '',
    banner_url: '',
    banner_link: '/promotions.html',
    chat_enabled: '1',
    maintenance_mode: '0',
    admin_user: process.env.ADMIN_USERNAME || 'NexoAdmin',
    ...(defaultAdminPassHash ? { admin_pass_hash: defaultAdminPassHash } : {}),
    min_tip_usd: '10',
    sports_max_bet: '500',
    sports_max_payout: '5000',
    whatsapp_url: '',
    telegram_url: '',
    twitter_url: '',
    instagram_url: '',
    app_download_url: '#download-apk',
    referral_commission_pct: '20'
  };

  for (const [k, v] of Object.entries(defaultSettings)) {
    await dbInstance.run(
      'INSERT INTO platform_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
      [k, v]
    );
  }

  // التأكد من وجود المدير الأساسي في جدول admins
  if (defaultAdminPassHash) {
    await dbInstance.run(
      `INSERT INTO admins (username, email, password_hash, role, is_primary, is_active)
       VALUES ($1, $2, $3, 'superadmin', 1, 1) ON CONFLICT (username) DO NOTHING`,
      [process.env.ADMIN_USERNAME || 'NexoAdmin', process.env.ADMIN_EMAIL || '', defaultAdminPassHash]
    );
  } else {
    console.warn('ADMIN_PASSWORD is not set: no default administrator account was created. Configure ADMIN_PASSWORD before first admin login.');
  }
  await dbInstance.run("UPDATE platform_settings SET value = 'NexoBet' WHERE key IN ('site_name','platform_name') AND value = 'VoltOn'");

  // Remove only known factory-default admin hashes from older project versions.
  // Custom administrator passwords are preserved. Configure ADMIN_PASSWORD to seed a new admin.
  try {
    let removedFactoryAdmin = false;
    const oldPrimary = await dbInstance.get("SELECT value FROM platform_settings WHERE key = 'admin_pass_hash'");
    if (oldPrimary?.value && (await bcrypt.compare('VoltOn@2026!', oldPrimary.value) || await bcrypt.compare('NexoBet@2026!', oldPrimary.value))) {
      await dbInstance.run("DELETE FROM platform_settings WHERE key = 'admin_pass_hash'");
      removedFactoryAdmin = true;
    }
    const oldAdmins = await dbInstance.all("SELECT id, password_hash FROM admins WHERE username = 'NexoAdmin'");
    for (const admin of (oldAdmins || [])) {
      if (admin.password_hash && (await bcrypt.compare('VoltOn@2026!', admin.password_hash) || await bcrypt.compare('NexoBet@2026!', admin.password_hash))) {
        await dbInstance.run('DELETE FROM admins WHERE id = $1', [admin.id]);
        removedFactoryAdmin = true;
      }
    }
    if (removedFactoryAdmin && defaultAdminPassHash) {
      await dbInstance.run("INSERT INTO platform_settings (key,value) VALUES ('admin_pass_hash',$1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [defaultAdminPassHash]);
      await dbInstance.run("INSERT INTO admins (username,email,password_hash,role,is_primary,is_active) VALUES ($1,$2,$3,'superadmin',1,1) ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, email = EXCLUDED.email, is_active = 1", [process.env.ADMIN_USERNAME || 'NexoAdmin', process.env.ADMIN_EMAIL || '', defaultAdminPassHash]);
    }
    if (removedFactoryAdmin) console.warn('Removed a known factory-default administrator credential. A new secure ADMIN_PASSWORD was applied only if configured.');
  } catch (e) { console.warn('Legacy default-admin cleanup skipped:', e.message); }

  // ================= 4. العملات الرقمية الافتراضية =================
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
      `INSERT INTO crypto_settings (currency, name, networks_json, addresses_json, min_withdraw, withdraw_fee, usd_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (currency) DO NOTHING`,
      [c.currency, c.name, JSON.stringify(c.networks), JSON.stringify(c.addresses), c.min_withdraw, c.withdraw_fee, c.usd_rate]
    );
  }

  // ================= 5. طرق الدفع والبنوك الافتراضية =================
  const fiatCount = await dbInstance.get('SELECT COUNT(*) as cnt FROM fiat_methods');
  if (fiatCount.cnt === 0) {
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('Bank Transfer', 'BANK TRANSFER', 'MAD,TND,DZD,USD', 100, 20000)");
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('CashPlus', 'CASHPLUS', 'MAD', 50, 5000)");
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('Visa / Mastercard', 'VISA', 'MAD,TND,DZD,USD', 130, 5000)");
    await dbInstance.run("INSERT INTO fiat_methods (name, logo_text, currencies, min_amount, max_amount) VALUES ('Mobile Wallet (Jibi / Inwi)', 'MOBILE WALLET', 'MAD,TND,DZD', 100, 5000)");
  }

  const bankCount = await dbInstance.get('SELECT COUNT(*) as cnt FROM fiat_banks');
  if (bankCount.cnt === 0) {
    await dbInstance.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ('CIH Bank', 'NEXOBET DIGITAL SERVICES', '230 780 4591827364500123 88')");
    await dbInstance.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ('BMCE / Bank of Africa', 'NEXOBET PAY MAROC', '011 780 0000192837465512 41')");
    await dbInstance.run("INSERT INTO fiat_banks (bank_name, beneficiary_name, rib_number) VALUES ('Attijariwafa Bank', 'NEXOBET COMMERCE SARL', '007 780 0009182736450918 15')");
  }

  // ================= 6. كتالوج الألعاب الافتراضي =================
  const gameCount = await dbInstance.get('SELECT COUNT(*) as cnt FROM games_catalog');
  if (gameCount.cnt === 0) {
    const games = [
      { slug: 'volt-crash', name: 'VOLT CRASH', provider: 'NexoBet Originals', category: 'crash', image_color: 'linear-gradient(135deg,#ff512f,#dd2476)', icon: '🚀', rtp: 98.5, house_edge: 1.5, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 248 },
      { slug: 'gates-of-volt', name: 'GATES OF VOLT', provider: 'NexoBet Slots', category: 'slots', image_color: 'linear-gradient(135deg,#f7971e,#ffd200)', icon: '⚡', rtp: 96.8, house_edge: 3.2, is_popular: 1, is_new: 1, has_bonus_buy: 1, players_online: 412 },
      { slug: 'volt-mines', name: 'VOLT MINES', provider: 'NexoBet Originals', category: 'crash', image_color: 'linear-gradient(135deg,#00b09b,#96c93d)', icon: '💎', rtp: 99.0, house_edge: 1.0, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 189 },
      { slug: 'sweet-volt-1000', name: 'SWEET VOLT 1000', provider: 'NexoBet Slots', category: 'slots', image_color: 'linear-gradient(135deg,#ff6a88,#ff99ac)', icon: '🍭', rtp: 96.5, house_edge: 3.5, is_popular: 1, is_new: 1, has_bonus_buy: 1, players_online: 534 },
      { slug: 'chicken-volt-2', name: 'CHICKEN VOLT 2', provider: 'NexoBet Originals', category: 'crash', image_color: 'linear-gradient(135deg,#f12711,#f5af19)', icon: '🐔', rtp: 97.5, house_edge: 2.5, is_popular: 1, is_new: 1, has_bonus_buy: 0, players_online: 165 },
      { slug: 'volt-dice', name: 'VOLT DICE', provider: 'NexoBet Originals', category: 'crash', image_color: 'linear-gradient(135deg,#4776E6,#8E54E9)', icon: '🎲', rtp: 99.0, house_edge: 1.0, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 143 },
      { slug: 'volt-plinko', name: 'VOLT PLINKO', provider: 'NexoBet Originals', category: 'crash', image_color: 'linear-gradient(135deg,#11998e,#38ef7d)', icon: '🟢', rtp: 98.0, house_edge: 2.0, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 210 },
      { slug: 'volt-roulette', name: 'VOLT ROULETTE LIVE', provider: 'NexoBet Live', category: 'roulette', image_color: 'linear-gradient(135deg,#cb2d3e,#ef473a)', icon: '🎡', rtp: 97.3, house_edge: 2.7, is_popular: 1, is_new: 0, has_bonus_buy: 0, players_online: 318 },
      { slug: 'sugar-volt-rush', name: 'SUGAR VOLT RUSH', provider: 'NexoBet Slots', category: 'slots', image_color: 'linear-gradient(135deg,#834d9b,#d04ed6)', icon: '🍬', rtp: 96.6, house_edge: 3.4, is_popular: 1, is_new: 0, has_bonus_buy: 1, players_online: 295 },
      { slug: 'volt-blackjack', name: 'BLACKJACK ELITE', provider: 'NexoBet Live', category: 'blackjack', image_color: 'linear-gradient(135deg,#232526,#414345)', icon: '🃏', rtp: 99.2, house_edge: 0.8, is_popular: 0, is_new: 0, has_bonus_buy: 0, players_online: 98 },
      { slug: 'volt-baccarat', name: 'BACCARA VIP', provider: 'NexoBet Live', category: 'baccarat', image_color: 'linear-gradient(135deg,#b79891,#94716b)', icon: '👑', rtp: 98.9, house_edge: 1.1, is_popular: 0, is_new: 0, has_bonus_buy: 0, players_online: 74 },
      { slug: 'mega-volt-wheel', name: 'MEGA VOLT SHOW', provider: 'NexoBet TV', category: 'gameshow', image_color: 'linear-gradient(135deg,#fc4a1a,#f7b733)', icon: '🎪', rtp: 96.5, house_edge: 3.5, is_popular: 0, is_new: 1, has_bonus_buy: 0, players_online: 184 }
    ];
    for (const g of games) {
      await dbInstance.run(
        `INSERT INTO games_catalog (slug, name, provider, category, image_color, icon, rtp, house_edge, is_popular, is_new, has_bonus_buy, players_online)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [g.slug, g.name, g.provider, g.category, g.image_color, g.icon, g.rtp, g.house_edge, g.is_popular, g.is_new, g.has_bonus_buy, g.players_online]
      );
    }
  }

  // ================= 7. أكواد البرومو الافتراضية =================
  const promoCount = await dbInstance.get('SELECT COUNT(*) as cnt FROM promo_codes');
  if (promoCount.cnt === 0) {
    await dbInstance.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES ('VOLT5SPINS', '5 Free Spins - Gates of Volt', '5 tours gratuits sur Gates of Volt !', 'free_spins', 'gates-of-volt', 5, 0, 0, 0, 50, 25, 'all', 72)`
    );
    await dbInstance.run(
      `INSERT INTO promo_codes (code, title, description, reward_type, game_slug, free_spins_count, bonus_amount, bonus_percent, min_deposit, wagering_multiplier, max_win_cap, target_audience, duration_hours)
       VALUES ('WELCOME100', 'Bonus de Bienvenue 100%', 'Bonus de rechargement jusqu''à 500$ sur votre dépôt', 'deposit_bonus', NULL, 0, 0, 100, 10, 40, 500, 'non_depositors', 168)`
    );
  }

  // ================= 8. العروض الترويجية CMS الافتراضية =================
  const cmsCount = await dbInstance.get('SELECT COUNT(*) as cnt FROM promotions_cms');
  if (cmsCount.cnt === 0) {
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('tirage_en_cours', 'Tirage Hebdomadaire NexoBet', 'Chaque mise de 10$ vous donne 1 ticket de participation', '$50,000 USDT', 'Participez automatiquement en jouant sur les machines à sous et jeux originaux NexoBet.', 'EN COURS')");
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('tirage_mega', 'Tirage au Sort Méga Mensuel', 'Grand tirage VIP avec 100 gagnants garantis', '$250,000 USDT', 'Plus votre niveau Elite Club est élevé, plus vous accumulez de tickets Méga.', 'MÉGA')");
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('gagnants', 'Gagnants des Tirages Précédents', 'Liste officielle vérifiée par Provably Fair', '$50,000 Distribués', '1er: User_9482 ($15,000) • 2ème: AtlasKing ($8,500) • 3ème: CryptoLion ($5,000)', 'VÉRIFIÉ')");
    await dbInstance.run("INSERT INTO promotions_cms (category, title, subtitle, prize_pool, description, badge) VALUES ('details', 'Détails & Règlement du Tirage', 'Transparence totale et tirage cryptographique', '100% Équitable', 'Les gagnants sont crédités instantanément en USDT sans aucune exigence de mise supplémentaire.', 'RÈGLES')");
  }

  // ================= 9. رسائل الشات العام الافتراضية =================
  const chatCount = await dbInstance.get('SELECT COUNT(*) as cnt FROM chat_messages');
  if (chatCount.cnt === 0) {
    const msgs = [
      ['Global', 'VoltAdmin', 'Diamond', 'Bienvenue sur NexoBet ! Bonne chance à tous ⚡🔥', 1],
      ['Global', 'AtlasBet99', 'Gold II', 'Gates of Volt vient de lâcher un x240 !', 0],
      ['Global', 'Simo_BM', 'Silver I', 'Les retraits USDT TRON sont ultra rapides 🚀', 0],
      ['Sport', 'Madridista_MA', 'Gold I', 'Real Madrid vs Man City ce soir va être incroyable ⚽', 0],
      ['Sport', 'TennisPro', 'Bronze III', 'Alcaraz cote 1.92 très solide aujourdhui 🎾', 0]
    ];
    for (const [room, u, tier, m, isAdmin] of msgs) {
      await dbInstance.run(
        'INSERT INTO chat_messages (room, username, vip_tier, message, is_admin) VALUES ($1, $2, $3, $4, $5)',
        [room, u, tier, m, isAdmin]
      );
    }
  }

  console.log('🚀 All 28 database tables, column migrations & seed data initialized successfully!');
  return dbInstance;
}

module.exports = { initDB };