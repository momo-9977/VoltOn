'use strict';
// Public profile numbers are independent of login, wallet and transaction keys.
// A deleted account reserves its public number so an old #ID never gets reassigned.
async function init(db) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '15s'");
    await client.query('SELECT pg_advisory_xact_lock(1827120653)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS volton_player_ids (
        public_user_id INTEGER PRIMARY KEY CHECK (public_user_id BETWEEN 400000 AND 900999),
        user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE OR REPLACE FUNCTION volton_assign_player_id(account_id INTEGER)
      RETURNS VOID LANGUAGE plpgsql AS $fn$
      DECLARE
        first_candidate INTEGER;
        candidate INTEGER;
      BEGIN
        IF EXISTS (SELECT 1 FROM volton_player_ids WHERE user_id = account_id) THEN RETURN; END IF;
        -- Uniform random picks, then a bounded search if the namespace gets crowded.
        FOR attempt IN 1..24 LOOP
          candidate := 400000 + floor(random() * 501000)::int;
          INSERT INTO volton_player_ids(public_user_id, user_id)
            VALUES (candidate, account_id) ON CONFLICT DO NOTHING;
          IF FOUND OR EXISTS (SELECT 1 FROM volton_player_ids WHERE user_id = account_id) THEN RETURN; END IF;
        END LOOP;
        first_candidate := floor(random() * 501000)::int;
        FOR offset_id IN 0..500999 LOOP
          candidate := 400000 + ((first_candidate + offset_id) % 501000);
          IF NOT EXISTS (SELECT 1 FROM volton_player_ids WHERE public_user_id = candidate) THEN
            INSERT INTO volton_player_ids(public_user_id, user_id)
              VALUES (candidate, account_id) ON CONFLICT DO NOTHING;
            IF FOUND OR EXISTS (SELECT 1 FROM volton_player_ids WHERE user_id = account_id) THEN RETURN; END IF;
          END IF;
        END LOOP;
        RAISE EXCEPTION 'PLAYER_ID_CAPACITY_REACHED';
      END;
      $fn$;

      CREATE OR REPLACE FUNCTION volton_on_player_created()
      RETURNS TRIGGER LANGUAGE plpgsql AS $fn$
      BEGIN
        PERFORM volton_assign_player_id(NEW.id);
        RETURN NEW;
      END;
      $fn$;
      DO $setup$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='users'::regclass AND tgname='volton_new_player_id') THEN
          CREATE TRIGGER volton_new_player_id AFTER INSERT ON users
            FOR EACH ROW EXECUTE FUNCTION volton_on_player_created();
        END IF;
      END;
      $setup$;
      DO $backfill$
      DECLARE account_id INTEGER;
      BEGIN
        FOR account_id IN SELECT u.id FROM users u LEFT JOIN volton_player_ids p ON p.user_id=u.id
          WHERE p.user_id IS NULL ORDER BY u.id LOOP
          PERFORM volton_assign_player_id(account_id);
        END LOOP;
      END;
      $backfill$;
    `);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// A public #ID is exact. Reject ambiguous unprefixed numbers rather than
// sending credits to a different account with a matching numeric username.
async function recipient(db, input) {
  const text = String(input || '').trim();
  const raw = text.replace(/^#/, '').trim();
  if (/^\d{6}$/.test(raw) && Number(raw) >= 400000 && Number(raw) <= 900999) {
    const target = await db.get(
      'SELECT u.* FROM volton_player_ids p JOIN users u ON u.id=p.user_id WHERE p.public_user_id=$1',
      [Number(raw)],
    );
    if (text.startsWith('#')) return target;
    const other = await db.all('SELECT id FROM users WHERE username=$1 OR id=$2', [raw, Number(raw)]);
    if (other.some((row) => row.id !== target?.id)) return null;
    return target;
  }
  const byName = await db.get('SELECT * FROM users WHERE LOWER(username)=$1', [raw.toLowerCase()]);
  if (byName || !/^\d+$/.test(raw) || Number(raw) > 2147483647) return byName;
  return db.get('SELECT * FROM users WHERE id=$1', [Number(raw)]);
}
module.exports = { init, recipient };
