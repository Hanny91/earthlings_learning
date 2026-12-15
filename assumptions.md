# Assumptions to check

Things the survey map code assumes but that couldn't be confirmed while building, because Neon wasn't set up yet. Work through these once the Neon project, Auth and Data API are running. Tick each one off or note what changed.

**Each item has two marks.** The first is ticked once the assumption is confirmed. The second shows which kind of automated test covers it, with the test files named at the end of the item:

- `[U]` unit test: the app's side only, with Neon faked
- `[D]` database test: the real security rules and triggers on the Neon `dev` branch
- `[A]` live API test, `[E]` e2e test: planned, see [tests.md](tests.md)
- Several letters, such as `[U D]`, when more than one kind covers it
- `[ ]` no automated test yet

A test mark doesn't tick the first box: a unit test can pass while Neon behaves differently.

---

## Neon setup

- [x] [D] **Data API is enabled** on the database, so `auth.user_id()` and the `anonymous` / `authenticated` roles exist. `auth.user_id()` is confirmed, because migration `001` applied; the roles are confirmed once `003` applies. (`probe.test.ts`)
- [x] [D] **The caller's ID reaches the security rules.** Confirmed: pins load signed in and out after `007`. The Data API roles can't use Neon's `auth` schema, and `006`'s grants were ignored ("no privileges were granted"). Migration `007` adds `app_private.current_user_id()`, a SECURITY DEFINER wrapper around `auth.user_id()`, and switches the column default, policies and `pins_in_bbox` to it. To check: pins load signed in and out, a new pin's popup shows Edit/Delete for its creator, and not for anyone else. (`probe.test.ts`, `pins.test.ts`)
- [x] [ ] **Data API trusts Neon Auth tokens**, so a signed-in request runs as `authenticated` with `auth.user_id()` set to the user's ID.
- [x] [ ] **Neon Auth is enabled with the organization plugin** before the first migration run. Migration `002` reads its tables, and Postgres checks they exist when it creates the functions.
- [x] [ ] **`https://earthlingslearning.co.uk` is in Neon Auth's trusted domains.**
- [ ] [ ] **Cross-site sign-in works.** The auth server is on a Neon domain and the site is on earthlingslearning.co.uk, so the session cookie has to work across the two (`credentials: 'include'` in [auth.ts](map-app/src/auth.ts)). Check this in Safari as well, which blocks cross-site cookies by default.

## Auth tables (`map-app/db/migrations/002_org_helpers.sql`)

- [x] [ ] Memberships are in **`neon_auth.member`**, with columns **`"organizationId"`**, **`"userId"`** and **`"role"`**. Confirmed: migration `002` applied.
- [x] [ ] Organisations are in **`neon_auth.organization`**, with columns **`id`** and **`name`**. Confirmed: migration `002` applied.
- [x] [ ] IDs are compared as text (`::text`). Confirmed: Neon Auth's `organization.id`, `member."organizationId"` and `member."userId"` are `uuid`, with `id` defaulting to `gen_random_uuid()`. Storing `pins.created_by` / `organisation_id` as uuid would be tidier; it's optional, so consider it in a later migration.
- [x] [D] **Roles** are stored as the plugin's `owner`, `admin` and `member` strings in `neon_auth.member.role`. `my_managed_org_ids()` treats `owner` and `admin` as able to change any of the organisation's pins. (`organisations.test.ts`)

## Auth client (`map-app/src/auth.ts`)

- [x] [ ] **The stock Better Auth client works against `VITE_AUTH_URL`**, using `better-auth/client` with the `organizationClient` and `jwtClient` plugins. If Neon requires its own SDK instead, only this file changes.
- [x] [ ] **`client.token()` (jwt plugin) returns the token the Data API accepts** as `Authorization: Bearer …`. Confirmed: the token comes from `/token`. An early "no token" error came from pins loading before the session was restored; `getAccessToken()` now waits for the first session check.
- [ ] [U] **The token has an `exp` claim.** If it doesn't, the cache simply fetches a fresh token on every request, which still works but is slower. (`auth.test.ts`)
- [x] [ ] **Email verification by code.** Neon Auth is set to *Verification code*; confirmed that the email contains a code, not a link.
  - Neon's code option is Better Auth's email-OTP plugin, so `emailOTPClient` with `client.emailOtp.verifyEmail({ email, otp })` and `client.emailOtp.sendVerificationOtp({ email, type: 'email-verification' })` work.
  - Sign-up doesn't sign the user in. The dialog switches to "Check your email" with a code box.
  - After a correct code, the user is signed in. If verifying doesn't start a session, the dialog signs in with the password just typed, so either way should work.
  - Signing in before verifying fails with code `EMAIL_NOT_VERIFIED`. The dialog then sends a new code and shows the code box.
- [ ] [ ] **Neon's built-in email** has acceptable sending limits and sender address for the test run, or an SMTP provider is needed sooner.
- [ ] [ ] **`client.organization.list()` returns the user's organisations** with `id` and `name`.

## Organisations and invites (`map-app/src/auth.ts`, `OrganisationsDialog.tsx`, `AcceptInviteDialog.tsx`)

- [x] [ ] **You can create an organisation outside the app and be its owner**, through the Neon Auth console if it has one, or another route. There's no create form in the app yet.
- [ ] [ ] **The organisation plugin's client methods exist with these names and shapes:** `getFullOrganization` (returning `members[].user.name/email` and `invitations[]`), `inviteMember`, `cancelInvitation`, `getInvitation`, `acceptInvitation`, `rejectInvitation`, `updateMemberRole`, `removeMember` and `leave`.
- [x] [ ] **`inviteMember` works with no email sending configured**: it creates the invite and returns its ID, rather than failing because there's no email sender set up.
- [ ] [ ] **The server lets owners and admins** invite people, change roles and remove members, but not ordinary members.
- [ ] [ ] **`getInvitation` only works for the signed-in invitee** whose email matches the invite. The accept screen relies on this and explains it when it fails.
- [x] [D] **Invite expiry is 30 days** (migration `010`, a trigger that overwrites Neon Auth's 48-hour default). Check that: The test also fails if Neon drops the trigger when it updates Neon Auth. (`organisations.test.ts`)
  - Invites live in `neon_auth.invitation` with camelCase `"expiresAt"` and `"status"` columns.
  - The migration role can create a trigger on that table. 006 found the owner can't grant on Neon's `auth` schema, so this may be refused too.
  - A new invite shows "expires" about 30 days out in the Organisations panel, and an invite older than 48 hours can still be accepted.
  - The trigger is still there after Neon updates Neon Auth.
- [ ] [U] **The invite link** `https://earthlingslearning.co.uk/map/?invite=<id>` opens the app, and the `?invite=` part is removed from the address bar after accepting, declining or closing. (`inviteMessage.test.ts`)
- [x] [ ] **Neon Auth's invitation email stays off** (turned off in the Neon console on 2026-11-21) and creating an invite still works with it off.
- [x] [ ] **The copied invite message keeps its line breaks** when pasted into WhatsApp and into an email.
- [x] [ ] **The invite message appears right after "Create invite link"**. It waits for the pending invites list to reload so it can show the expiry date; if the new invite isn't in that list, no message shows.

## Data API client (`map-app/src/pinsApi.ts`)

- [ ] [U] **`VITE_DATA_API_URL` is the full base URL Neon gives you** (including any path such as `/rest/v1`) with no trailing slash, so `/pins` and `/rpc/pins_in_bbox` can be appended directly. (`dataApi.test.ts`)
- [ ] [U] **The PostgREST features the code uses are supported:** `Prefer: return=representation` and `?select=id` on writes. (`pinsApi.test.ts`)
- [x] [D] **Requests without an `Authorization` header run as `anonymous`.** **Wrong, by design (found 2026-12-15).** Neon's Data API docs say the `anonymous` role is for requests whose token carries `"role": "anonymous"` (such as Neon Auth anonymous tokens) or has no role claim, and that requests with no token are rejected with 401. So the `401 PGRST302` seen since 2026-11-14 is expected, not a Neon bug, and the support ticket (`8c53bcfb-05ba-4505-9951-c8729193976e`) can be closed. Signed-out viewing needs the app to get an anonymous token first, or stays off. Neon's SDK does this with `allowAnonymous: true`, fetching a short-lived token from Neon Auth's `GET /token/anonymous` ([Data API access control](https://neon.com/docs/data-api/access-control)). The app now does this (next item), and the add-pin form says public pins are seen by anyone again. The database side is right: acting as `anonymous`, public pins are visible and nothing else. (`pins.test.ts`)
- [x] [U] **Signed-out visitors get an anonymous token from Neon Auth's `GET /token/anonymous`**, and the Data API accepts it as the `anonymous` role. The address and the `{ token, expires_at }` reply are taken from Neon's SDK source (`packages/auth/src/plugins/anonymous-token.ts` and `getJWTToken` in `packages/auth/src/core/adapter-core.ts`, [neondatabase/neon-js](https://github.com/neondatabase/neon-js)), not from the docs. `getAccessToken()` in `auth.ts` asks for it only when nobody is signed in, reuses it until 30 seconds before it expires, and goes without a token if Neon Auth refuses. (`auth.test.ts`)
  - Confirmed on `dev` 2026-12-15: signed out, the public pins show. Production gets it when `maps` is merged into `main`; check it there the same way.
- [ ] [ ] **The Data API sends CORS headers** for `https://earthlingslearning.co.uk` (and `http://localhost:5173` for development). Set these in the Data API's *CORS allowed origins* (under *Show advanced*).
- [x] [U D] **`geom` accepts EWKT text** (`SRID=4326;POINT(lng lat)`) in insert and update bodies. (`pinsApi.test.ts`) Confirmed: inserts as `authenticated` with EWKT text work on the `dev` branch, and pins are added this way in the live app. (`pins.test.ts`)
- [ ] [U] **Error bodies have PostgREST's shape** (`code`, `message`, `hint`), which is what the friendly error messages rely on. (`dataApi.test.ts`)
- [ ] [U D] **An update or delete the user isn't allowed to make returns an empty list**, not an error. RLS hides the row, and the client turns the empty list into a "no permission" message. (`pinsApi.test.ts`, `imagesApi.test.ts`) The database side is confirmed: a refused update or delete changes 0 rows without an error. Still to check through the Data API. (`pins.test.ts`, `mapImages.test.ts`)

## Map (`map-app/src/map.ts`, `map-app/src/layers.ts`)

- [ ] [U] **The Thunderforest Landscape URL and key parameter are correct**: `https://{s}.tile.thunderforest.com/landscape/{z}/{x}/{y}{r}.png?apikey=…`. Also check whether the key should be restricted to `earthlingslearning.co.uk` in the Thunderforest dashboard. (`layers.test.ts`)
- [x] [ ] **The OpenStreetMap fallback is acceptable for development only.** OSM's tile policy doesn't allow heavy production use, so set `VITE_THUNDERFOREST_KEY` before going live.
- [x] [ ] **Default view** (centre 50.4, -4.9, zoom 9, showing Cornwall) frames the county the way you want.
- [ ] [ ] **Overlay layers are still to do.** Soil parent material/hydrogeology, rivers and MAGIC have empty panes reserved in `layers.ts`; each needs a WMS URL and layer name.

## UI (`map-app/src/components/`)

- [ ] [ ] **The 8-character minimum password** in the sign-up form matches Neon Auth's own rule. If Neon's minimum is different, its error message will show instead.
- [x] [ ] **The private-property advice wording** in the add-pin form ([PinForm.tsx](map-app/src/components/PinForm.tsx)) says what you want.
- [x] [ ] **Pin popups size correctly.** React renders popup content into Leaflet's popup after Leaflet has sized it, so [MapView.tsx](map-app/src/components/MapView.tsx) calls `popup.update()` once the content is there. Check that popups aren't narrow or clipped on first open.
- [x] [ ] **An open pin popup stays open** when the map pans to fit it, which triggers a reload. Markers are now kept by pin ID ([map.ts](map-app/src/map.ts)), so a reload shouldn't close it.
- [x] [ ] **`<dialog>` support** covers the browsers your users have. All current browsers support it.

## Database behaviour

- [x] [D] **Identity column inserts work** for the `authenticated` role, which has no separate sequence grant. (`pins.test.ts`)
- [ ] [U D] **The rate-limit error reaches the client readably** (message "Rate limit reached…", hint `rate_limit`) through the Data API. (`dataApi.test.ts`) The database side is confirmed: the 31st pin in an hour fails with code `P0001`, hint `rate_limit`. Still to check that the Data API passes the hint through. (`pins.test.ts`)
- [ ] [D] **Pin creators show in popups** (migration `011`). `app_private.user_info()` reads `name` and `email` from `neon_auth."user"`, matched on `id`. Check that a pin's popup shows "By Name (email)", and note whether your own individual pins show your account or another one: they currently can't be edited because their `created_by` doesn't match your user ID. "By unknown user" means `created_by` matches no account at all, so the ID in the token isn't the user ID. The database side is confirmed: `pins_in_bbox` returns the creator's name and email, and nulls for an unknown creator. (`pins.test.ts`)
- [ ] [ ] **Creator emails are visible to anyone who can see the pin** (decided 2026-11-14). Revisit before inviting people outside the project.
- [x] [D] **Policy checks in `(select …)` run once per query**, not once per row. You can confirm with `EXPLAIN` on a `pins_in_bbox` call: the plan should show an InitPlan. Confirmed: the plan shows an InitPlan. (`pins.test.ts`)

## Aerial photos (`map-app/db/migrations/008_map_images.sql`, `map-app/src/imagesApi.ts`)

Phase 1 of [photos.md](photos.md) was tested with a temporary upload page, now removed. Phase 2 added the real upload form: **Organisations → (an organisation) → Aerial photos**, shown to owners and admins.

- [x] [ ] **Neon accepts uploads up to the table's 4 MB limit.** Confirmed: a 3.89 MB JPEG (a ~5.2 MB base64 request) uploaded and came back intact; a 4.20 MB one was refused by the table with code `23514`, not by Neon. Neon's own limit is somewhere above that, so uploads don't need splitting.
- [x] [ ] **`"*/*"` downloads don't work on Neon.** `008`'s `map_image_file` returned a 0.67 MB JPEG as 1.69 MB of unusable data, so raw binary doesn't survive the Data API. `009` replaces it with `map_image_base64`, which returns base64 text in JSON (about a third bigger), and the browser turns it back into a JPEG.
- [x] [ ] **Base64 downloads work.** Confirmed after `009`: the 0.67 MB test photo came back the same size and the thumbnail showed, so the upload was intact too.
- [x] [ ] **The Data API honours `Cache-Control`** from `set_config('response.headers', ...)`. Confirmed on `map_image_file`; `map_image_base64` sets the same header.
- [ ] [ ] **The browser reuses the cached download** on a later page load (the Network tab shows "(disk cache)" for `map_image_base64`). It may not, because the request carries a login token; that only costs a re-download per visit.
- [ ] [D] **A missing photo returns 404.** `map_image_base64` raises `P0002`, which PostgREST turns into a 404. The database side is confirmed: `P0002` for a missing or hidden photo. Still to check the Data API's 404. (`mapImages.test.ts`)
- [x] [ ] **`notify pgrst, 'reload schema'` does nothing on Neon.** After `009`, the new function gave `PGRST202` ("Could not find the function … in the schema cache") until the schema was refreshed in the Neon console. After every migration that adds or changes tables or functions, refresh the schema on the Data API page.
- [x] [ ] **Upload and download times** are acceptable: 4.7 s up and 3.2 s down for the 3.89 MB photo. Phase 2's compression aims for 3 MB or less, so real uploads will be quicker.
- [ ] [U D] **The 10-per-organisation limit** gives the friendly "already has the most photos" message (hint `photo_limit`) on the 11th upload, and holds when two uploads happen at once (an advisory lock serialises them). The database side is confirmed: the 11th upload fails with hint `photo_limit`, including two uploads at once. Still to check that the Data API passes the hint through. (`mapImages.test.ts`)
- [x] [D] **Only owners and admins can upload.** The Aerial photos section is hidden from ordinary members, so this only matters if the database rule is wrong. To check the rule itself, a member would need to call `upload_map_image` directly (e.g. from the browser console); it should fail with a permission error. Confirmed: members, outsiders and signed-out visitors are all refused by the database. (`mapImages.test.ts`)
- [ ] [ ] **Safari's `canvas.toBlob('image/jpeg')`** produces a JPEG at the requested quality ([imageCompress.ts](map-app/src/imageCompress.ts)). If it doesn't, the form says the browser "couldn't save the photo as a JPEG" rather than uploading the wrong thing.
- [x] [ ] **Photos come out the right way up.** `createImageBitmap(file, { imageOrientation: 'from-image' })` follows the camera's orientation data. Check with a phone photo taken in portrait.
- [ ] [ ] **Large drone photos compress on the devices admins use.** A 48-megapixel photo needs a few hundred MB of memory while being read. Fine on a computer; a phone may fail with "too large for this device to process".
- [ ] [ ] **Compression lands where photos.md expects:** a typical drone photo comes out at 4000px and 1–3 MB. The form shows the before and after size.
- [ ] [ ] **Location data is removed.** Re-saving through a canvas drops EXIF, including GPS. Check by downloading an uploaded photo and looking at its properties (in Windows: right-click → Properties → Details): there should be no GPS section.
- [ ] [ ] **HEIC photos** (iPhone default) get a readable "save it as a JPEG" message in Chrome and Firefox, which can't read them. Safari can, so they should just work there.
- [x] [ ] **The test page is removed** (`map-app/photo-test.html`, `map-app/src/photoTest.tsx`).

## Lining up photos (`map-app/src/components/AlignPhotoDialog.tsx`, `georef.ts`, `AerialImageLayer.ts`)

Phases 3 and 4 of [photos.md](photos.md). Open it from **Organisations → (an organisation) → Aerial photos → Line up**, or upload a photo, which goes straight there.

- [x] [D] **Saving an alignment works through the Data API**: `PATCH /map_images` with `control_points` and `corners` succeeds for owners and admins, and the photo then shows **Re-align** instead of **Line up**. (`mapImages.test.ts`)
- [x] [D] **The database accepts the corners the app sends** and builds the footprint (`map_images_before_write` in `008`). A refusal shows "The points don't agree with each other". (`mapImages.test.ts`)
- [x] [ ] **Re-align starts from the saved points**, with the map on the photo's position.
- [x] [ ] **The preview lines up with the map** at every zoom level and doesn't drift when panning. It hides during the zoom animation and reappears in place, which is expected.
- [x] [ ] **Angled photos bend correctly.** With 6 or more points on an angled photo, the status says "fitted as an angled photo" and the preview's far edge is wider than its near edge.
- [x] [U] **Error numbers are believable.** A careful alignment should read around 1–2 m. Deliberately drag one map marker about 10 m away: its number should jump to roughly 10 m. With only 4–5 points a neighbouring point can read as high too; that's a limit of the maths, which the screen explains. (`georef.test.ts`)
- [ ] [ ] **Phone layout**: the Photo and Map tabs switch automatically after each click, and both views size correctly the first time each tab is shown.
- [ ] [ ] **Escape, the × button and leaving with unsaved points** ask "Leave without saving your points?" first, and both closing and saving return to the same organisation's page.
  - Also try pressing Escape twice in a row in Chrome without clicking in between. Chrome sometimes won't let the second press be cancelled; the dialog then reopens straight away if you choose to stay. Check the points are still there.
- [ ] [ ] **Landscape is enough to align against.** If matching the photo to the drawn map is too hard in practice, consider an aerial imagery toggle on the alignment map (Esri World Imagery is the usual free one; check its terms first).
- [ ] [ ] **Development zoom limit**: without a Thunderforest key the alignment map falls back to OpenStreetMap, which has no tiles past zoom 19, so zooming further shows a blank map. Thunderforest goes to 22.

## Aerial photos on the map (`map-app/src/map.ts`, phase 5)

- [ ] [ ] **The switch appears only for organisation members**: signed out, or signed in without an organisation, there's no "Aerial photos" control.
- [ ] [ ] **Photos appear from zoom 14** with the switch on, and the control says "Zoom in to see photos" further out.
- [x] [ ] **Photos sit under the pins** (the `aerial` pane at z 220) and clicks on the map through a photo still add pins.
- [ ] [ ] **The organisation list is fetched once per visit** and shared by the map and the Organisations dialog. After joining or leaving through the app it refreshes; an organisation created or joined from another browser or the Neon console only shows after a reload.
- [x] [D] **Members see their own organisation's photos only.** A member of a different organisation sees none of them, even when zoomed in on the same spot.
- [ ] [ ] **The switch and opacity are remembered** after a reload on the same device.
- [ ] [ ] **Re-aligning or deleting** a photo in the Organisations dialog updates the map without a reload.
- [ ] [ ] **Zoom 14 is the right threshold.** Lower it in `map.ts` (`AERIAL_MIN_ZOOM`) if people want photos visible further out; each photo in view is downloaded once per visit.

## Database tests (`map-app/db/tests/`)

The probe (`npm run test:db -- probe`) checks these; every other database test relies on them. Items elsewhere in this file get a `[D]` once their database test has passed on the `dev` branch.

- [x] [D] **The owner role can switch to `anonymous` and `authenticated`** with `set local role`, so tests can act as the Data API does. (`probe.test.ts`)
- [x] [D] **`auth.user_id()` reads the caller's ID from `request.jwt.claims`** (its `sub`), as PostgREST sets it. If it doesn't, the probe prints how it does work; the fallback is a stand-in for the caller's ID on the `dev` branch only, which would test a modified copy of the security code. Confirmed: it does, so no stand-in was needed. (`probe.test.ts`)
- [x] [D] **The owner role can add rows to `neon_auth`'s `user`, `organization`, `member` and `invitation` tables.** 010's update to `invitation` suggests it can. The tests fill any required columns they don't name, so Better Auth's exact columns don't matter. (`probe.test.ts`)
- [ ] [D] **The caller's ID survives the first call on a new connection.** It didn't (found 2026-12-15): on a brand-new connection, the first `auth.user_id()` inside a SECURITY DEFINER function returned null ([neon#12988](https://github.com/neondatabase/neon/issues/12988)). Every helper in `app_private` is SECURITY DEFINER. **Fixed by migration `012`**, which reads the caller's ID from `request.jwt.claims` and only falls back to `auth.user_id()` when that's empty. (`pins.test.ts`)
  - Applied to the `dev` branch on 2026-12-15. **Not yet on production:** since `migrate.yml` now sends `maps` pushes to `dev` only, it reaches production when `maps` is merged into `main`.
  - To check once it's live: signed in, pins load with Edit buttons on your own pins, and organisation photos show, including on the first load after the site has been idle.
  - Assumes the Data API sets `request.jwt.claims` on every request. The `dev` branch's roles have no JWK configured and the Data API logs in as `authenticator`, PostgREST's pattern, which sets it. If it didn't, the fallback keeps today's behaviour.
- [ ] [ ] **The `dev` branch has its own compute**, so database tests don't slow the live site. Branches on the free plan normally do.

## Build and deploy

- [x] [ ] **GitHub repository variables** `VITE_DATA_API_URL`, `VITE_AUTH_URL` and `VITE_THUNDERFOREST_KEY` are set (as variables, not secrets).
- [x] [ ] **GitHub secret** `DATABASE_URL` is set for the migrations workflow.
- [x] [ ] **`psql` is available on `ubuntu-latest`** for [map-app/db/migrate.sh](map-app/db/migrate.sh). It's normally pre-installed.
- [ ] [ ] **The FTP upload excludes** `map-app/` (which now holds `db/`) and the markdown docs, and uploads the built `map/` folder.
- [ ] [ ] **The logo shows on the live map.** The app no longer bundles `Logo.png`; the deploy sets `VITE_LOGO_URL=/assets/images/Logo.png`, which assumes the site's `assets/` folder is uploaded to `/public_html/assets/`. In `npm run dev` there's no logo unless `.env.local` sets `VITE_LOGO_URL` (see `.env.example`).
- [ ] [ ] **The site name shows on the live map** in the header, the browser tab (`Survey Map - Earthlings Learning`) and copied invite messages. The deploy sets `VITE_SITE_NAME`; `vite.config.ts` fills the page title and description from it at build time.
- [x] [ ] **Node 22 builds cleanly.** Locally you're on Node 20.12, which only gives engine warnings for some of `better-auth`'s dependencies.

## Going public

- [ ] [ ] **Remove `<meta name="robots" content="noindex">`** from [map-app/index.html](map-app/index.html) when the map should appear in search results. Add `/map/` to `sitemap.xml` and the site nav at the same time.

## Placeholders to replace

- [ ] [ ] **Survey fields:** `title` and `notes` stand in for the real ones.
- [ ] [ ] **Rate limit:** 30 pins per user per hour ([004](map-app/db/migrations/004_pins_rate_limit.sql)).
- [ ] [ ] **Row cap:** `pins_in_bbox` returns at most 500 rows ([005](map-app/db/migrations/005_pins_in_bbox.sql)).
