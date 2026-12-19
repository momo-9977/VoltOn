# VoltOn — CSA provider integration (safe pilot)

This patch is based on the ZIP you supplied on 19 December 2026, not the old project.
Do NOT overwrite any other files. Back up your current Git branch and database first.

## Files

Replace: server.js, public/index.html, public/casino.html.
New: services/csaProvider.js, public/provider-games.html, tests/csaProvider.test.cjs,
tests/csa-postgres.test.cjs, .env.csa.example, CSA-INSTALL.md.
No dependency changes. No edits to the existing payment, admin, auth, Brevo or referral logic.

## 1 — Set up Demo first

1. Merge these files into your existing VoltOn project (keep the directory structure).
2. In Render > VoltOn web service > Environment, set:
   - CSA_ENABLED=true
   - CSA_KEY_ID=your newly issued key ID
   - CSA_SECRET=your NEW rotated secret (the earlier secret was shared in chat)
   - CSA_REAL_ENABLED=false
   - CSA_PLAY_CURRENCY=USDT
   - CSA_REAL_USER_IDS= (empty)
   Never put keys in GitHub, frontend code or chat. Leave your existing variables untouched.
   The HTTPS provider origin is intentionally pinned in server code; CSA_BASE_URL is not needed.
3. Deploy. The server attempts to create csa_players and csa_movements with additive DDL.
   Other application tables are not altered. If it cannot migrate, the rest of VoltOn still runs.
4. In VoltOn, open Casino > External games or https://voltonbet.com/provider-games.
   The catalog is fetched server-side, cached and searchable. Only games marked demo=true have Demo.
   Demo launches never call the real wallet and no token or player details are sent to the iframe.
5. In the CSA portal, set Wallet URL to:
   https://voltonbet.com/api/csa/wallet
   This is a POST-only signed JSON webhook. Visiting it directly with a browser is not a valid test.
   A test with an unknown player ID returns ERROR, intentionally.

### Optional signed connectivity test, NOT a money test

If CSA provides the exact synthetic player ID used for its portal balance-test, set
CSA_TEST_PLAYER_ID to that exact non-real ID while CSA_REAL_ENABLED=false.
The signed balance query for only this test ID will respond OK with zero balance.
It never creates a wallet or accepts test credits/debits. It is NOT proof of real settlement.
Remove CSA_TEST_PLAYER_ID after the test. Ask CSA for test payload if it uses an unknown ID.

## 2 — Staging database settlement test

From project root:
  node --test tests/check.cjs tests/csaProvider.test.cjs tests/csa-postgres.test.cjs

The PostgreSQL test is skipped unless CSA_TEST_DATABASE_URL is set.
Use ONLY a disposable staging PostgreSQL database, NOT the production database.
In PowerShell:
  $env:CSA_TEST_DATABASE_URL="postgresql://...your disposable test database..."
  node --test tests/csa-postgres.test.cjs
  Remove-Item Env:CSA_TEST_DATABASE_URL

The test creates a randomly named schema with fake users and fake wallets, exercises
concurrent duplicate/repeated transactions, rejects overspending and cross-account
transaction-ID reuse, then deletes only that schema.

## 3 — Currency and controlled real-money pilot

Default: matching USDT to USDT. No currency exchange or assumed USD/USDT parity.
CSA's account message says USD; get written confirmation that USDT is enabled for play.
The server checks /v1/currencies and uses the provider's reported decimal precision.
USD can only be selected if you already have a real, active USD wallet in VoltOn;
this patch does not create/fund an artificial USD wallet.
Select the matching wallet in the VoltOn header before launching.

Before any real-money use:
- Verify the provider's legal identity, licensing, studio rights, country restrictions and
  your own authorization. Check privacy/data processing and player protection requirements.
- Audit existing wallet mutation paths (some legacy routes check balance then update
  in separate queries). Those routes can still race with provider settlement; this patch
  does not rewrite your existing games, withdrawals, or other payment logic.
- Run the PostgreSQL concurrency tests and provider sandbox/contract tests with isolated funds.
- Ensure accounts have legitimate age/identity verification and required responsible gaming controls.
  UI consent is not full KYC. The patch requires verified email AND international phone;
  the provider requires contact information. Inform users and confirm appropriate legal basis.
- The provider minimum prepaid credit and refund policy should be verified before paying.
  This patch does not pay or call your live provider account.

Only for a controlled staging/pilot after these checks:
  CSA_REAL_ENABLED=true
  CSA_REAL_USER_IDS=123,456
Use actual numeric internal users.id values from your own authorized test accounts.
There is no wildcard. This protects unrelated customers until a full wallet audit.
The Real button appears only for those authenticated pilot IDs.
The API maps the account to a stable random provider player ID on the backend.
Each debit/credit/rollback uses only the main wallet of that currency, not bonus/vault,
and commits receipt + wallet change + transactions history together. The provider transaction
ID is unique. Existing floating-point wallet schema is preserved, so precision is checked
and a questionable adjustment fails rather than being guessed. No client-side balance changes.
Unknown players/currencies and malformed signatures are rejected.
Pending credits can continue to settle for known players if new launches are disabled.
If a rollback cannot be safely applied (e.g. insufficient funds), it requires reconciliation;
it is not forced into a negative wallet.
The dedicated csa_movements journal holds individual provider movements.
Existing VIP, rewards, wagering, casino_bets and sports reporting are not altered or updated
by this patch. They need a separate audited reconciliation before general availability.

## 4 — Deploy and rollback

git status
git add server.js public/index.html public/casino.html services/csaProvider.js public/provider-games.html tests/csaProvider.test.cjs tests/csa-postgres.test.cjs .env.csa.example CSA-INSTALL.md
git commit -m "Add isolated CSA provider integration"
git push origin main

Do not force push. If remote has newer changes, merge them safely first.
For an emergency stop: CSA_REAL_ENABLED=false (and optionally CSA_ENABLED=false).
Keep the service and the rotated credentials configured until all pending provider rounds are reconciled.
Do not delete csa_players or csa_movements, or revert wallet handler with outstanding rounds.

## Verification limits

Local tests are mock/logic checks and existing syntax tests. The live API, live Render,
browser iframe behavior, PostgreSQL integration, billing and provider portal test were NOT
executed here; they need the staging setup above. Refuse production use until those pass.
The provider launch URL must use its documented HTTPS /play/ path on its API host.
If provider games require additional iframe permissions, verify those with the vendor
before changing the sandbox; never pass VoltOn user JWTs to external pages.

Docs: https://casinosoftwareaggregator.com/docs/
