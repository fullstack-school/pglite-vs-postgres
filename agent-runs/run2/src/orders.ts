import type { Db } from './db.ts';

export const PAGE_SIZE = 10;

export interface Order {
  id: number;
  productId: number;
  quantity: number;
  createdAt: Date;
}

export interface OrderPage {
  orders: Order[];
  total: number;
  nextPage: number | null;
}

export type PlaceOrderResult =
  | { ok: true; order: Order }
  | { ok: false; reason: 'unknown_product' | 'insufficient_stock' };

/**
 * Takes the stock, creates the order and queues its receipt job.
 *
 * This is one SQL statement, so it is one transaction: all three writes happen or none do.
 * The UPDATE locks the product row, and a request that waited for that lock re-checks
 * `stock >= quantity` against the new value, so concurrent orders cannot oversell.
 */
export async function placeOrder(db: Db, productId: number, quantity: number): Promise<PlaceOrderResult> {
  const { rows } = await db.query(
    `WITH taken AS (
       UPDATE products SET stock = stock - $2::int
       WHERE id = $1::int AND stock >= $2::int
       RETURNING id
     ), new_order AS (
       INSERT INTO orders (product_id, quantity)
       SELECT id, $2::int FROM taken
       RETURNING id, product_id, quantity, created_at
     ), new_job AS (
       INSERT INTO jobs (kind, order_id)
       SELECT 'send_receipt', id FROM new_order
     )
     SELECT id, product_id AS "productId", quantity, created_at AS "createdAt" FROM new_order`,
    [productId, quantity],
  );
  if (rows.length > 0) return { ok: true, order: rows[0] };

  const product = await db.query('SELECT 1 FROM products WHERE id = $1::int', [productId]);
  return { ok: false, reason: product.rows.length > 0 ? 'insufficient_stock' : 'unknown_product' };
}

/** Newest first. The total and the rows come from one statement, so they always agree. */
export async function listOrders(db: Db, page: number): Promise<OrderPage> {
  const { rows } = await db.query(
    `SELECT t.total, o.id, o.product_id AS "productId", o.quantity, o.created_at AS "createdAt"
     FROM (SELECT count(*)::int AS total FROM orders) t
     LEFT JOIN (
       SELECT * FROM orders ORDER BY id DESC LIMIT $1::int OFFSET $2::bigint
     ) o ON true
     ORDER BY o.id DESC`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );
  const total: number = rows[0].total;
  return {
    // An empty page still yields one row, holding only the total.
    orders: rows.filter((row) => row.id !== null).map(({ total: _, ...order }) => order as Order),
    total,
    nextPage: page * PAGE_SIZE < total ? page + 1 : null,
  };
}
