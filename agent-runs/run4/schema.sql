CREATE TABLE products (
  id    integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name  text NOT NULL,
  stock integer NOT NULL CHECK (stock >= 0)
);

-- created_at uses clock_timestamp(), not now(): now() is the transaction's start
-- time, which can disagree with id order when orders wait on the same product.
CREATE TABLE orders (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products (id),
  quantity   integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE jobs (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type       text NOT NULL,
  order_id   integer NOT NULL REFERENCES orders (id),
  status     text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'running')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz
);

-- Keeps claiming fast however many jobs have already been claimed.
CREATE INDEX jobs_waiting_idx ON jobs (id) WHERE status = 'waiting';
