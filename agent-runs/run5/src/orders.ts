import type { Db } from './db.ts';

const PAGE_SIZE = 10;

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

export type PlaceOrderResult = Order | 'unknown_product' | 'insufficient_stock';

/**
 * Takes the stock, creates the order and queues its receipt job.
 *
 * This is one statement, so it is one transaction: all three happen or none do.
 * Concurrent orders for a product queue on its row lock, and Postgres re-checks
 * `stock >= quantity` against the latest row once the lock is free, so stock
 * can't be oversold.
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
       INSERT INTO jobs (type, order_id)
       SELECT 'send_receipt', id FROM new_order
     )
     SELECT id, product_id AS "productId", quantity, created_at AS "createdAt"
     FROM new_order`,
    [productId, quantity],
  );
  if (rows.length > 0) return rows[0];

  const product = await db.query('SELECT 1 FROM products WHERE id = $1', [productId]);
  return product.rows.length > 0 ? 'insufficient_stock' : 'unknown_product';
}

export async function listOrders(db: Db, page: number): Promise<OrderPage> {
  const [orders, count] = await Promise.all([
    db.query(
      `SELECT id, product_id AS "productId", quantity, created_at AS "createdAt"
       FROM orders
       ORDER BY id DESC
       LIMIT $1::bigint OFFSET $2::bigint`,
      [PAGE_SIZE, (page - 1) * PAGE_SIZE],
    ),
    db.query('SELECT count(*)::int AS total FROM orders'),
  ]);
  const total: number = count.rows[0].total;
  return { orders: orders.rows, total, nextPage: page * PAGE_SIZE < total ? page + 1 : null };
}
