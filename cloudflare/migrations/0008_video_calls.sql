-- Paid video-call bookings. Prices, promo text and the online switch live in settings (key 'videocall').
CREATE TABLE IF NOT EXISTS video_call_bookings (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  minutes INTEGER NOT NULL,
  stars INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'preset',
  status TEXT NOT NULL DEFAULT 'pending',
  telegram_payment_charge_id TEXT UNIQUE,
  currency TEXT NOT NULL DEFAULT 'XTR',
  payload TEXT NOT NULL UNIQUE,
  room_slug TEXT UNIQUE,
  room_link TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  refunded_at INTEGER,
  fan_notified_at INTEGER,
  admin_notified_at INTEGER
);
CREATE INDEX IF NOT EXISTS video_call_user ON video_call_bookings (user_id, id);
