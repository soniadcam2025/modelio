-- Additive. Do not apply until you intend to deploy the matching worker.
-- Prices, Online and promo switches stay in shakhira.settings (key vc:config).
-- A missing vc:config row must stay Online off and every promo destination off.
-- slot_start / lock_end / started_at are unix seconds.
-- join_token is the secret in the fan's private CLICK TO CALL link.
-- room is the call-room name. It is not put in the fan DM.
-- vc_slot_claims.slot_start is unique so two payments cannot take the same slot.
-- The trigger below also refuses a different start whose lock overlaps, and locks
-- vc_claim_lock so two payments cannot both pass that check.

alter table shakhira.vc_bookings add column if not exists slot_start bigint;
alter table shakhira.vc_bookings add column if not exists lock_end bigint;
alter table shakhira.vc_bookings add column if not exists started_at bigint;
alter table shakhira.vc_bookings add column if not exists join_token text not null default '';
alter table shakhira.vc_bookings add column if not exists room text not null default '';

create table if not exists shakhira.vc_slot_claims (
  slot_start bigint primary key,
  charge_id text not null unique,
  lock_end bigint not null
);

create unique index if not exists vc_bookings_join_token_unique on shakhira.vc_bookings (join_token) where join_token <> '';
create index if not exists vc_bookings_slot on shakhira.vc_bookings (slot_start);

alter table shakhira.vc_slot_claims enable row level security;
revoke all on shakhira.vc_slot_claims from public, anon, authenticated;
grant select, insert, update, delete on shakhira.vc_slot_claims to shakhira_app;

-- One row. The claim trigger locks it before checking for an overlapping interval.
create table if not exists shakhira.vc_claim_lock (
  id integer primary key,
  nonce integer not null
);
insert into shakhira.vc_claim_lock (id, nonce) values (1, 0) on conflict do nothing;

alter table shakhira.vc_claim_lock enable row level security;
revoke all on shakhira.vc_claim_lock from public, anon, authenticated;
grant select, insert, update, delete on shakhira.vc_claim_lock to shakhira_app;

create or replace function shakhira.vc_claim_guard()
returns trigger
language plpgsql
set search_path = shakhira, pg_temp
as $$
begin
  perform 1 from shakhira.vc_claim_lock where id = 1 for update;
  if not found then
    raise exception 'claim lock missing';
  end if;
  if exists (
    select 1 from shakhira.vc_slot_claims
    where slot_start < new.lock_end and lock_end > new.slot_start
  ) then
    raise exception 'slot overlap';
  end if;
  return new;
end;
$$;

drop trigger if exists vc_slot_no_overlap on shakhira.vc_slot_claims;
create trigger vc_slot_no_overlap
  before insert on shakhira.vc_slot_claims
  for each row
  execute function shakhira.vc_claim_guard();

revoke all on function shakhira.vc_claim_guard() from public, anon, authenticated;
grant execute on function shakhira.vc_claim_guard() to shakhira_app;
