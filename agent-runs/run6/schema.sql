create table products (
  id    integer generated always as identity primary key,
  name  text not null,
  stock integer not null check (stock >= 0)
);

create table orders (
  id         integer generated always as identity primary key,
  product_id integer not null references products (id),
  quantity   integer not null check (quantity > 0),
  created_at timestamptz not null default now()
);

create table jobs (
  id         integer generated always as identity primary key,
  kind       text not null,
  order_id   integer not null references orders (id),
  status     text not null default 'waiting' check (status in ('waiting', 'running')),
  created_at timestamptz not null default now(),
  started_at timestamptz
);

-- Keeps claiming fast however many claimed jobs pile up.
create index jobs_waiting on jobs (id) where status = 'waiting';
