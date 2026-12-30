-- BlackBaron Hold'em — Phase 1 initial schema
-- ============================================================================
-- Architecture: static GitHub Pages client + Supabase as the authoritative
-- backend. The browser is never trusted with money, dealing, or settlement.
--
-- Security model in one paragraph:
--   * Row Level Security (RLS) is enabled on every table below.
--   * Clients (anon / authenticated roles, i.e. anyone holding the public
--     anon key) get SELECT only, and only where a policy says so.
--   * There are NO client INSERT/UPDATE/DELETE policies anywhere, so the
--     browser cannot write balances, seats, hands, or hole cards directly.
--   * All writes go through SECURITY DEFINER RPC functions (bottom of this
--     file) or through the `game-action` Edge Function using the service
--     role key, which bypasses RLS and must never ship to the browser.
--   * Hole cards and the undealt deck live in tables with RLS enabled and
--     zero policies: no client role can read them at all. The Edge Function
--     is responsible for revealing each player only their own cards.
--
-- Money units: whole dollars in bigint columns (no cents, no floats).
-- Stock prices are numeric(14,2) because they are quoted prices, not balances.
-- ============================================================================

create extension if not exists pgcrypto;  -- gen_random_uuid(), digest()

-- ----------------------------------------------------------------------------
-- Helpers
-- ----------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- Identity: profiles + accounts
-- ----------------------------------------------------------------------------
-- profiles: who the player is. id is the Supabase Auth user id (auth.uid()).
-- name is unique case-insensitively; tag is the unique 3-character table
-- nameplate (e.g. WOT) and is globally unique so a tag identifies one player.
-- player_code_hash: SHA-256 hex of the player's restore code. The raw code
-- is shown to the player once at claim time and never stored.
-- profile jsonb: cosmetic state (costume, avatar, title, ...).
-- stats jsonb:   lifetime counters (hands played/won, biggest pot, ...).

create table public.profiles (
  id               uuid primary key,
  name             text not null check (char_length(btrim(name)) between 2 and 24),
  tag              text not null check (tag ~ '^[A-Z0-9]{3}$'),
  profile          jsonb not null default '{}'::jsonb,
  stats            jsonb not null default '{}'::jsonb,
  player_code_hash text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create unique index profiles_name_unique on public.profiles (lower(name));
create unique index profiles_tag_unique  on public.profiles (tag);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- accounts: the money. One row per profile.
-- cash / bank: spendable / stored balances. entertainment: non-transferable
-- overflow winnings (see credit_house_money). daily_earned + daily_earned_on
-- implement the $2,000/day earning cap: earnings beyond the cap overflow
-- into entertainment instead of cash.

create table public.accounts (
  profile_id      uuid primary key references public.profiles (id) on delete cascade,
  cash            bigint not null default 2500 check (cash >= 0),
  bank            bigint not null default 0    check (bank >= 0),
  entertainment   bigint not null default 0    check (entertainment >= 0),
  daily_earned    bigint not null default 0    check (daily_earned >= 0),
  daily_earned_on date   not null default current_date,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create trigger accounts_set_updated_at
  before update on public.accounts
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Ledger: append-only audit trail for every balance change.
-- amount is signed (+ credit / - debit); balance_after snapshots the affected
-- balance so any account can be reconstructed and audited. Rows are written
-- only by RPCs / the Edge Function, in the same transaction as the balance
-- change they describe.
-- ----------------------------------------------------------------------------

create table public.ledger (
  id              uuid primary key default gen_random_uuid(),
  profile_id      uuid not null references public.profiles (id) on delete cascade,
  kind            text not null,  -- claim_grant, house_credit, transfer_in/out, bet, payout, loan, ...
  balance_type    text not null check (balance_type in ('cash', 'bank', 'entertainment')),
  amount          bigint not null check (amount <> 0),
  balance_after   bigint not null check (balance_after >= 0),
  counterparty_id uuid references public.profiles (id) on delete set null,
  reference_type  text,           -- e.g. 'hand', 'loan', 'tournament', 'scratch'
  reference_id    text,           -- id of the thing that caused this entry
  metadata        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

create index ledger_profile_created_idx
  on public.ledger (profile_id, created_at desc);

-- ----------------------------------------------------------------------------
-- Rooms, seats, hands
-- ----------------------------------------------------------------------------

create table public.rooms (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  name        text not null,
  game_type   text not null default 'holdem' check (game_type in ('holdem')),
  max_seats   int  not null default 5 check (max_seats between 2 and 9),
  status      text not null default 'open' check (status in ('open', 'closed', 'maintenance')),
  settings    jsonb not null default '{}'::jsonb,  -- blinds, buy-in range, turn timer, ...
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger rooms_set_updated_at
  before update on public.rooms
  for each row execute function public.set_updated_at();

-- One row per seat per room. profile_id null = empty seat. stack is chips at
-- the table, moved out of accounts.cash by the server when sitting down.
create table public.tables_seats (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid not null references public.rooms (id) on delete cascade,
  seat_no      int  not null check (seat_no between 0 and 8),
  profile_id   uuid references public.profiles (id) on delete set null,
  status       text not null default 'empty'
               check (status in ('empty', 'seated', 'sitting_out', 'disconnected')),
  stack        bigint not null default 0 check (stack >= 0),
  joined_at    timestamptz,
  last_seen_at timestamptz,
  unique (room_id, seat_no)
);

-- A player may hold at most one seat per room.
create unique index tables_seats_one_seat_per_player
  on public.tables_seats (room_id, profile_id)
  where profile_id is not null;

-- A hand of poker. deck is SERVER-ONLY (see RLS below): it contains the
-- undealt cards in order, so any client read would compromise the game.
-- board is public once dealt, but the row as a whole stays server-only in
-- Phase 1; the Edge Function / a future public view projects safe fields.
create table public.hands (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid not null references public.rooms (id) on delete cascade,
  hand_no      bigint not null,
  status       text not null default 'dealing'
               check (status in ('dealing', 'betting', 'showdown', 'settled', 'aborted')),
  street       text check (street in ('preflop', 'flop', 'turn', 'river', 'showdown')),
  deck         jsonb not null default '[]'::jsonb,  -- SERVER-ONLY. Never expose.
  board        jsonb not null default '[]'::jsonb,  -- community cards, e.g. ["As","Kd","7c"]
  pot          bigint not null default 0 check (pot >= 0),
  current_bet  bigint not null default 0 check (current_bet >= 0),
  dealer_seat  int,
  actor_seat   int,                                  -- seat whose turn it is
  result       jsonb,                                -- winners, payouts, shown cards
  started_at   timestamptz not null default now(),
  ended_at     timestamptz,
  unique (room_id, hand_no)
);

create index hands_room_started_idx on public.hands (room_id, started_at desc);

-- Per-player state within a hand. hole_cards is SERVER-ONLY: no client role
-- can read this table. The Edge Function returns each player only their own
-- two cards, and reveals others only at showdown via hands.result.
create table public.hand_players (
  hand_id     uuid not null references public.hands (id) on delete cascade,
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  seat_no     int  not null,
  hole_cards  jsonb not null default '[]'::jsonb,  -- SERVER-ONLY. Never expose to others.
  stack_start bigint not null default 0 check (stack_start >= 0),
  committed   bigint not null default 0 check (committed >= 0),  -- total put in this hand
  folded      boolean not null default false,
  all_in      boolean not null default false,
  payout      bigint not null default 0 check (payout >= 0),
  primary key (hand_id, profile_id)
);

-- Append-only action log for a hand (fold/check/call/raise/...). Also
-- server-only in Phase 1; a redacted public feed can be projected later.
create table public.hand_actions (
  id          uuid primary key default gen_random_uuid(),
  hand_id     uuid not null references public.hands (id) on delete cascade,
  profile_id  uuid references public.profiles (id) on delete set null,
  seat_no     int,
  sequence    int  not null,             -- order within the hand, starting at 1
  street      text,
  action      text not null,             -- fold, check, call, bet, raise, all_in, blind, timeout
  amount      bigint not null default 0 check (amount >= 0),
  created_at  timestamptz not null default now(),
  unique (hand_id, sequence)
);

-- ----------------------------------------------------------------------------
-- Loans (player-to-player and house loans)
-- lender_id null = house loan. Fee and garnish terms are snapshotted on the
-- row at origination so later rule changes don't rewrite existing loans.
-- ----------------------------------------------------------------------------

create table public.loans (
  id            uuid primary key default gen_random_uuid(),
  borrower_id   uuid not null references public.profiles (id) on delete cascade,
  lender_id     uuid references public.profiles (id) on delete set null,
  principal     bigint not null check (principal > 0),
  fee           bigint not null default 0 check (fee >= 0),
  amount_due    bigint not null check (amount_due >= 0),
  amount_repaid bigint not null default 0 check (amount_repaid >= 0),
  garnish_rate  numeric(5,4) not null default 0.20 check (garnish_rate between 0 and 1),
  status        text not null default 'active'
                check (status in ('pending', 'active', 'repaid', 'defaulted', 'cancelled')),
  created_at    timestamptz not null default now(),
  due_at        timestamptz,
  settled_at    timestamptz,
  check (borrower_id <> lender_id)
);

create index loans_borrower_idx on public.loans (borrower_id, status);

-- ----------------------------------------------------------------------------
-- BlackBaron Exchange: stock prices (public) + holdings (own rows only)
-- Prices are written by a server-side job / Edge Function, never by clients.
-- ----------------------------------------------------------------------------

create table public.stock_prices (
  symbol         text primary key check (symbol ~ '^[A-Z]{1,8}$'),
  name           text not null,
  price          numeric(14,2) not null check (price > 0),
  previous_price numeric(14,2) check (previous_price > 0),
  updated_at     timestamptz not null default now()
);

create trigger stock_prices_set_updated_at
  before update on public.stock_prices
  for each row execute function public.set_updated_at();

create table public.stock_holdings (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  symbol     text not null references public.stock_prices (symbol) on delete cascade,
  shares     numeric(18,4) not null default 0 check (shares >= 0),
  avg_cost   numeric(14,2) not null default 0 check (avg_cost >= 0),
  updated_at timestamptz not null default now(),
  primary key (profile_id, symbol)
);

create trigger stock_holdings_set_updated_at
  before update on public.stock_holdings
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Poker tokens / achievements unlocked per player
-- ----------------------------------------------------------------------------

create table public.tokens_unlocked (
  profile_id     uuid not null references public.profiles (id) on delete cascade,
  token_id       text not null,
  reward_claimed boolean not null default false,
  unlocked_at    timestamptz not null default now(),
  primary key (profile_id, token_id)
);

-- ----------------------------------------------------------------------------
-- Tournaments + entries
-- ----------------------------------------------------------------------------

create table public.tournaments (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  status      text not null default 'scheduled'
              check (status in ('scheduled', 'registering', 'running', 'finished', 'cancelled')),
  buy_in      bigint not null default 0 check (buy_in >= 0),
  prize_pool  bigint not null default 0 check (prize_pool >= 0),
  settings    jsonb not null default '{}'::jsonb,  -- structure, payout table, max entries
  starts_at   timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger tournaments_set_updated_at
  before update on public.tournaments
  for each row execute function public.set_updated_at();

create table public.tournament_entries (
  tournament_id   uuid not null references public.tournaments (id) on delete cascade,
  profile_id      uuid not null references public.profiles (id) on delete cascade,
  entry_fee       bigint not null default 0 check (entry_fee >= 0),
  status          text not null default 'registered'
                  check (status in ('registered', 'playing', 'eliminated', 'finished', 'withdrawn')),
  finishing_place int check (finishing_place > 0),
  prize           bigint not null default 0 check (prize >= 0),
  created_at      timestamptz not null default now(),
  primary key (tournament_id, profile_id)
);

-- ----------------------------------------------------------------------------
-- Friendships + chat
-- One row per pair, stored as (requester, addressee). The unique index on
-- the unordered pair prevents A->B and B->A duplicate rows.
-- ----------------------------------------------------------------------------

create table public.friendships (
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status       text not null default 'pending'
               check (status in ('pending', 'accepted', 'blocked')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);

create unique index friendships_unordered_pair_unique
  on public.friendships (least(requester_id, addressee_id),
                         greatest(requester_id, addressee_id));

create trigger friendships_set_updated_at
  before update on public.friendships
  for each row execute function public.set_updated_at();

-- room_id null = global/lobby chat. Writes go through the Edge Function
-- (rate limiting, moderation) — no direct client INSERT policy.
create table public.chat_messages (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid references public.rooms (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);

create index chat_messages_room_created_idx
  on public.chat_messages (room_id, created_at desc);

-- ----------------------------------------------------------------------------
-- Leaderboard view: the ONLY public window into profiles/accounts.
-- security_invoker = false means the view reads with its owner's rights, so
-- anon can see the leaderboard even though the base tables are own-row-only.
-- That is safe ONLY because the column list is fixed and contains nothing
-- sensitive: no player_code_hash, no profile jsonb, no daily-cap internals.
-- Do not add columns here without re-checking that reasoning.
-- ----------------------------------------------------------------------------

create view public.leaderboard
with (security_invoker = false) as
select
  p.name,
  p.tag,
  a.cash,
  a.bank,
  (a.cash + a.bank) as net_worth,
  a.entertainment,
  p.stats,
  p.created_at as joined_at
from public.profiles p
join public.accounts a on a.profile_id = p.id;

-- ============================================================================
-- Row Level Security
-- ============================================================================
-- Pattern: RLS on everywhere; SELECT policies only where safe; no write
-- policies at all. With RLS enabled and no policy for an operation, that
-- operation is denied for anon/authenticated. The service role bypasses RLS.

alter table public.profiles           enable row level security;
alter table public.accounts           enable row level security;
alter table public.ledger             enable row level security;
alter table public.rooms              enable row level security;
alter table public.tables_seats       enable row level security;
alter table public.hands              enable row level security;  -- no policies: server-only
alter table public.hand_players       enable row level security;  -- no policies: hole cards
alter table public.hand_actions       enable row level security;  -- no policies: server-only
alter table public.loans              enable row level security;
alter table public.stock_prices       enable row level security;
alter table public.stock_holdings     enable row level security;
alter table public.tokens_unlocked    enable row level security;
alter table public.tournaments        enable row level security;
alter table public.tournament_entries enable row level security;
alter table public.friendships        enable row level security;
alter table public.chat_messages      enable row level security;

-- Own-row reads.
create policy profiles_select_own on public.profiles
  for select to authenticated using (auth.uid() = id);

create policy accounts_select_own on public.accounts
  for select to authenticated using (auth.uid() = profile_id);

create policy ledger_select_own on public.ledger
  for select to authenticated using (auth.uid() = profile_id);

create policy loans_select_party on public.loans
  for select to authenticated
  using (auth.uid() = borrower_id or auth.uid() = lender_id);

create policy stock_holdings_select_own on public.stock_holdings
  for select to authenticated using (auth.uid() = profile_id);

create policy tokens_unlocked_select_own on public.tokens_unlocked
  for select to authenticated using (auth.uid() = profile_id);

create policy friendships_select_party on public.friendships
  for select to authenticated
  using (auth.uid() = requester_id or auth.uid() = addressee_id);

-- Public / lobby-safe reads.
create policy rooms_select_public on public.rooms
  for select to anon, authenticated using (true);

create policy stock_prices_select_public on public.stock_prices
  for select to anon, authenticated using (true);

create policy tournaments_select_public on public.tournaments
  for select to anon, authenticated using (true);

-- Signed-in lobby reads: who is seated where, tournament standings, chat.
-- (Seat stacks are table-visible information in poker; hole cards are not
-- here — they live in hand_players, which has no policies at all.)
create policy tables_seats_select_authenticated on public.tables_seats
  for select to authenticated using (true);

create policy tournament_entries_select_authenticated on public.tournament_entries
  for select to authenticated using (true);

create policy chat_messages_select_authenticated on public.chat_messages
  for select to authenticated using (true);

-- Belt and braces: strip default table privileges from client roles, then
-- grant back SELECT only where a policy above intends it. RLS still applies
-- on top of these grants. No INSERT/UPDATE/DELETE grants = no client writes
-- to money or hands even if a policy is added by mistake later.
revoke all on all tables in schema public from anon, authenticated;

grant select on public.profiles           to authenticated;
grant select on public.accounts           to authenticated;
grant select on public.ledger             to authenticated;
grant select on public.rooms              to anon, authenticated;
grant select on public.tables_seats       to authenticated;
grant select on public.loans              to authenticated;
grant select on public.stock_prices       to anon, authenticated;
grant select on public.stock_holdings     to authenticated;
grant select on public.tokens_unlocked    to authenticated;
grant select on public.tournaments        to anon, authenticated;
grant select on public.tournament_entries to authenticated;
grant select on public.friendships        to authenticated;
grant select on public.chat_messages      to authenticated;
grant select on public.leaderboard        to anon, authenticated;
-- Deliberately NOT granted to client roles: hands, hand_players, hand_actions.

-- ============================================================================
-- RPC functions (SECURITY DEFINER)
-- ============================================================================
-- SECURITY DEFINER = runs with the function owner's rights, bypassing RLS.
-- That makes each function a trust boundary: validate inputs, derive the
-- caller from auth.uid() (never trust a client-supplied "who am I"), lock
-- rows before moving money, and write ledger entries in the same transaction.
-- search_path is pinned so a caller cannot shadow public tables/functions.

-- ----------------------------------------------------------------------------
-- claim_account: create the caller's profile + account with starting cash.
-- Called once after Supabase Auth sign-in (anonymous or email). Returns the
-- profile, balances, and the one-time player restore code (only its hash is
-- stored). Raises if the caller already claimed, or name/tag is taken.
-- ----------------------------------------------------------------------------
create or replace function public.claim_account(p_name text, p_tag text)
returns jsonb
language plpgsql
security definer
-- extensions: where Supabase installs pgcrypto (digest()); harmless if absent.
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_name  text := btrim(coalesce(p_name, ''));
  v_tag   text := upper(btrim(coalesce(p_tag, '')));
  v_code  text;
  v_cash  constant bigint := 2500;  -- starting bankroll
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if char_length(v_name) not between 2 and 24 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if v_tag !~ '^[A-Z0-9]{3}$' then
    raise exception 'invalid_tag' using errcode = '22023';
  end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'already_claimed' using errcode = '23505';
  end if;

  -- Human-typeable restore code, e.g. BB-3F9A-77C1-0D2E. Shown once.
  v_code := 'BB-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
          || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
          || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4));

  begin
    insert into public.profiles (id, name, tag, player_code_hash)
    values (v_uid, v_name, v_tag,
            encode(digest(v_code, 'sha256'), 'hex'));
  exception when unique_violation then
    raise exception 'name_or_tag_taken' using errcode = '23505';
  end;

  insert into public.accounts (profile_id, cash) values (v_uid, v_cash);

  insert into public.ledger (profile_id, kind, balance_type, amount, balance_after)
  values (v_uid, 'claim_grant', 'cash', v_cash, v_cash);

  return jsonb_build_object(
    'profile_id', v_uid,
    'name', v_name,
    'tag', v_tag,
    'cash', v_cash,
    'bank', 0,
    'entertainment', 0,
    'player_code', v_code  -- one-time display; only the hash is stored
  );
end;
$$;

comment on function public.claim_account(text, text) is
  'Create caller profile+account (auth.uid()), $2,500 starting cash, returns one-time player restore code.';

-- ----------------------------------------------------------------------------
-- credit_house_money: house pays a player (scratch prize, dividend, token
-- reward, tournament prize, ...). SERVER-ONLY: execute is granted to
-- service_role alone, because a client-callable "give me money" function
-- would be an infinite-money button. The Edge Function decides the amount;
-- this function enforces the daily earning cap:
--   first $2,000 earned per day -> cash; anything beyond -> entertainment
--   (non-transferable). The cap resets on date change (server date).
-- Returns the split so the client can show "+$X cash, +$Y entertainment".
-- ----------------------------------------------------------------------------
create or replace function public.credit_house_money(
  p_profile_id uuid,
  p_amount     bigint,
  p_reason     text default 'house_credit'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cap    constant bigint := 2000;  -- daily earning cap into cash
  v_acct   public.accounts%rowtype;
  v_room   bigint;
  v_to_cash bigint;
  v_to_ent  bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;

  select * into v_acct
  from public.accounts
  where profile_id = p_profile_id
  for update;

  if not found then
    raise exception 'account_not_found' using errcode = 'P0002';
  end if;

  -- New day: reset the cap counter before applying this credit.
  if v_acct.daily_earned_on <> current_date then
    v_acct.daily_earned := 0;
    v_acct.daily_earned_on := current_date;
  end if;

  v_room    := greatest(v_cap - v_acct.daily_earned, 0);
  v_to_cash := least(p_amount, v_room);
  v_to_ent  := p_amount - v_to_cash;

  update public.accounts
  set cash            = cash + v_to_cash,
      entertainment   = entertainment + v_to_ent,
      daily_earned    = v_acct.daily_earned + v_to_cash,
      daily_earned_on = v_acct.daily_earned_on
  where profile_id = p_profile_id
  returning * into v_acct;

  if v_to_cash > 0 then
    insert into public.ledger (profile_id, kind, balance_type, amount, balance_after, metadata)
    values (p_profile_id, coalesce(nullif(btrim(p_reason), ''), 'house_credit'),
            'cash', v_to_cash, v_acct.cash,
            jsonb_build_object('daily_cap', v_cap, 'overflow', v_to_ent));
  end if;

  if v_to_ent > 0 then
    insert into public.ledger (profile_id, kind, balance_type, amount, balance_after, metadata)
    values (p_profile_id, coalesce(nullif(btrim(p_reason), ''), 'house_credit') || '_overflow',
            'entertainment', v_to_ent, v_acct.entertainment,
            jsonb_build_object('daily_cap', v_cap, 'overflow', v_to_ent));
  end if;

  return jsonb_build_object(
    'profile_id', p_profile_id,
    'credited', p_amount,
    'to_cash', v_to_cash,
    'to_entertainment', v_to_ent,
    'cash', v_acct.cash,
    'bank', v_acct.bank,
    'entertainment', v_acct.entertainment,
    'daily_earned', v_acct.daily_earned,
    'daily_cap', v_cap
  );
end;
$$;

comment on function public.credit_house_money(uuid, bigint, text) is
  'SERVER-ONLY house credit. First $2,000/day to cash, overflow to entertainment. Execute granted to service_role only.';

-- ----------------------------------------------------------------------------
-- transfer_money: send cash from the caller to another player.
-- Caller is auth.uid() (never a parameter). Entertainment is non-transferable
-- and cannot be sent; bank funds must be withdrawn to cash first (future RPC).
-- Both account rows are locked in profile_id order to avoid deadlocks when
-- two players send to each other simultaneously. Ledger entries on both sides.
-- ----------------------------------------------------------------------------
create or replace function public.transfer_money(p_to_profile_id uuid, p_amount bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_from uuid := auth.uid();
  v_from_acct public.accounts%rowtype;
  v_to_acct   public.accounts%rowtype;
begin
  if v_from is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if p_to_profile_id is null or p_to_profile_id = v_from then
    raise exception 'invalid_recipient' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_to_profile_id) then
    raise exception 'recipient_not_found' using errcode = 'P0002';
  end if;

  -- Lock both rows in a deterministic order (deadlock avoidance).
  perform 1 from public.accounts
  where profile_id in (v_from, p_to_profile_id)
  order by profile_id
  for update;

  select * into v_from_acct from public.accounts where profile_id = v_from;
  select * into v_to_acct   from public.accounts where profile_id = p_to_profile_id;

  if v_from_acct.profile_id is null then
    raise exception 'account_not_found' using errcode = 'P0002';
  end if;
  if v_from_acct.cash < p_amount then
    raise exception 'insufficient_funds' using errcode = '23514';
  end if;

  update public.accounts set cash = cash - p_amount
  where profile_id = v_from
  returning * into v_from_acct;

  update public.accounts set cash = cash + p_amount
  where profile_id = p_to_profile_id
  returning * into v_to_acct;

  insert into public.ledger (profile_id, kind, balance_type, amount, balance_after, counterparty_id)
  values (v_from, 'transfer_out', 'cash', -p_amount, v_from_acct.cash, p_to_profile_id),
         (p_to_profile_id, 'transfer_in', 'cash', p_amount, v_to_acct.cash, v_from);

  return jsonb_build_object(
    'from_profile_id', v_from,
    'to_profile_id', p_to_profile_id,
    'amount', p_amount,
    'cash', v_from_acct.cash,
    'bank', v_from_acct.bank,
    'entertainment', v_from_acct.entertainment
  );
end;
$$;

comment on function public.transfer_money(uuid, bigint) is
  'Send cash from auth.uid() to another player. Entertainment is non-transferable. Ledger entries on both sides.';

-- ----------------------------------------------------------------------------
-- place_bet: PHASE 1 STUB — guarded, moves no money.
-- Design for the real implementation (Phase 2, driven by the Edge Function
-- game loop, not directly by clients):
--   1. Lock the hand row; verify status = 'betting' and actor_seat is caller.
--   2. Validate action/amount against street, current_bet, min-raise, stack.
--   3. Debit tables_seats.stack, update hand_players.committed + hands.pot.
--   4. Append hand_actions with next sequence; advance actor_seat / street.
--   5. Ledger entry kind='bet' referencing the hand.
-- Until then it validates the request shape and raises feature_not_supported
-- so no client can believe a bet was placed when nothing happened.
-- ----------------------------------------------------------------------------
create or replace function public.place_bet(
  p_hand_id uuid,
  p_action  text,
  p_amount  bigint default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_hand_id is null
     or lower(coalesce(p_action, '')) not in ('fold', 'check', 'call', 'bet', 'raise', 'all_in')
     or coalesce(p_amount, -1) < 0 then
    raise exception 'invalid_bet' using errcode = '22023';
  end if;

  raise exception 'place_bet_not_implemented_phase1'
    using errcode = '0A000',  -- feature_not_supported
          hint = 'Betting is stubbed in Phase 1; see game-action Edge Function roadmap.';
end;
$$;

comment on function public.place_bet(uuid, text, bigint) is
  'PHASE 1 STUB: validates shape, then raises feature_not_supported. No money moves.';

-- ----------------------------------------------------------------------------
-- settle_hand: PHASE 1 STUB — server-only, guarded, moves no money.
-- Design for the real implementation (Phase 2, called by the Edge Function
-- after showdown / last-player-standing):
--   1. Lock hand + hand_players + seats; verify status in (showdown, betting).
--   2. Evaluate hands (server-side evaluator), build side pots from
--      hand_players.committed, split ties, odd chip to earliest seat.
--   3. Credit winners'' stacks, apply loan garnishment + daily-cap rules to
--      net winnings, write ledger kind=''payout'' per winner.
--   4. Record hands.result (winners, shown cards), status=''settled''.
--   5. Idempotent: settling an already-settled hand returns its result
--      without paying twice.
-- ----------------------------------------------------------------------------
create or replace function public.settle_hand(p_hand_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_hand_id is null then
    raise exception 'invalid_hand' using errcode = '22023';
  end if;
  if not exists (select 1 from public.hands where id = p_hand_id) then
    raise exception 'hand_not_found' using errcode = 'P0002';
  end if;

  raise exception 'settle_hand_not_implemented_phase1'
    using errcode = '0A000',  -- feature_not_supported
          hint = 'Settlement is stubbed in Phase 1; see game-action Edge Function roadmap.';
end;
$$;

comment on function public.settle_hand(uuid) is
  'PHASE 1 STUB (server-only): validates hand exists, then raises feature_not_supported. No money moves.';

-- ----------------------------------------------------------------------------
-- Function execute grants: default PUBLIC execute is revoked first.
--   claim_account / transfer_money / place_bet -> signed-in players
--   credit_house_money / settle_hand           -> service_role only
-- ----------------------------------------------------------------------------
revoke execute on function public.claim_account(text, text)        from public;
revoke execute on function public.credit_house_money(uuid, bigint, text) from public;
revoke execute on function public.transfer_money(uuid, bigint)     from public;
revoke execute on function public.place_bet(uuid, text, bigint)    from public;
revoke execute on function public.settle_hand(uuid)                from public;

grant execute on function public.claim_account(text, text)    to authenticated;
grant execute on function public.transfer_money(uuid, bigint) to authenticated;
grant execute on function public.place_bet(uuid, text, bigint) to authenticated;
grant execute on function public.credit_house_money(uuid, bigint, text) to service_role;
grant execute on function public.settle_hand(uuid)            to service_role;
