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
  | { status: "insufficient_stock" }
  | { status: "unknown_product" };

/**
 * Takes the stock, inserts the order and queues its receipt job in a single
 * statement, so all three commit or none do. The UPDATE locks the product row:
 * a concurrent order waits, then rechecks `stock >= quantity` on the new value.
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
     SELECT id, product_id AS "productId", quantity, created_at AS "createdAt" FROM new_order`,
    [productId, quantity],
  );
  if (rows.length > 0) return { status: "placed", order: rows[0] };

  const product = await db.query("SELECT 1 FROM products WHERE id = $1::int", [productId]);
  return { status: product.rows.length > 0 ? "insufficient_stock" : "unknown_product" };
}

export async function listOrders(db: Db, page: number) {
  // One statement, so the total and the rows come from the same snapshot.
  // The LEFT JOIN still returns the total when the page is empty.
  const { rows } = await db.query(
    `SELECT t.total, o.id, o.product_id AS "productId", o.quantity, o.created_at AS "createdAt"
     FROM (SELECT count(*)::int AS total FROM orders) t
     LEFT JOIN (
       SELECT * FROM orders ORDER BY id DESC LIMIT $1::bigint OFFSET $2::bigint
     ) o ON true
     ORDER BY o.id DESC`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );
  const total: number = rows[0].total;
  const orders: Order[] = rows
    .filter((row) => row.id !== null)
    .map(({ total: _, ...order }) => order);
  return { orders, total, nextPage: page * PAGE_SIZE < total ? page + 1 : null };
}
