# NexoBet — Update Notes

## Included in this package
- Rebranded the visible product identity from VoltOn to NexoBet across public pages, admin pages, project metadata, and documentation.
- Reworked the shared public palette to midnight navy with warm premium gold accents across the independently styled public HTML pages.
- Added a unified premium admin visual layer and responsive mobile drawer/quick-navigation for the existing admin screens.
- Added an admin-managed homepage announcements area: create, enable/disable, and delete announcements; public visitors can read active announcements.
- Added authenticated player notification inbox endpoints for listing, marking one notification read, and marking all notifications read.
- Removed hard-coded JWT signing secrets from production startup. Production requires `JWT_SECRET` and `ADMIN_JWT_SECRET` (32+ characters).
- Removed the bundled default administrator password. Configure a unique `ADMIN_PASSWORD` (12+ characters) before first-time administrator provisioning.
- Added cleanup for known factory-default administrator password hashes from older installations while preserving custom passwords.
- Tightened deposit image upload limits to 8 MB and one file per request; query-string token authentication was removed.
- Added `.env.example`; `.env` is ignored by Git.

## Install
1. Use Node.js 20.x and PostgreSQL.
2. Copy `.env.example` to `.env` and set `DATABASE_URL`, `JWT_SECRET`, `ADMIN_JWT_SECRET`, and a unique `ADMIN_PASSWORD`.
3. Run `npm install`.
4. Run `npm start`.
5. Open `/` and `/NexoAdminBG/login.html`.

## Validation performed
- Node syntax checks passed for the server, database module, shared admin script, game engine, services, and public JavaScript modules.
- Inline JavaScript in the HTML pages was extracted and syntax-checked; no parse errors were found.
- JSON parsing checks passed for `package.json` and `package-lock.json`.

## Not certified in this archive
A live PostgreSQL connection, third-party casino/game provider credentials, payment gateway credentials, sports data provider credentials, production deployment, and real-money transaction flows were not available in this workspace. Those integrations must be configured and exercised in a staging environment before launch. The package does not include `node_modules` or a populated `.env` file.
