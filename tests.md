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

---

## The layers

| Layer | Checks | Tool | Status |
|---|---|---|---|
| **Unit** | The app's own logic, with Neon faked: what it sends and how it reads replies | Vitest | Done |
| **Database** | Security rules, triggers and limits in Postgres | Vitest + a Postgres driver, against a Neon test branch | Planned |
| **Live API** | That Neon's Data API and Auth behave the way the app assumes | Vitest, real HTTP, against the test branch | Planned |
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

## Planned

### Database tests

Against a Neon branch called `test`, reset from the main branch before each run, so it has the real schema and Neon Auth's tables. Each test runs in a transaction that's rolled back.

- `DATABASE_URL` for the test branch goes in `map-app/.env.test`, which git ignores. Never in a `VITE_` variable.
- **To check first:** that the free plan allows the branch, and how `auth.user_id()` reads the caller, so a test can act as a given user.

### Live API tests

Real requests to the test branch's Data API and Auth, with test accounts. These cover the Neon side of the Data API and Auth assumptions.

- **To check first:** whether a Neon branch gets its own Data API and Auth endpoints. If not, these run against a test organisation on the main project.

### E2E tests

Playwright, starting `npm run dev` itself, which also covers the dev server's `fs.allow` setting.

- **Faked network** for most flows: deterministic and needs no secrets.
- **A few live smoke tests** against the test branch, such as cross-site sign-in.
- WebKit on Windows only roughly matches Safari, so real Safari checks stay manual.

---

## CI (later)

Each layer gets its own npm script (`test`, `test:db`, `test:api`, `test:e2e`) so they can be turned on in CI one at a time. Unit and faked-network e2e tests need no secrets, so they go first; database and live tests need the test branch's connection details as repository secrets.
