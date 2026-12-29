CREATE TABLE products (
  id    integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name  text NOT NULL,
  stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE orders (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products (id),
  quantity   integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind       text NOT NULL,
  order_id   integer NOT NULL REFERENCES orders (id),
  status     text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'running')),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz
);

-- Keeps claiming the oldest waiting job fast as finished work piles up.
CREATE INDEX jobs_waiting ON jobs (id) WHERE status = 'waiting';
