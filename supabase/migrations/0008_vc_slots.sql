-- Additive. Do not apply until you intend to deploy the matching worker.
-- Prices, Online and promo switches stay in shakhira.settings (key vc:config).
-- A missing vc:config row must stay Online off and every promo destination off.
-- slot_start / lock_end / started_at are unix seconds.
-- join_token is the secret in the fan's private CLICK TO CALL link.
-- host_token is a different secret. The admin host button uses it. It is not the fan link.
-- room is the call-room name. It is not put in the fan DM or the admin bookings list.
-- vc_slot_claims has one row per 30-minute grid instant inside [slot_start, lock_end).
-- Those rows share charge_id. slot_start is the primary key, so overlapping locks conflict.
-- The worker inserts every tick for one booking in a single statement. A conflict aborts
-- that whole statement. shakhira_exec cannot hold a multi-statement transaction.

alter table shakhira.vc_bookings add column if not exists slot_start bigint;
alter table shakhira.vc_bookings add column if not exists lock_end bigint;
alter table shakhira.vc_bookings add column if not exists started_at bigint;
alter table shakhira.vc_bookings add column if not exists join_token text not null default '';
alter table shakhira.vc_bookings add column if not exists host_token text not null default '';
alter table shakhira.vc_bookings add column if not exists room text not null default '';

create table if not exists shakhira.vc_slot_claims (
  slot_start bigint primary key,
  charge_id text not null,
  lock_end bigint not null
);

create index if not exists vc_slot_claims_charge on shakhira.vc_slot_claims (charge_id);
create unique index if not exists vc_bookings_join_token_unique on shakhira.vc_bookings (join_token) where join_token <> '';
create unique index if not exists vc_bookings_host_token_unique on shakhira.vc_bookings (host_token) where host_token <> '';
create index if not exists vc_bookings_slot on shakhira.vc_bookings (slot_start);

alter table shakhira.vc_slot_claims enable row level security;
revoke all on shakhira.vc_slot_claims from public, anon, authenticated;
grant select, insert, update, delete on shakhira.vc_slot_claims to shakhira_app;
