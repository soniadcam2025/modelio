-- Slot lock and gated join for paid video calls.
-- slot_start / lock_end are unix seconds. join_token is the DM button secret.
-- room is the Jitsi room name and is not sent to the fan until the join page allows it.
-- vc_slot_claims.slot_start is unique so two payments cannot keep the same slot.
ALTER TABLE vc_bookings ADD COLUMN slot_start INTEGER;
ALTER TABLE vc_bookings ADD COLUMN lock_end INTEGER;
ALTER TABLE vc_bookings ADD COLUMN started_at INTEGER;
ALTER TABLE vc_bookings ADD COLUMN join_token TEXT NOT NULL DEFAULT '';
ALTER TABLE vc_bookings ADD COLUMN room TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS vc_slot_claims (
  slot_start INTEGER PRIMARY KEY,
  charge_id TEXT NOT NULL UNIQUE,
  lock_end INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS vc_bookings_join_token_unique ON vc_bookings (join_token) WHERE join_token != '';
