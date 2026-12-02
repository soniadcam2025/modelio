-- Slot lock and gated join for paid video calls.
-- slot_start / lock_end are unix seconds. join_token is the fan DM button secret.
-- host_token is a different secret for the admin host link. room is the Jitsi room name.
-- Each reserved 30-minute grid instant is its own vc_slot_claims row (same charge_id).
-- slot_start is the primary key, so a second payment cannot keep any tick inside an existing lock.
ALTER TABLE vc_bookings ADD COLUMN slot_start INTEGER;
ALTER TABLE vc_bookings ADD COLUMN lock_end INTEGER;
ALTER TABLE vc_bookings ADD COLUMN started_at INTEGER;
ALTER TABLE vc_bookings ADD COLUMN join_token TEXT NOT NULL DEFAULT '';
ALTER TABLE vc_bookings ADD COLUMN host_token TEXT NOT NULL DEFAULT '';
ALTER TABLE vc_bookings ADD COLUMN room TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS vc_slot_claims (
  slot_start INTEGER PRIMARY KEY,
  charge_id TEXT NOT NULL,
  lock_end INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_slot_claims_charge ON vc_slot_claims (charge_id);
CREATE UNIQUE INDEX IF NOT EXISTS vc_bookings_join_token_unique ON vc_bookings (join_token) WHERE join_token != '';
CREATE UNIQUE INDEX IF NOT EXISTS vc_bookings_host_token_unique ON vc_bookings (host_token) WHERE host_token != '';
