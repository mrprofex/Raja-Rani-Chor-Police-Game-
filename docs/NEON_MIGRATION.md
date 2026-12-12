# Neon PostgreSQL Migration Guide (Stage 1)

This guide covers setting up **Neon PostgreSQL** with **Drizzle ORM** and safely migrating the existing local `data/store.json` data for **Raja Rani Chor Police**.

> **Important:** Stage 1 builds the database schema, connection layer, initial SQL migration, and safe migration CLI **without** switching live app routes off `data/store.json` yet and **without** running any destructive or live database changes.

---

## 1. Schema Summary & Differences from `data/store.json`

The Drizzle schema lives in `src/db/schema.ts` and the generated SQL migration lives in `drizzle/0000_initial_schema.sql`.

| Table | Source in `server/store.ts` | Key Differences / Safeguards |
| --- | --- | --- |
| `users` | `db.users` | `text` PK preserves both `usr_*` and Firebase UIDs. Case-insensitive unique index on `lower(email)`. Partial unique index on `google_id`. `password_hash` stores scrypt `salt:hex` only. |
| `password_resets` | `db.passwordResets` | `token_hash` PK with DB check enforcing 64-char SHA-256 hex digest (raw reset tokens are never stored). `expires_at` stored as `bigint` epoch ms. |
| `rooms` | `db.rooms` | Unique `room_code` and `invitation_token_hash`. `max_players` (`4..6`), `total_rounds` (`1..500`), and `room_status` enforced by CHECK constraints. `active_match_id` references `matches.id` (`ON DELETE SET NULL`). |
| `room_members` | `db.roomMembers` | Unique `(room_id, user_id)` matches rejoin reuse behavior in `gameEngine.ts`. |
| `matches` | `db.matches` | `play_again_votes` stored as `jsonb` `string[]` for exact parity with `StoredMatch`. `room_id` FK uses `ON DELETE RESTRICT` to protect match history. |
| `match_players` | `match.players` | Normalized out of `StoredMatch`. Unique `(match_id, user_id)`, `total_score >= 0`, `final_rank >= 1`. |
| `game_rounds` | `match.rounds` | Normalized out of `StoredMatch`. Unique `(match_id, round_number)`. `selection_deadline` and `phase_deadline` stored as `bigint` epoch ms. |
| `round_card_slots` | `round.cardSlots` | Normalized with composite PK `(round_id, slot_index)`. Unique `(round_id, role)` and partial unique `(round_id, claimed_by_user_id) WHERE claimed_by_user_id IS NOT NULL` prevent duplicate card claims and duplicate roles at the database level. |
| `round_roles` | `round.roles` | Normalized with composite PK `(round_id, user_id)` and unique `(round_id, role)`. Server-only table; never returned directly to unauthorized clients. |
| `game_events` | `db.events` | `event_data` stored as `jsonb`, indexed by `(match_id, created_at)` and `round_id`. |

---

## 2. Create a Neon Database

1. Sign in at [neon.tech](https://neon.tech) and create a new project (e.g., `raja-rani-chor-police`).
2. Select a region close to your Vercel Functions region (for example, `ap-southeast-1` / Singapore or `us-east-1`).
3. Keep the default `main` branch for production, and optionally create a separate `staging` branch for testing the migration before touching production.

---

## 3. Find Your Pooled `DATABASE_URL`

In the Neon Console, open **Dashboard → Connection Details**:

- **Pooled connection (`DATABASE_URL`)** — Toggle **Connection pooling ON**. The hostname will contain `-pooler.` (example format: `postgresql://<user>:<password>@ep-example-pooler.<region>.aws.neon.tech/<db>?sslmode=require`). Use this in Vercel Functions and `src/db/index.ts`.
- **Direct / unpooled connection (`DATABASE_URL_UNPOOLED`)** — Toggle **Connection pooling OFF** (no `-pooler.` in hostname). Optional, recommended for running `drizzle-kit` DDL migrations.

> Never commit real connection strings to Git or prefix them with `VITE_`.

---

## 4. Required Environment Variables

| Variable | Where to Set | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Local `.env` (for CLI/testing), Vercel Production/Preview env vars | Pooled Neon PostgreSQL connection string used by `src/db/index.ts` (pool size defaults to `max: 2` per serverless instance). |
| `DATABASE_URL_UNPOOLED` | Local `.env` / CI (optional) | Direct Neon connection string preferred by `drizzle.config.ts` when applying DDL migrations. |
| `DB_POOL_MAX` | Optional (server-side only, `1..10`) | Overrides default per-instance pool size (`2`). |

*(Stage 1 does not add Redis, QStash, or WebSocket environment variables yet.)*

---

## 5. Generate and Inspect SQL Migrations

Generate a migration SQL file from `src/db/schema.ts` (works offline, no database credentials needed):

```bash
npm run db:generate
```

Review the generated SQL files inside `drizzle/` (starting with `drizzle/0000_initial_schema.sql`) before applying them anywhere. Verify:
- All 10 tables are created before foreign keys are added.
- `round_card_slots_round_claimer_uidx` partial unique index and `round_card_slots_round_role_uidx` unique index are present.
- No unexpected `DROP` or `TRUNCATE` statements exist.

When you are ready to apply the schema DDL to an empty Neon database (after reviewing `drizzle/0000_initial_schema.sql`), run:

```bash
npx drizzle-kit migrate
```

*(Never run `migrate` or `push` against production until you have verified the target database and taken a backup.)*

---

## 6. Run the Store Migration Dry-Run (Default Safe Mode)

`scripts/migrate-store-to-neon.ts` **always defaults to `--dry-run`**, never modifies or deletes `data/store.json`, and requires no database credentials in dry-run mode:

```bash
# Default dry-run against data/store.json
npm run db:migrate:store

# Explicit dry-run against a specific backup file
npx tsx scripts/migrate-store-to-neon.ts --dry-run --source ./backups/store-backup.json
```

The dry-run validates:
- All JSON field types, enum values, ISO timestamps, and epoch-ms deadlines.
- Scrypt `passwordHash` format (refuses possible plaintext passwords).
- SHA-256 hex digest format for `passwordResets` and room `invitationTokenHash`.
- Foreign-key integrity (rooms → users, members → rooms/users, matches → rooms, rounds → matches, events → matches/rounds).
- Uniqueness (case-insensitive emails, `googleId`, `roomCode`, room memberships, match players, round numbers, card-slot claims, and roles).

---

## 7. Apply the Migration (Only After Explicit Approval)

Before running `--apply`:
1. Confirm `drizzle/0000_initial_schema.sql` has been applied to your target Neon database.
2. Back up `data/store.json` (see Section 9).
3. Test `--apply` against a Neon branch/staging database first if possible.
4. Confirm `DATABASE_URL` points to the intended database.

Then run:

```bash
npx tsx scripts/migrate-store-to-neon.ts --apply
```

Safety guarantees of `--apply`:
- Runs inside a **single PostgreSQL transaction** (any failure rolls back cleanly).
- Inserts in strict foreign-key-safe order (`users` → `password_resets` → `rooms` with `active_match_id = NULL` → `room_members` → `matches` → update `rooms.active_match_id` only for newly inserted rooms → `match_players` → `game_rounds` → `round_card_slots` → `round_roles` → `game_events`).
- Uses `ON CONFLICT DO NOTHING` on every table so rerunning the script creates zero duplicates and **never overwrites existing production user data**.
- Prints exact `attempted`, `inserted`, and `skipped` counts per table.
- Never prints password hashes, reset tokens, invite ciphertexts, or connection strings.

---

## 8. Verify Imported Records

After running `--apply`, run read-only verification counts in the Neon SQL Editor:

```sql
SELECT 'users' AS tbl, count(*) FROM users
UNION ALL SELECT 'password_resets', count(*) FROM password_resets
UNION ALL SELECT 'rooms', count(*) FROM rooms
UNION ALL SELECT 'room_members', count(*) FROM room_members
UNION ALL SELECT 'matches', count(*) FROM matches
UNION ALL SELECT 'match_players', count(*) FROM match_players
UNION ALL SELECT 'game_rounds', count(*) FROM game_rounds
UNION ALL SELECT 'round_card_slots', count(*) FROM round_card_slots
UNION ALL SELECT 'round_roles', count(*) FROM round_roles
UNION ALL SELECT 'game_events', count(*) FROM game_events;
```

Also verify no duplicate card claims exist and check any active room links:

```sql
SELECT round_id, claimed_by_user_id, count(*)
FROM round_card_slots
WHERE claimed_by_user_id IS NOT NULL
GROUP BY round_id, claimed_by_user_id
HAVING count(*) > 1;
```

This query should return `0` rows.

Compare totals against the dry-run output from Section 6. You can also rerun `npx tsx scripts/migrate-store-to-neon.ts --apply` once more to confirm every row reports `inserted=0` and `skipped=<total>`.

---

## 9. Retain and Restore the Original JSON Backup

- `data/` is listed in `.gitignore`, so keep an encrypted offline backup of `data/store.json` before and after migration (for example: `cp data/store.json ~/backups/rrcp-store-$(date +%Y%m%d-%H%M%S).json`).
- **Do not delete `data/store.json`** until the full Vercel + Neon cutover (Stages 2–5) is deployed and verified in production.
- To restore locally during pre-cutover testing: copy your saved backup file back to `data/store.json` and restart the dev server.
- To re-import a backup into a clean Neon database branch: point `DATABASE_URL` at the branch, apply `drizzle/` migrations, and run `npx tsx scripts/migrate-store-to-neon.ts --apply --source <backup-path>`.
