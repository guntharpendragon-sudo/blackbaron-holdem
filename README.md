# BlackBaron Hold'em

Arcade Texas Hold'em in the browser: one 5-handed table plus dealer, an
in-game economy (cash / bank / entertainment winnings, a $2,000/day earning
cap, scratch tickets, player loans, the BlackBaron Exchange, poker tokens,
tournaments), friends, rooms, and chat.

Repository: `guntharpendragon-sudo/blackbaron-holdem` (public).

## Architecture

Static front end, authoritative backend. The browser renders and animates;
it is never trusted with money, dealing, or settlement.

```
┌─────────────────────────────┐        ┌──────────────────────────────────┐
│ GitHub Pages (static)       │        │ Supabase                         │
│  index.html, css/, js/      │ HTTPS  │  Postgres + Row Level Security   │
│  assets/, config.js         ├───────►│  Auth (player identity / JWT)    │
│                             │        │  RPC functions (money movement)  │
└─────────────────────────────┘        │  Edge Function: game-action      │
        ▲                              │    (service role, server-only)   │
        │ push to main                 └──────────────────────────────────┘
┌─────────────────────────────┐
│ GitHub Actions              │
│  .github/workflows/pages.yml│
└─────────────────────────────┘
```

| Piece | Where | Role |
| --- | --- | --- |
| Static client | repo root (`index.html`, `css/`, `js/`, `assets/`) | UI, animation, sound. Holds no secrets. |
| Client config | `config.js` (from `config.example.js`) | Supabase URL + public anon key. |
| Database schema | `supabase/migrations/0001_init.sql` | Tables, RLS policies, leaderboard view, money RPCs. |
| Game actions API | `supabase/functions/game-action/index.ts` | JWT-verified Edge Function for sit / act / scratch / loan. |
| Deploy | `.github/workflows/pages.yml` | Publishes the repo root to GitHub Pages on push to `main`. |

## Run locally

No build step and no dependencies. From the repository root:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. (Opening `index.html` as a `file://` URL
also mostly works, but a local server matches how GitHub Pages serves it.)

Without a `config.js` (or with empty values) the client runs offline with no
backend connection. To connect it to Supabase, follow the setup below, then:

```bash
cp config.example.js config.js
# edit config.js: fill in supabaseUrl and supabaseAnonKey
```

## GitHub Pages setup (one time)

1. Push this repository to GitHub (`main` branch).
2. On GitHub: **Settings → Pages → Build and deployment → Source:
   “GitHub Actions.”**
3. Push to `main` (or run the **Deploy GitHub Pages** workflow manually from
   the Actions tab). The workflow uploads the repository root as the site
   artifact and deploys it.
4. The site appears at the URL shown in Settings → Pages
   (`https://guntharpendragon-sudo.github.io/blackbaron-holdem/`).

Every later push to `main` redeploys automatically. Note the whole repo root
is published, including `supabase/` — that is fine because the repo is public
and contains no secrets (see Security model), but never commit a secret
expecting Pages not to serve it.

## Supabase setup (one time)

### 1. Create the project

At [supabase.com](https://supabase.com), create a new project and note its
**Project URL** and **anon key** under **Project Settings → API**. Enable the
sign-in method the client uses under **Authentication → Providers**
(anonymous sign-ins and/or email).

### 2. Apply the migration

Option A — SQL Editor (no tooling): open **SQL Editor** in the dashboard,
paste the contents of `supabase/migrations/0001_init.sql`, run it, then do
the same with `supabase/migrations/0002_progress.sql` (cloud progress
save/load + player-code restore; idempotent, safe to re-run).

Option B — Supabase CLI:

```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

This creates all tables, enables Row Level Security, installs the
leaderboard view, and defines the RPC functions.

### 3. Deploy the Edge Function

```bash
supabase functions deploy game-action
```

No manual secret setup is needed: the platform injects `SUPABASE_URL`,
`SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` into the function
environment automatically. The function reads the service role key from the
environment only — it must never appear in this repo or in the browser.

### 4. Configure the client

```bash
cp config.example.js config.js
```

Fill in `supabaseUrl` and `supabaseAnonKey` from step 1. The anon key is
public by design (see below), so committing `config.js` is expected — GitHub
Pages needs it in the repo to serve a connected site.

### 5. Smoke test

- Load the site, sign in, and claim a name + 3-letter tag. You should start
  with $2,500 cash and be shown a one-time player restore code.
- In the dashboard **Table Editor**, confirm rows appeared in `profiles`,
  `accounts`, and `ledger` (a `claim_grant` entry).
- Query the `leaderboard` view — your name/tag/balances should be visible
  without signing in.
- Call the Edge Function with a valid session token and
  `{"action": "sit", "payload": {}}` — Phase 1 correctly answers
  `501 not_implemented_phase1`. Without a token it answers `401`.

## Phase 2: cloud progress (live)

- Client loads the Supabase JS client from CDN, signs in **anonymously**
  (enable it: Authentication → Providers → Anonymous), and syncs progress
  through RPCs in `0002_progress.sql`: `claim_account`, `get_my_progress`,
  `save_progress`, `mint_player_code`, `restore_with_code`.
- Balances, stats, profile/wardrobe, tokens, scratch state, circuit points,
  holdings, loans ledger and local ledger persist server-side and follow the
  player across devices. A **player code** (Bank → Player code) rebinds the
  account to a new browser/device; codes rotate on every restore/mint and
  only their SHA-256 hash is stored.
- Offline or with anonymous sign-ins disabled, the game falls back to
  localStorage solo play automatically; the home screen shows which mode
  is active. Existing local progress migrates up on first cloud claim.
- Honest limit: solo-vs-CPU results are client-simulated, so saved balances
  are sanity-bounded but not cheat-proof against editing your own save.
  Authoritative settlement (multiplayer pots) is the next phase, via the
  `game-action` Edge Function.

## Security model

- **The anon key is not a secret.** It ships to every browser and only
  identifies the project. Protection comes from Row Level Security, not from
  hiding the key.
- **RLS on every table, SELECT-only for clients.** There are no client
  INSERT/UPDATE/DELETE policies (and no such grants), so the browser cannot
  write balances, seats, hands, or cards directly — even with a modified
  client.
- **Public reads are narrow and deliberate:** the `leaderboard` view (fixed,
  safe columns only), `stock_prices`, `rooms`, and `tournaments`. Own-row
  reads cover profile, account, ledger, holdings, tokens, loans, and
  friendships. Seat occupancy, tournament entries, and chat are readable by
  signed-in players.
- **Hole cards and the undealt deck are server-only.** `hands`,
  `hand_players`, and `hand_actions` have RLS enabled with zero policies and
  no client grants. Only the service role can read them; the Edge Function
  reveals each player only their own cards.
- **Money moves only through `SECURITY DEFINER` RPCs or the Edge Function.**
  Each RPC derives the caller from `auth.uid()` (never a client-supplied
  id), locks rows before moving money, and writes append-only `ledger`
  entries in the same transaction as the balance change.
- **House money is server-only.** `credit_house_money` (scratch prizes,
  dividends, rewards) is executable by `service_role` alone — a
  client-callable version would be an infinite-money button. It enforces the
  $2,000/day earning cap, overflowing excess into non-transferable
  entertainment winnings.
- **The service role key never leaves the server.** It bypasses RLS
  entirely. It lives only in the Edge Function environment; it is not in
  `config.js`, not in this repo, and not returned by any function.
- **Restore codes are hashed.** `claim_account` returns the player code
  once and stores only its SHA-256 hash (`player_code_hash`), which is never
  exposed by any policy or view.

## Phase 1: what works vs. what is stubbed

Implemented in this phase:

- Static hosting pipeline: local server + GitHub Pages deploy on push.
- Full database schema: profiles/accounts, ledger, rooms, seats, hands,
  hand players/actions, loans, stock prices/holdings, tokens, tournaments
  and entries, friendships, chat — with RLS and the leaderboard view.
- `claim_account` RPC: name + unique tag, $2,500 starting cash, one-time
  restore code, ledger entry.
- `credit_house_money` RPC (server-only): daily $2,000 cap with
  entertainment overflow, ledger entries.
- `transfer_money` RPC: player-to-player cash sends with balance checks,
  deadlock-safe row locking, and two-sided ledger entries.
- `game-action` Edge Function shell: CORS, JWT verification, action routing
  (`sit`, `act`, `scratch`, `loan`), consistent error envelope.

Stubbed (deliberately inert — they validate, then refuse):

- `place_bet` and `settle_hand` RPCs raise `feature_not_supported`
  (`0A000`). No bet is ever silently accepted and no money moves.
- All four `game-action` actions return `501 not_implemented_phase1`.
  Authoritative dealing, betting rounds, showdown/settlement, scratch
  rolls/cooldowns, and loan origination therefore do **not** run on the
  server yet; anything the client shows for those in Phase 1 is local/demo
  behaviour, not settled state.
- Stock price updates, token awards, tournament running, chat posting, and
  friend requests have schema + read policies but no write path yet.

## Roadmap

- **Phase 2 — authoritative game loop:** implement `sit`/`act` in
  `game-action` (seat locking, buy-in/out, server-side shuffle/deal, turn
  enforcement, street progression), real `place_bet`/`settle_hand` with
  side pots and tie splits, per-player hole-card projection, realtime
  table updates (Supabase Realtime on safe projections only).
- **Phase 3 — economy systems:** scratch tickets with server cooldowns,
  loans with garnishment wired into settlement, BlackBaron Exchange trading
  + scheduled price ticks, token awards, Baron's dividend.
- **Phase 4 — social & events:** friend requests, chat posting with rate
  limits/moderation, tournament registration and running, seasons /
  Members' Circuit standings.
- **Hardening throughout:** idempotency keys on money RPCs, audit queries
  over `ledger`, abuse/rate limiting on the Edge Function, and migration
  discipline (every schema change a new numbered file in
  `supabase/migrations/`).
