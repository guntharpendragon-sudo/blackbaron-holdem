-- BlackBaron Hold'em — Phase 2: cloud progress save/load + player-code restore
-- ============================================================================
-- Idempotent: safe to run more than once in the SQL Editor.
--
-- What this adds on top of 0001:
--   * profiles.auth_uid — the Supabase Auth user currently bound to a profile.
--     profiles.id stays the permanent player id; auth_uid can be rebound by
--     restore_with_code(), which is how a player code moves an account to a
--     new device/browser (new anonymous auth user, same profile/progress).
--   * profiles.progress jsonb — full client progress snapshot (scratch timers,
--     circuit points, wardrobe, loans ledger, local ledger, stock prices...).
--   * get_my_progress()  — load profile + balances + progress for auth.uid().
--   * save_progress(jsonb) — persist a progress snapshot; also mirrors
--     balances into accounts, stats/profile into profiles, token unlocks into
--     tokens_unlocked and holdings into stock_holdings so the leaderboard and
--     future server features see real rows.
--   * mint_player_code() — rotate the restore code, return it once.
--   * restore_with_code(text) — bind caller's auth user to the profile that
--     owns the code, rotate the code, return fresh progress + new code.
--     Rate-limited per caller (10 failed attempts / hour).
--   * claim_account / transfer_money updated for auth_uid binding.
--   * stock_prices seeded with the 12 BlackBaron Exchange listings.
--
-- Trust note (honest): solo-vs-CPU play is client-simulated in Phase 2, so
-- save_progress accepts client-reported balances within sanity bounds. That
-- is fine for saving your own progress; it is NOT cheat-proof against a
-- player editing their own save. Authoritative money (multiplayer pots,
-- transfers between strangers) must move to the game-action Edge Function
-- before real stakes between players. transfer_money already only spends
-- the accounts.cash mirror, so cap abuse there if it matters.
-- ============================================================================

create extension if not exists pgcrypto;

alter table public.profiles add column if not exists auth_uid uuid;
alter table public.profiles add column if not exists progress jsonb not null default '{}'::jsonb;

update public.profiles set auth_uid = id where auth_uid is null;

create unique index if not exists profiles_auth_uid_unique
  on public.profiles (auth_uid) where auth_uid is not null;

-- Failed restore attempts, for rate limiting. Server-only (RLS, no policies).
create table if not exists public.restore_attempts (
  auth_uid   uuid primary key,
  failures   int not null default 0,
  window_start timestamptz not null default now()
);
alter table public.restore_attempts enable row level security;
revoke all on public.restore_attempts from anon, authenticated;

-- Seed the Exchange listings so stock_holdings FKs can be satisfied.
insert into public.stock_prices (symbol, name, price) values
  ('RRR','Baron Grand Casino',142), ('CDC','Midnight Felt Gaming',88),
  ('SLF','Velvet Rope Hotels',64),  ('VLT','Cigar Lounge Co',37),
  ('BDH','High-Roller Airlines',121),('PPP','Obsidian Motors',203),
  ('BWW','Baroness Reserve Spirits',56),('THT','Ivory Chip Atelier',29),
  ('GVB','Gilded Vault Bank',176),  ('OBX','Obsidian Security',94),
  ('NOIR','Noir Cabaret',41),       ('BYT','Baroness Yachts',158)
on conflict (symbol) do update set name = excluded.name;

-- ----------------------------------------------------------------------------
-- Helper: caller's profile id (via auth_uid binding, falling back to id).
-- ----------------------------------------------------------------------------
create or replace function public.my_profile_id()
returns uuid
language sql stable security definer
set search_path = public, pg_temp
as $$
  select id from public.profiles
  where auth_uid = auth.uid() or (auth_uid is null and id = auth.uid())
  limit 1;
$$;
revoke execute on function public.my_profile_id() from public;
grant execute on function public.my_profile_id() to authenticated;

-- Own-row SELECT policies now follow the auth_uid binding (post-restore safe).
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using (auth.uid() = auth_uid or auth.uid() = id);

drop policy if exists accounts_select_own on public.accounts;
create policy accounts_select_own on public.accounts
  for select to authenticated using (profile_id = public.my_profile_id());

drop policy if exists ledger_select_own on public.ledger;
create policy ledger_select_own on public.ledger
  for select to authenticated using (profile_id = public.my_profile_id());

drop policy if exists stock_holdings_select_own on public.stock_holdings;
create policy stock_holdings_select_own on public.stock_holdings
  for select to authenticated using (profile_id = public.my_profile_id());

drop policy if exists tokens_unlocked_select_own on public.tokens_unlocked;
create policy tokens_unlocked_select_own on public.tokens_unlocked
  for select to authenticated using (profile_id = public.my_profile_id());

-- ----------------------------------------------------------------------------
-- claim_account: as 0001, plus auth_uid binding.
-- ----------------------------------------------------------------------------
create or replace function public.claim_account(p_name text, p_tag text)
returns jsonb
language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_tag  text := upper(btrim(coalesce(p_tag, '')));
  v_code text;
  v_cash constant bigint := 2500;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if char_length(v_name) not between 2 and 24 then raise exception 'invalid_name' using errcode = '22023'; end if;
  if v_tag !~ '^[A-Z0-9]{3}$' then raise exception 'invalid_tag' using errcode = '22023'; end if;
  if public.my_profile_id() is not null then raise exception 'already_claimed' using errcode = '23505'; end if;

  v_code := 'BB-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
          || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
          || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4));

  begin
    insert into public.profiles (id, auth_uid, name, tag, player_code_hash)
    values (v_uid, v_uid, v_name, v_tag, encode(digest(v_code, 'sha256'), 'hex'));
  exception when unique_violation then
    raise exception 'name_or_tag_taken' using errcode = '23505';
  end;

  insert into public.accounts (profile_id, cash) values (v_uid, v_cash)
  on conflict (profile_id) do nothing;
  insert into public.ledger (profile_id, kind, balance_type, amount, balance_after)
  values (v_uid, 'claim_grant', 'cash', v_cash, v_cash);

  return jsonb_build_object('profile_id', v_uid, 'name', v_name, 'tag', v_tag,
    'cash', v_cash, 'bank', 0, 'entertainment', 0, 'player_code', v_code);
end;
$$;
revoke execute on function public.claim_account(text, text) from public;
grant execute on function public.claim_account(text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- get_my_progress: everything the client needs to resume. Null = no profile.
-- ----------------------------------------------------------------------------
create or replace function public.get_my_progress()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := public.my_profile_id();
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_id is null then return null; end if;
  select jsonb_build_object(
    'profile_id', p.id, 'name', p.name, 'tag', p.tag,
    'profile', p.profile, 'stats', p.stats, 'progress', p.progress,
    'cash', a.cash, 'bank', a.bank, 'entertainment', a.entertainment,
    'daily_earned', a.daily_earned, 'daily_earned_on', a.daily_earned_on,
    'tokens', coalesce((select jsonb_object_agg(t.token_id, extract(epoch from t.unlocked_at) * 1000)
                        from public.tokens_unlocked t where t.profile_id = p.id), '{}'::jsonb),
    'holdings', coalesce((select jsonb_object_agg(h.symbol, h.shares)
                          from public.stock_holdings h where h.profile_id = p.id and h.shares > 0), '{}'::jsonb),
    'updated_at', p.updated_at
  ) into v_out
  from public.profiles p
  join public.accounts a on a.profile_id = p.id
  where p.id = v_id;
  return v_out;
end;
$$;
revoke execute on function public.get_my_progress() from public;
grant execute on function public.get_my_progress() to authenticated;

-- ----------------------------------------------------------------------------
-- save_progress: persist snapshot + mirror normalized rows.
-- Sanity bounds only (see trust note in header). Name/tag are immutable here.
-- ----------------------------------------------------------------------------
create or replace function public.save_progress(p_progress jsonb)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := public.my_profile_id();
  v_cash bigint; v_bank bigint; v_ent bigint; v_cap bigint;
  k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_id is null then raise exception 'account_not_found' using errcode = 'P0002'; end if;
  if p_progress is null or jsonb_typeof(p_progress) <> 'object'
     or pg_column_size(p_progress) > 262144 then
    raise exception 'invalid_progress' using errcode = '22023';
  end if;

  v_cash := least(greatest(coalesce((p_progress->>'cash')::bigint, 0), 0), 100000000);
  v_bank := least(greatest(coalesce((p_progress->>'bank')::bigint, 0), 0), 100000000);
  v_ent  := least(greatest(coalesce((p_progress->>'entertainment')::bigint, 0), 0), 100000000);
  v_cap  := least(greatest(coalesce((p_progress->>'capEarned')::bigint, 0), 0), 2000);

  update public.profiles set
    progress = p_progress - 'playerCodeHash',
    profile  = coalesce(p_progress->'profile', profile),
    stats    = coalesce(p_progress->'stats', stats)
  where id = v_id;

  insert into public.accounts (profile_id, cash, bank, entertainment, daily_earned, daily_earned_on)
  values (v_id, v_cash, v_bank, v_ent, v_cap,
          coalesce(nullif(p_progress->>'capDate','')::date, current_date))
  on conflict (profile_id) do update set
    cash = excluded.cash, bank = excluded.bank,
    entertainment = excluded.entertainment,
    daily_earned = excluded.daily_earned,
    daily_earned_on = excluded.daily_earned_on;

  -- Token unlocks (ids like 'hands-0'); rewards already credited client-side
  -- in Phase 2, so mark claimed to avoid double-pay in a future server pass.
  if jsonb_typeof(p_progress->'tokens') = 'object' then
    insert into public.tokens_unlocked (profile_id, token_id, reward_claimed)
    select v_id, key, true from jsonb_object_keys(p_progress->'tokens') as key
    where key ~ '^[a-zA-Z]+-[0-4]$'
    on conflict (profile_id, token_id) do nothing;
  end if;

  -- Holdings mirror (known symbols only, non-negative shares).
  if jsonb_typeof(p_progress->'holdings') = 'object' then
    delete from public.stock_holdings where profile_id = v_id;
    for k, v in select key, value from jsonb_each(p_progress->'holdings') loop
      if exists (select 1 from public.stock_prices where symbol = k)
         and coalesce(v::text::numeric, 0) > 0 then
        insert into public.stock_holdings (profile_id, symbol, shares)
        values (v_id, k, least(v::text::numeric, 1000000));
      end if;
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'profile_id', v_id,
    'cash', v_cash, 'bank', v_bank, 'entertainment', v_ent, 'saved_at', now());
end;
$$;
revoke execute on function public.save_progress(jsonb) from public;
grant execute on function public.save_progress(jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- mint_player_code: rotate restore code for the caller's profile.
-- ----------------------------------------------------------------------------
create or replace function public.mint_player_code()
returns jsonb
language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_id uuid := public.my_profile_id();
  v_code text;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_id is null then raise exception 'account_not_found' using errcode = 'P0002'; end if;
  v_code := 'BB-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
          || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
          || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4));
  update public.profiles
  set player_code_hash = encode(digest(v_code, 'sha256'), 'hex')
  where id = v_id;
  return jsonb_build_object('player_code', v_code);
end;
$$;
revoke execute on function public.mint_player_code() from public;
grant execute on function public.mint_player_code() to authenticated;

-- ----------------------------------------------------------------------------
-- restore_with_code: rebind this auth user to the code's profile.
-- Rotates the code on success (old code dies). Guest progress on this
-- device is NOT merged — the restored profile replaces it client-side.
-- ----------------------------------------------------------------------------
create or replace function public.restore_with_code(p_code text)
returns jsonb
language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_target uuid;
  v_new_code text;
  v_fail int;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_code !~ '^BB-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$' then
    raise exception 'invalid_code' using errcode = '22023';
  end if;

  insert into public.restore_attempts (auth_uid) values (v_uid)
  on conflict (auth_uid) do nothing;
  update public.restore_attempts
  set failures = case when window_start < now() - interval '1 hour' then 0 else failures end,
      window_start = case when window_start < now() - interval '1 hour' then now() else window_start end
  where auth_uid = v_uid
  returning failures into v_fail;
  if v_fail >= 10 then raise exception 'too_many_attempts' using errcode = '54000'; end if;

  select id into v_target from public.profiles
  where player_code_hash = encode(digest(v_code, 'sha256'), 'hex');
  if v_target is null then
    update public.restore_attempts set failures = failures + 1 where auth_uid = v_uid;
    raise exception 'code_not_found' using errcode = 'P0002';
  end if;

  -- Unbind any profile this auth user currently holds, then bind the target.
  update public.profiles set auth_uid = null where auth_uid = v_uid and id <> v_target;
  v_new_code := 'BB-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
              || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4))
              || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4));
  update public.profiles
  set auth_uid = v_uid,
      player_code_hash = encode(digest(v_new_code, 'sha256'), 'hex')
  where id = v_target;
  delete from public.restore_attempts where auth_uid = v_uid;

  return jsonb_build_object('restored', true, 'player_code', v_new_code,
                            'progress', public.get_my_progress());
end;
$$;
revoke execute on function public.restore_with_code(text) from public;
grant execute on function public.restore_with_code(text) to authenticated;

-- ----------------------------------------------------------------------------
-- transfer_money: sender resolved via auth_uid binding (0001 used auth.uid()
-- directly as profile id, which breaks after a code restore).
-- ----------------------------------------------------------------------------
create or replace function public.transfer_money(p_to_profile_id uuid, p_amount bigint)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_from uuid := public.my_profile_id();
  v_from_acct public.accounts%rowtype;
  v_to_acct   public.accounts%rowtype;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_from is null then raise exception 'account_not_found' using errcode = 'P0002'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'invalid_amount' using errcode = '22023'; end if;
  if p_to_profile_id is null or p_to_profile_id = v_from then raise exception 'invalid_recipient' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_to_profile_id) then
    raise exception 'recipient_not_found' using errcode = 'P0002';
  end if;

  perform 1 from public.accounts
  where profile_id in (v_from, p_to_profile_id)
  order by profile_id for update;

  select * into v_from_acct from public.accounts where profile_id = v_from;
  select * into v_to_acct   from public.accounts where profile_id = p_to_profile_id;
  if v_from_acct.cash < p_amount then raise exception 'insufficient_funds' using errcode = '23514'; end if;

  update public.accounts set cash = cash - p_amount where profile_id = v_from returning * into v_from_acct;
  update public.accounts set cash = cash + p_amount where profile_id = p_to_profile_id returning * into v_to_acct;

  insert into public.ledger (profile_id, kind, balance_type, amount, balance_after, counterparty_id)
  values (v_from, 'transfer_out', 'cash', -p_amount, v_from_acct.cash, p_to_profile_id),
         (p_to_profile_id, 'transfer_in', 'cash', p_amount, v_to_acct.cash, v_from);

  return jsonb_build_object('from_profile_id', v_from, 'to_profile_id', p_to_profile_id,
    'amount', p_amount, 'cash', v_from_acct.cash, 'bank', v_from_acct.bank,
    'entertainment', v_from_acct.entertainment);
end;
$$;
revoke execute on function public.transfer_money(uuid, bigint) from public;
grant execute on function public.transfer_money(uuid, bigint) to authenticated;
