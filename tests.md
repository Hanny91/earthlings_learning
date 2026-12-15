# Tests

How the survey map is tested, what each kind of test covers, and what's still to come. For the things being checked, see [assumptions.md](assumptions.md).

Tests run locally for now. They'll move to CI later (see [CI](#ci-later)).

---

## Running them

```bash
cd map-app
npm test
```

That runs every unit test once. `npx vitest` runs them in watch mode, re-running whenever a file changes. `npx vitest run src/auth.test.ts` runs one file.

The database tests are separate, because they need the Neon `dev` branch (see [Database tests](#database-tests)):

```bash
cd map-app
npm run test:db
```

---

## The layers

| Layer | Checks | Tool | Status |
|---|---|---|---|
| **Unit** | The app's own logic, with Neon faked: what it sends and how it reads replies | Vitest | Done |
| **Database** | Security rules, triggers and limits in Postgres | Vitest + `pg`, against the Neon `dev` branch | Done |
| **Live API** | That Neon's Data API and Auth behave the way the app assumes | Vitest, real HTTP, against the `dev` branch | Planned |
| **E2E** | UI flows in a real browser | Playwright: Chromium, WebKit, phone size | Planned |
| **Manual** | Decisions, console settings, real devices | You | Ongoing, in assumptions.md |

A unit test passing doesn't confirm an assumption about Neon: it only shows the app's side is right. In assumptions.md, each item's second mark shows which kind of test covers it (`[U]` for unit); the first box stays unticked until Neon's side is checked.

---

## Unit tests

They live next to the code they test (`dataApi.ts` → `dataApi.test.ts`) under `map-app/src/`. Vitest finds any `*.test.ts` file; the build leaves them out.

| File | Covers |
|---|---|
| `dataApi.test.ts` | Request URLs and headers, the bearer token, offline and aborted requests, every friendly error message |
| `pinsApi.test.ts` | EWKT location text, request paths, `created_by` never sent, an empty reply becoming "no permission" |
| `imagesApi.test.ts` | Saving an alignment, redrawing after save or delete, one download per photo per page load, retry after a failed download |
| `auth.test.ts` | The token cache (`exp`, no `exp`, sign-out), the "verify your email" error, the shared organisation list, pending invites only |
| `inviteMessage.test.ts` | The copied invite's link, the invitee's email and the organisation's name |
| `layers.test.ts` | Thunderforest URL and key, the OpenStreetMap fallback |
| `imageCompress.test.ts` | `formatBytes` only; compression needs a real canvas, so it's left to e2e |
| `georef.test.ts` | Fitting photos to the map, error numbers, folded corners, the CSS matrix |

### How they're written

- **Neon is faked at `fetch`.** `testing.ts` has `mockFetch`, `jsonResponse` and `callAt`, so the real `dataApi.ts` runs in every API test. `data:` URLs still go to the real `fetch`, because photos are decoded with one.
- **Better Auth is faked as a module.** `auth.test.ts` replaces `better-auth/client` with a stand-in whose replies each test sets.
- **Module state is reset where it matters.** `auth.ts` keeps the session and caches between calls, so its tests load a fresh copy each time (`vi.resetModules()`).
- **Leaflet is faked in `layers.test.ts`**, because it needs a browser to load.
- **Tests run in Node, not a fake browser.** There's no jsdom, so React components aren't unit tested; they're covered by e2e.
- **Test what can break, not the wording.** A test that only repeats a message's text fails on every rewording and catches nothing.

---

## Database tests

They live in `db/tests/`, next to the migrations, and run against the Neon **`dev`** branch, made from the main branch so it has the real schema and Neon Auth's tables. `npm test` doesn't run them; `npm run test:db` does, using `map-app/vitest.db.config.ts`.

### Setting up

1. In the Neon console, create a branch called `dev` from the main branch.
2. Copy its **direct** connection string (not the pooled one) into `map-app/.env.test`, which git ignores:

   ```
   DEV_DATABASE_URL=postgresql://...
   ```

   It's deliberately not called `DATABASE_URL`, so the production connection string can't be picked up by accident. Without it, `npm run test:db` stops with an error rather than skipping, so a passing run always means every test ran against the branch. Keep exactly one copy, in `map-app/`, where git ignores it.
3. Run the probe first: `npm run test:db -- probe`.
4. New migrations reach `dev` when `maps` is pushed: the migrations workflow applies them to `dev` (the `DEV_DATABASE_URL` GitHub secret) and only ever touches production from `main`. Run the tests after that workflow has finished.

### The probe

`probe.test.ts` checks the three things every other database test relies on, and prints what it finds:

1. The owner role can act as the Data API roles, `anonymous` and `authenticated`.
2. Setting `request.jwt.claims` makes `auth.user_id()` return that ID.
3. The owner role can add users, organisations, members and invites to `neon_auth`.

It also prints the functions in Neon's `auth` schema and the columns each `neon_auth` table requires.

Neon's [pg_session_jwt docs](https://neon.com/docs/extensions/pg_session_jwt) say check 2 should hold: with no JWK configured, `auth.user_id()` falls back to the `sub` in `request.jwt.claims`.

### The tests

| File | Covers |
|---|---|
| `probe.test.ts` | The three checks above |
| `pins.test.ts` | Who sees, adds, edits and deletes pins; signed-out visitors see public pins; `created_by` can't be forged or changed; the 30-an-hour rate limit; `pins_in_bbox` creator names and `can_edit`; the InitPlan; the caller's ID on a fresh connection |
| `mapImages.test.ts` | Only owners and admins upload; members see their own organisation's photos; JPEG only; bytes can't be replaced; base64 round trip; `P0002` for a hidden photo; the 10-photo limit, including two uploads at once; alignment builds the footprint and refuses crossed corners or bad points |
| `organisations.test.ts` | Owners and admins manage, members only belong; organisation names for anyone; the 30-day invite trigger is still there and works |

Test pins and photos go in a patch of sea off West Africa (`TEST_BOX` in `db.ts`), so real pins on the branch never show up in results.

**On "signed-out visitors see public pins":** this passes at the database level, because the rules already let the `anonymous` role read public pins. The app's signed-out problem is one layer up: the Data API rejects requests with no token before they reach the database (see assumptions.md). The live API tests will show that failing until the app fetches an anonymous token.

### How they're written

- **Nothing is left behind.** Each test runs in a transaction that's rolled back (`rolledBack()` in `db.ts`).
- **Tests act as a caller** with `actAs(db, userId)`: the `authenticated` role with that ID, or `anonymous` for null. This is what the Data API does for each request.
- **Errors are expected with `attempt()`**, which wraps a query in a savepoint so a refused statement doesn't abort the rest of the test.
- **Every test uses a brand-new connection,** as the Data API would. Before migration `012` this hid a real problem: the first ID lookup on a new connection lost the caller (see assumptions.md).
- **Known problems are marked `it.fails`,** with names starting `KNOWN PROBLEM`. They pass while the problem exists and fail once it's fixed, so a fix can't go unnoticed. (None at the moment.)
- **One test commits data:** two uploads at once need two real connections. It uses its own organisation and deletes everything it made, even if it fails.
- **Fixtures fill in Neon Auth's columns.** `insertRow()` reads which columns a table requires and fills any the test doesn't set, so the fixtures only name the columns the app relies on.
- **Type-check them** with `npx tsc -p ../db/tests` from `map-app/`. Their packages are `map-app`'s, which `db/tests/tsconfig.json` and the test config point at.

---

## Planned

### Live API tests

Real requests to the `dev` branch's Data API and Auth, with test accounts. These cover the Neon side of the Data API and Auth assumptions.

- **To check first:** whether a Neon branch gets its own Data API and Auth endpoints. If not, these run against a test organisation on the main project.

### E2E tests

Playwright, starting `npm run dev` itself, which also covers the dev server's `fs.allow` setting.

- **Faked network** for most flows: deterministic and needs no secrets.
- **A few live smoke tests** against the `dev` branch, such as cross-site sign-in.
- WebKit on Windows only roughly matches Safari, so real Safari checks stay manual.

---

## CI (later)

Each layer gets its own npm script (`test`, `test:db`, `test:api`, `test:e2e`) so they can be turned on in CI one at a time. Unit and faked-network e2e tests need no secrets, so they go first; database and live tests need the `dev` branch's connection details as repository secrets.
