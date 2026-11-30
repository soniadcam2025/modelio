-- Paid 1-on-1 video-call bookings for the separate @ShakhiraVideoCallBot.
-- Prices, the online switch and the daily promo live in settings (key vc:config), not in these tables.
CREATE TABLE IF NOT EXISTS vc_bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  minutes INTEGER NOT NULL,
  stars INTEGER NOT NULL,
  charge_id TEXT NOT NULL UNIQUE,
  link TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'paid',
  fan_notified INTEGER NOT NULL DEFAULT 0,
  admin_notified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_bookings_created ON vc_bookings (created_at);

-- Fan is typing a custom duration ("Other").
CREATE TABLE IF NOT EXISTS vc_sessions (
  user_id INTEGER PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
