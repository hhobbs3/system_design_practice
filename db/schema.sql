CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  -- seed, east, or west. A copied row keeps the site that wrote it.
  origin_site TEXT NOT NULL DEFAULT 'seed',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- null until a photo is uploaded. processing until a worker finishes.
  photo_status TEXT,
  photo_ext TEXT,
  CONSTRAINT users_photo_check CHECK (
    (photo_status IS NULL AND photo_ext IS NULL)
    OR (
      photo_status IN ('processing', 'ready')
      AND photo_ext IN ('jpg', 'png', 'webp')
    )
  )
);

CREATE TABLE addresses (
  user_id INTEGER PRIMARY KEY REFERENCES users (id),
  street_address TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  postal_code INTEGER NOT NULL
);

CREATE TABLE phone_numbers (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id),
  number TEXT NOT NULL
);

-- This site's writes. The sync process sends rows once sent_at is still null
-- and the row is old enough to notice the lag, then sets sent_at.
CREATE TABLE outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  user_id INTEGER NOT NULL,
  payload JSONB,
  updated_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);

-- Stops an older copy from recreating a user this site already deleted.
CREATE TABLE user_deletes (
  user_id INTEGER PRIMARY KEY,
  updated_at TIMESTAMPTZ NOT NULL,
  origin_site TEXT NOT NULL
);
