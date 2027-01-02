# Stål

A self-hosted strength log for a handful of people (each with their own data). It runs as an
iPhone home-screen app (PWA), is served from a small home server (a Raspberry Pi 5 is plenty)
behind a Cloudflare tunnel, and speaks English and Swedish.

- **Fast logging:** last time's numbers pre-filled as ghost values, one tap to complete a set,
  one tap to add one. Set types (warm-up, working, drop, AMRAP, failure), optional RPE or RIR,
  notes, and swapping an exercise mid-session. Bodyweight moves (dips, pull-ups, leg raises) log
  reps, with the kg field for weight added on top: left empty they read "BW × 10".
- **Offline first:** the workout lives on the phone (IndexedDB). Every change goes to a write
  queue first and syncs when the server is reachable; nothing logged is lost to a dead signal.
- **Rest timer:** starts on its own after a set, keeps the screen on, and asks the server for a
  web push as a backup when it ends (best effort: iOS may delay or drop it).
- **Warm-ups and plates:** a warm-up ramp for the first working weight and the plates per side.
- **Records:** estimated 1RM (Epley, adjusted for RPE/RIR), PR alerts during the session,
  per-exercise history and charts.
- **Statistics (History → Statistics):** consistency, strength trends, hard sets per muscle
  against that week's target, load per week and records, over 4 weeks, 3 months, a year or
  everything. Only finished workouts count and warm-ups never do; planned light weeks are marked
  and left out of strength changes. With the health goal it shows what you have done, nothing else.
- **Comeback programme:** a deterministic generator for 3–6 days a week with a 2–3 week ramp-in
  at about half volume, conservative loads from recent lifts (or a calibration session), then
  volume rising towards 10–12 sets per muscle per week.
- **Adaptive engine (deterministic):** double progression for accessories; linear progression
  for the main lifts until two stalls, then an RPE top set with back-off sets. Each prescription
  comes with a short reason ("+2.5 kg: hit 3×8 at RIR 2"). Unrated sets that hit their target
  reps count at the planned RIR, and a session done as prescribed never makes the next load
  lighter for the same reps (more reps next time says so). Weekly hard sets per muscle start at
  10–12 and move by up to 2 a block within 8–20; blocks run 4–6 weeks and end in a deload. A
  reactive deload is suggested only when at least two signals agree (flat e1RM, rep drop-off,
  missed reps, low readiness). Plateaus come with fixes you review as drafts. A pre-workout
  check-in (sleep, soreness, stress) can trim at most one set or 5 % load and never adds.
- **AI coach (optional, OpenRouter):** chat about your own data through read tools that return
  summaries; any plan change is a draft the engine validates against hard limits and you apply
  or reject. Pain and warning signs are caught by a fixed check before any model call. Weekly
  review on demand or on Monday mornings, with a monthly spend cap.
- **How your plan adapts:** a card on Today and a page (`/adapt`) show which layer does what and
  when: the rules engine after every workout (what it set for next time, with its deload,
  plateau, readiness and ramp-in checks), and the AI coach (on or off, the next automatic review,
  its last run and this month's spend). A finished workout shows "What changed for next time".
  Numbers carry a subtle Rules or AI tag. The engine's decision after each finished workout is
  kept in `engine_decision` as a record; nothing reads it back to decide.
- **Running (deterministic, knee-first):** a return-to-running plan from a walk-run ladder to
  30 minutes, 5K, 10K, half and marathon, with realistic timelines. Hard limits nothing can
  exceed, coach drafts included: a single run at most 8 % longer than the longest in the last
  30 days, about 80/20 easy to hard, a marathon long run of at most 3 hours and a 3-week taper.
  A pain check after each run and the next morning sets the gate: green progresses, amber holds
  and cuts the next run by 30 %, red pauses running for 3 days and drops back two levels; two
  reds in four weeks prompt a physiotherapist visit. Missed runs are skipped, never doubled up.
- **One week for lifting and running:** lifts come first on a shared day, no long or hard run in
  the 24 hours before heavy legs, warnings when a move clashes, runner-strength exercises added
  to the lifting plan and counted in its volume, running minutes shown next to leg sets.
- **Two goals:** *Strength first* (everything above) or *Health & energy*, chosen at
  onboarding and changeable in Settings. Health & energy plans a week from WHO/FoHM guidelines:
  150 movement minutes (vigorous counts double) built up gradually from where you start, two
  full-body strength sessions and two short mobility sessions. Onboarding asks about
  equipment (bands, dumbbells, kettlebell, mat, gym days), days and minutes, preferences, and an
  optional PAR-Q+-style health screen: chest pain or fainting means no plan until a doctor has
  been seen, other yeses without clearance give a light plan, and joint problems keep that area
  on its easiest exercises. Pregnancy and the first weeks after birth get conservative defaults.
  - **The week is a queue, not a calendar:** "Next up" is the next open item; missed sessions
    reshuffle into the days left (shorter first, then dropped) instead of piling up. Every
    strength session has a 10-minute version (four exercises, two rounds).
  - **Gym days** have one main exercise per movement (hip thrust machine, leg press, deadlift,
    seated row, chest press machine) in straight sets, legs and hips first, and progress is more
    weight on that exercise; another exercise is only ever the user's choice, made in the plan or
    by putting it in twice in a row. With pain anywhere no weight goes up. The first weight comes
    from what was lifted on the same exercise in the last six weeks, else a cautious suggestion.
    The deadlift is with the empty bar (20 kg) when its start test is ticked, else with dumbbells:
    without the tick, at 65+, in a light plan, with pain anywhere, or when the bar was too heavy.
    After a light plan or a long pain it goes on with the light dumbbells until they have grown.
    Two versions of the workout take turns with the row or the pulldown and one small machine; the
    big lifts are in both, so they get heavier week by week. With one gym day it is the heavy leg
    day: home strength is planned around it, never the day after.
  - **Progression ladders** per movement pattern and equipment (body weight, bands, dumbbells,
    gym), with Stål's own entries for the gaps (band rows, chair and wall variations, carries).
    Reps rise within 8–15, then the next band, a heavier dumbbell or a harder variation; holds
    add 5 seconds. "How hard was it?" per exercise (Easy / Good / Hard / Max, in reps left), or
    RPE or reps in reserve per set, drives it; holds have Easy / Good / Hard / Couldn't finish.
    A rating also reaches the same movement in the other workouts once: easy at the gym brings the
    next step at home forward, hard keeps it where it is (and the other way round, more gently).
    Sets log as reps, band × reps, kg × reps or seconds. Too easy? "Harder version" (in an
    exercise's menu, the swap list or its how-to sheet on Today) moves that movement one step up
    from now on, after a plain-words confirmation; not while light, pregnancy or postpartum mode
    or a pain flag keeps it easy. Placed at the bottom by her answers, an easy first time at the
    top of the range moves two steps instead of one (not for legs and hips at 65+).
  - **How to do it:** exercise names on Today and in the logger open the steps (in her
    language), the muscles worked and, for the dataset's exercises, a start and end picture.
  - **Daily check-in** (energy, mood, sleep, feeling ill): a low day offers gentler options and
    never adds; ten low days in two weeks shows a fixed note to talk to a doctor or vårdcentral
    and keeps the week light. Walks and other activities are logged by hand.
  - **Plain words:** no volume or record pop-ups, and the coach says "reps left" rather than RIR
    unless you turn on training terms. The coach has its own rules for this goal (no weight or diet talk, no pressure, referrals as
    fixed text) and can only propose easier swaps, moves, the short version or schedule changes.
- **Runs in, workouts out:** FIT upload (several files or a zip), manual entry, or Garmin's
  official Personal API (optional, pull-only, the owner account only). Each planned run downloads as a structured FIT
  workout for the watch (copy it to `GARMIN/NewFiles` over USB).
- **Your data:** JSON and CSV export, nightly SQLite backups.
- **Accounts and languages:** username and password, no sign-up (accounts are made on the
  server). Each account's training, settings, coach chats and budget are its own; the exercise
  library is shared. English or Swedish per account (default: the browser's), including the
  engine's reasons and the coach's replies.

## Stack

Bun, TanStack Start (React 19, Vite, Nitro), Drizzle ORM on `bun:sqlite`, Tailwind CSS,
Workbox. Tests with `bun test`, lint and format with Biome.

## Development

```sh
bun install
bun run db:migrate
bun scripts/user.ts rename owner dev    # claim the owner account
bun scripts/user.ts passwd dev          # asks for a password (no echo)
bun run dev                             # http://127.0.0.1:3290
```

```sh
bun run check       # Biome
bun run typecheck
bun run test
```

The exercise library is seeded from `vendor/free-exercise-db` on first start. Its pictures for
the exercises the plans use live in `public/exercise-images`; `bun scripts/exercise-images.ts`
downloads them again from the pinned dataset commit (see `vendor/free-exercise-db/NOTICE.md`).

The coach is off without `OPENROUTER_API_KEY`. For local work on the coach screens,
`COACH_FIXTURES=1` swaps the model for scripted replies (ignored in production). Tests never
call the network: the coach takes an injected transport, and `src/server/coach/eval.test.ts`
runs the evaluation scenarios (plateau, overreaching, knee pain, running drafts, a question
about your own data) against scripted model turns.

Screenshots at iPhone size, light and dark:

```sh
./scripts/shots.sh <out-dir>                                              # logging screens
SHOTS_SCRIPT=scripts/shots-multiuser.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # sign-in, Swedish
SHOTS_SCRIPT=scripts/shots-engine.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # engine and coach
GARMIN_API_KEY=shots-fake-key GARMIN_API_BASE_URL=http://127.0.0.1:3298 \
  SHOTS_SCRIPT=scripts/shots-run.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # running
SHOTS_SCRIPT=scripts/shots-health.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # Health & energy, EN + SV
SHOTS_SCRIPT=scripts/shots-adapt.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # how the plan adapts, EN + SV
SHOTS_SCRIPT=scripts/shots-stats.ts ./scripts/shots.sh <out-dir>  # statistics: new, a year in, health goal
```

The running screenshots use synthetic FIT files and a local fake of the Garmin API on port 3298;
no real account or personal data.

## Accounts

There is no sign-up page and no admin screen. Accounts are managed on the server with
`scripts/user.ts` (inside the container in production: `docker compose exec app bun
scripts/user.ts …`):

```sh
bun scripts/user.ts list
bun scripts/user.ts rename owner <you>             # claim the owner account (first time)
bun scripts/user.ts passwd <you>                   # set or reset a password; signs out everywhere
bun scripts/user.ts create <name> --name "Name"    # another account (role member)
bun scripts/user.ts signout <name>                 # end every session of an account
```

Passwords are read from the terminal without echo (or one line from stdin when piped), never
from arguments. The database migration that introduced accounts creates a placeholder owner,
username `owner`, with no password (nobody can sign in as it) and gives it all existing data.
The first account is the owner (admin): `create` refuses to run until the owner is claimed.
Only the owner account gets Garmin sync (see below).

## Security

- **Sign-in:** username and password, hashed with scrypt (N=2^15, r=8, p=1, per-password salt).
  Unknown user, wrong password and an account without a password all take the same time and get
  the same message. Passwords are never logged.
- **Sessions:** a random 256-bit token in a cookie (`__Host-` prefixed, `HttpOnly`, `Secure`,
  `SameSite=Lax`, 90 days, renewed at most once a day while in use). The server stores only the
  token's SHA-256, so sessions can be revoked: signing out ends this one, a password change ends
  all others, `scripts/user.ts passwd` and `signout` end all.
- **Rate limits:** sign-in attempts are counted before the password is checked, per client
  address (10 per 15 minutes) and per username (10 per 15 minutes, so spreading guesses over
  addresses does not help); past either limit even a correct password is refused until the
  window passes. The username limit does not apply from an address that user has signed in from
  in the last 90 days (stored as a hash of user and address), so someone guessing a username
  can't lock its owner out. Past 100 attempts an hour overall, every attempt is slowed down
  rather than refused. At most two password checks run at once (scrypt takes 32 MiB each); more
  get an immediate 429. A tripped limit is logged once with the address and username. The client
  address is `CF-Connecting-IP` only when the connection comes from loopback (the Cloudflare
  tunnel); otherwise the TCP peer, and without one sign-in is refused (503). IPv6 addresses
  are limited and remembered per /64. The counters are in memory: a restart clears them.
  Changing the password in Settings has its own limit (5 wrong current passwords per 15
  minutes).
- **Default deny:** everything needs a session except the sign-in page, `GET /api/health` and
  static build files (JavaScript, CSS, icons, the vendored exercise pictures; they contain no
  data). Pages redirect to the
  sign-in page, API calls get 401.
- **Cross-site requests:** every write must carry an `Origin` equal to `PUBLIC_URL` (and
  `Sec-Fetch-Site: same-origin` when sent), the sign-in form included.
- **Headers:** a Content-Security-Policy that allows scripts only from the app itself plus the
  inline scripts carrying the page's per-response nonce (the router's own and the shell's two
  boot scripts; anything injected lacks it), no `eval`, `frame-ancestors 'none'`, HSTS (with https),
  `Referrer-Policy: same-origin`, `X-Content-Type-Options: nosniff`.
- **Data isolation:** every personal table carries `user_id`, and every query goes through a
  per-request user context (`src/server/context.ts`); background jobs run as each user in turn.
  Ids that belong to someone else answer exactly like ids that don't exist. A test calls every
  API route as one user against another user's ids (`src/server/isolation.test.ts`).
- **Shared phones:** the offline copy (IndexedDB), the write queue and the service worker's
  cached API responses are per account. Signing out wipes them, and so does signing in as
  someone else. Queued writes carry the account they were made under, and the server refuses
  them (409) for any other account.
- **Coach budget:** each account has its own monthly cap (`COACH_MONTHLY_CAP_USD` by default),
  inside a cap for all accounts together (`COACH_GLOBAL_MONTHLY_CAP_USD`).
- **Garmin:** the server holds a single Garmin Personal API key in the environment
  (`GARMIN_API_KEY`), and it belongs to the owner account: only the owner's runs and health
  metrics are synced. Other accounts upload FIT files. The key is never stored in the database
  or returned by the API. (Per-user keys would need encrypted storage; with one Garmin user
  that is complexity without a benefit.)
- The app listens on `127.0.0.1` only.

## Deploy

CI (GitHub Actions) runs lint, typecheck and tests on every change, and on `main` builds the
arm64 image and publishes `ghcr.io/<owner>/<repo>:sha-<commit>`. The server only pulls and
runs images.

One-time setup on the server:

1. Clone the repository and `docker login ghcr.io` (a token with `read:packages`).
2. `./scripts/setup-env.sh`: writes `.env.production` (mode 600) with `PUBLIC_URL` and a
   generated VAPID key pair.
3. `./scripts/deploy.sh --wait`. The container uses the host network and listens on
   `127.0.0.1:3290`, so the tunnel's connections arrive from loopback.
4. Create the accounts (see Accounts).
5. Route a hostname to it in the Cloudflare tunnel's ingress (before the catch-all rule):

   ```yaml
   - hostname: stal.example.com
     service: http://127.0.0.1:3290
   ```

   `PUBLIC_URL` must be `https://` plus that hostname.
6. On the iPhone: open that URL in Safari, sign in, Share, Add to Home Screen. Turn on rest
   notifications under Settings in the installed app.

Later deploys: `./scripts/deploy.sh --wait`. It snapshots the database when the new image
brings migrations, keeps rollback tags, and waits for health; `--rollback <tag>` undoes.

## Backups

The app writes `data/backups/stal-YYYY-MM-DD.db` every night (14 kept) and deploys add
`pre-deploy-*.db` snapshots before migrations. To restore: stop the container, copy a backup
over `data/stal.db` (remove any `stal.db-wal` and `stal.db-shm`), start it again.

## Licence and attribution

Stål is free software under the GNU Affero General Public License v3.0 (see `LICENSE`).

FIT files are decoded with [fit-file-parser](https://github.com/jimmykane/fit-parser) (MIT),
a dependency. Workout files for the watch are written by a small encoder in this repository
(`src/server/run/fit-writer.ts`), based on the public FIT protocol description. No Garmin SDK
code is used. Garmin is a trademark of Garmin Ltd. or its subsidiaries.

Exercise data: [free-exercise-db](https://github.com/yuhonas/free-exercise-db), released into
the public domain under the Unlicense; see `vendor/free-exercise-db/NOTICE.md`.
