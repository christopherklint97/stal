# Stål

A self-hosted strength log for one person. It runs as an iPhone home-screen app (PWA), is served
from a small home server (a Raspberry Pi 5 is plenty) and is reachable only over Tailscale.

- **Fast logging:** last time's numbers pre-filled as ghost values, one tap to complete a set,
  one tap to add one. Set types (warm-up, working, drop, AMRAP, failure), optional RPE or RIR,
  notes, and swapping an exercise mid-session.
- **Offline first:** the workout lives on the phone (IndexedDB). Every change goes to a write
  queue first and syncs when the server is reachable; nothing logged is lost to a dead signal.
- **Rest timer:** starts on its own after a set, keeps the screen on, and asks the server for a
  web push as a backup when it ends (best effort: iOS may delay or drop it).
- **Warm-ups and plates:** a warm-up ramp for the first working weight and the plates per side.
- **Records:** estimated 1RM (Epley, adjusted for RPE/RIR), PR alerts during the session,
  per-exercise history and charts.
- **Comeback programme:** a deterministic generator for 3–6 days a week with a 2–3 week ramp-in
  at about half volume, conservative loads from recent lifts (or a calibration session), then
  volume rising towards 10–12 sets per muscle per week.
- **Adaptive engine (deterministic):** double progression for accessories; linear progression
  for the main lifts until two stalls, then an RPE top set with back-off sets. Each prescription
  comes with a short reason ("+2.5 kg: hit 3×8 at RIR 2"). Weekly hard sets per muscle start at
  10–12 and move by up to 2 a block within 8–20; blocks run 4–6 weeks and end in a deload. A
  reactive deload is suggested only when at least two signals agree (flat e1RM, rep drop-off,
  missed reps, low readiness). Plateaus come with fixes you review as drafts. A pre-workout
  check-in (sleep, soreness, stress) can trim at most one set or 5 % load and never adds.
- **AI coach (optional, OpenRouter):** chat about your own data through read tools that return
  summaries; any plan change is a draft the engine validates against hard limits and you apply
  or reject. Pain and warning signs are caught by a fixed check before any model call. Weekly
  review on demand or on Sunday evenings, with a monthly spend cap.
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
- **Runs in, workouts out:** FIT upload (several files or a zip), manual entry, or Garmin's
  official Personal API (optional, pull-only). Each planned run downloads as a structured FIT
  workout for the watch (copy it to `GARMIN/NewFiles` over USB).
- **Your data:** JSON and CSV export, nightly SQLite backups.

## Stack

Bun, TanStack Start (React 19, Vite, Nitro), Drizzle ORM on `bun:sqlite`, Tailwind CSS,
Workbox. Tests with `bun test`, lint and format with Biome.

## Development

```sh
bun install
bun run db:migrate
DEV_LOGIN=dev@example.com bun run dev   # http://127.0.0.1:3290
```

Without Tailscale in front, `DEV_LOGIN` stands in for the identity header (development only;
it is ignored in production).

```sh
bun run check       # Biome
bun run typecheck
bun run test
```

The exercise library is seeded from `vendor/free-exercise-db` on first start.

The coach is off without `OPENROUTER_API_KEY`. For local work on the coach screens,
`COACH_FIXTURES=1` swaps the model for scripted replies (ignored in production). Tests never
call the network: the coach takes an injected transport, and `src/server/coach/eval.test.ts`
runs the evaluation scenarios (plateau, overreaching, knee pain, running drafts, a question
about your own data) against scripted model turns.

Screenshots at iPhone size, light and dark:

```sh
./scripts/shots.sh <out-dir>                                              # logging screens
SHOTS_SCRIPT=scripts/shots-engine.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # engine and coach
GARMIN_API_KEY=shots-fake-key GARMIN_API_BASE_URL=http://127.0.0.1:3298 \
  SHOTS_SCRIPT=scripts/shots-run.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>  # running
```

The running screenshots use synthetic FIT files and a local fake of the Garmin API on port 3298;
no real account or personal data.

## Security

The app has no passwords. Tailscale Serve is the only way in, and it adds a
`Tailscale-User-Login` header naming the tailnet user. The app:

- accepts a request only if that header matches `OWNER_LOGIN` (case-insensitive); everything
  else gets 401, except `GET /api/health`;
- requires a same-origin `Origin` (and `Sec-Fetch-Site`, when sent) on every write, against
  `PUBLIC_URL`;
- binds to `127.0.0.1` only.

**Header spoofing.** Any process on the server that can reach the app's port could send the
header itself. With `AUTH_TRANSPORT=socket` (the default in `.env.example`) the header is
trusted only on requests that arrive through the Unix socket `run/stal.sock`: the socket is
mode 0600 and owned by root, so only root (which `tailscaled` runs as) can connect, and the
socket listener adds a per-process secret the app checks. On the TCP port the app then answers
only `/api/health` and static files. Residual risk: a process running as root on the host can still connect;
at that point it could read the database anyway.

Static files (the built JavaScript, CSS, icons) are served without the identity check. They
contain no data.

## Deploy

CI (GitHub Actions) runs lint, typecheck and tests on every change, and on `main` builds the
arm64 image and publishes `ghcr.io/<owner>/<repo>:sha-<commit>`. The server only pulls and
runs images.

One-time setup on the server:

1. Clone the repository and `docker login ghcr.io` (a token with `read:packages`).
2. `./scripts/setup-env.sh`: writes `.env.production` (mode 600) with `PUBLIC_URL`,
   `OWNER_LOGIN`, `AUTH_TRANSPORT=socket` and a generated VAPID key pair.
3. `./scripts/deploy.sh --wait`
4. Point Tailscale Serve at the socket (pick any free HTTPS port):

   ```sh
   sudo tailscale serve --bg --https=8449 unix:$PWD/run/stal.sock
   ```

   `PUBLIC_URL` must be the resulting `https://<machine>.<tailnet>.ts.net:8449`.
5. On the iPhone: open that URL in Safari, Share, Add to Home Screen. Turn on rest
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
