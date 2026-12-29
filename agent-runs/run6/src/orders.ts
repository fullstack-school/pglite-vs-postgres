import type { Db } from "./db.ts";

export const PAGE_SIZE = 10;

export interface Order {
  id: number;
  productId: number;
  quantity: number;
  createdAt: Date;
}

export type PlaceOrderResult =
  | { status: "placed"; order: Order }
  | { status: "unknown_product" }
  | { status: "insufficient_stock" };

export async function placeOrder(db: Db, productId: number, quantity: number): Promise<PlaceOrderResult> {
  // One statement, so stock, order and job commit or fail together. The update
  // locks the product row; a concurrent order waits, then rechecks the new stock.
  const { rows } = await db.query(
    `with taken as (
       update products set stock = stock - $2::int
       where id = $1::int and stock >= $2::int
       returning id
     ), placed as (
       insert into orders (product_id, quantity)
       select id, $2::int from taken
       returning id, product_id, quantity, created_at
     ), queued as (
       insert into jobs (kind, order_id)
       select 'send receipt', id from placed
     )
     select id, product_id as "productId", quantity, created_at as "createdAt" from placed`,
    [productId, quantity],
  );
  if (rows[0]) return { status: "placed", order: rows[0] };

  const product = await db.query("select 1 from products where id = $1::int", [productId]);
  return { status: product.rows.length ? "insufficient_stock" : "unknown_product" };
}

export async function listOrders(db: Db, page: number) {
  // Count and page come from one statement so they always agree. The left join
  // still returns the total when the page is empty.
  const { rows } = await db.query(
    `select t.total, o.*
     from (select count(*)::int as total from orders) t
     left join (
       select id, product_id as "productId", quantity, created_at as "createdAt"
       from orders order by id desc limit $1::int offset $2::bigint
     ) o on true
     order by o.id desc`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );
  const total: number = rows[0].total;
  const orders: Order[] = rows.filter((row) => row.id !== null).map(({ total: _, ...order }) => order);
  return { orders, total, nextPage: page * PAGE_SIZE < total ? page + 1 : null };
}
