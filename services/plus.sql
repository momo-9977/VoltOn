CREATE TABLE IF NOT EXISTS vo_preferences(
 id int PRIMARY KEY CHECK(id=1), fee_percent numeric(6,3) NOT NULL DEFAULT 0.25,
 mad_rate numeric(12,5) NOT NULL DEFAULT 10,
 auto_scores boolean DEFAULT false,auto_import boolean DEFAULT false,leagues text[] NOT NULL DEFAULT '{}',
 last_check timestamptz,last_import timestamptz,feed_status text DEFAULT ''
);
INSERT INTO vo_preferences(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS vo_swaps(
 id uuid PRIMARY KEY,user_id integer NOT NULL,src text NOT NULL,dst text NOT NULL,amount numeric NOT NULL,
 fee numeric NOT NULL,received numeric NOT NULL,usd numeric NOT NULL,
 due timestamptz NOT NULL DEFAULT clock_timestamp()+interval '10 seconds', done timestamptz
);
CREATE INDEX IF NOT EXISTS vo_swap_due ON vo_swaps(due) WHERE done IS NULL;
CREATE TABLE IF NOT EXISTS vo_vault_challenges(user_id int PRIMARY KEY,digest text NOT NULL,attempts int NOT NULL DEFAULT 0,created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS vo_bank_checkout(
 id uuid PRIMARY KEY, user_id integer NOT NULL, bank jsonb NOT NULL, phone text NOT NULL, usd double precision NOT NULL,
 mad double precision NOT NULL, rate double precision NOT NULL, bonus_id integer, expires timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes', deposit_id integer
);
CREATE INDEX IF NOT EXISTS vo_payment_incomplete ON vo_bank_checkout(user_id) WHERE deposit_id IS NULL;
ALTER TABLE fiat_banks ADD COLUMN IF NOT EXISTS vo_image text DEFAULT '';
ALTER TABLE fiat_banks ADD COLUMN IF NOT EXISTS vo_min numeric DEFAULT 10;
ALTER TABLE fiat_banks ADD COLUMN IF NOT EXISTS vo_max numeric DEFAULT 2000;
ALTER TABLE fiat_banks ADD COLUMN IF NOT EXISTS vo_instructions text DEFAULT '';
ALTER TABLE fiat_banks ADD COLUMN IF NOT EXISTS vo_enabled boolean DEFAULT false;
ALTER TABLE sports_matches ADD COLUMN IF NOT EXISTS vo_event text;
ALTER TABLE sports_matches ADD COLUMN IF NOT EXISTS vo_league text;
ALTER TABLE sports_matches ADD COLUMN IF NOT EXISTS vo_book text;
CREATE UNIQUE INDEX IF NOT EXISTS vo_source_id ON sports_matches(vo_league,vo_event);
ALTER TABLE sports_bets ADD COLUMN IF NOT EXISTS vo_usd double precision;
UPDATE games_catalog SET has_bonus_buy=0 WHERE slug='sweet-volt' AND has_bonus_buy<>0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name text DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS receive_tips boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS vo_admin_reference ON transactions(reference_id) WHERE type='admin_adjustment';
CREATE OR REPLACE FUNCTION vo_track_turnover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE amt float8; u integer:=NEW.user_id;
BEGIN
 IF TG_TABLE_NAME='casino_bets' THEN
   SELECT NEW.bet_amount*usd_rate INTO amt FROM crypto_settings WHERE currency=NEW.currency;
 ELSE
   amt:=NEW.vo_usd;
 END IF;
 IF amt IS NULL OR amt<=0 OR amt>1e9 THEN RETURN NEW; END IF;
 UPDATE users SET deposit_wagered=LEAST(COALESCE(deposit_wager_required,0)+COALESCE(bonus_wager_required,0),
 round((COALESCE(deposit_wagered,0)+amt)::numeric,8)::float8),vip_xp=COALESCE(vip_xp,0)+amt WHERE id=u;
 IF NEW.payout=0 AND NOT EXISTS(SELECT 1 FROM user_wallets WHERE user_id=u AND (balance>0.000000000001 OR vault_balance>0))
 AND NOT EXISTS(SELECT 1 FROM sports_bets WHERE user_id=u AND status='pending')
 AND NOT EXISTS(SELECT 1 FROM vo_swaps WHERE user_id=u AND done IS NULL)
 AND NOT EXISTS(SELECT 1 FROM withdrawals WHERE user_id=u AND status='pending')
 AND NOT EXISTS(SELECT 1 FROM vm_rounds WHERE user_id=u AND status='open')
 AND NOT EXISTS(SELECT 1 FROM vf_entries WHERE user_id=u AND status='open')
 AND NOT EXISTS(SELECT 1 FROM (SELECT DISTINCT ON(slug) result FROM vo5_actions WHERE user_id=u ORDER BY slug,id DESC) z WHERE result->>'open'='true')
 THEN
   UPDATE users SET deposit_wagered=GREATEST(0,deposit_wagered-deposit_wager_required),deposit_wager_required=0 WHERE id=u;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS vo_turnover ON casino_bets;
CREATE TRIGGER vo_turnover AFTER INSERT ON casino_bets FOR EACH ROW WHEN(NEW.bet_amount>0) EXECUTE FUNCTION vo_track_turnover();
DROP TRIGGER IF EXISTS vo_ticket ON sports_bets;
CREATE TRIGGER vo_ticket AFTER UPDATE OF status ON sports_bets FOR EACH ROW WHEN(OLD.status='pending' AND NEW.status IN ('won','lost')) EXECUTE FUNCTION vo_track_turnover();

ALTER TABLE fiat_methods ADD COLUMN IF NOT EXISTS vo_bank_id integer REFERENCES fiat_banks(id) ON DELETE SET NULL;
