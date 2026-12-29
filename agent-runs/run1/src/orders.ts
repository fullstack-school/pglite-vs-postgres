import type { Db } from './db.ts';

export const PAGE_SIZE = 10;

export interface Order {
  id: number;
  productId: number;
  quantity: number;
  createdAt: Date;
}

export type PlaceOrderResult =
  | { ok: true; order: Order }
  | { ok: false; reason: 'product_not_found' | 'insufficient_stock' };

const ORDER_COLUMNS =
  'id, product_id AS "productId", quantity, created_at AS "createdAt"';

export function placeOrder(db: Db, productId: number, quantity: number): Promise<PlaceOrderResult> {
  return db.transaction(async (tx) => {
    // Check and decrement in one statement: concurrent orders queue on the row
    // lock, and Postgres re-checks the stock condition once each gets the lock.
    const taken = await tx.query(
      'UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING id',
      [productId, quantity],
    );
    if (taken.rows.length === 0) {
      const product = await tx.query('SELECT 1 FROM products WHERE id = $1', [productId]);
      return {
        ok: false,
        reason: product.rows.length === 0 ? 'product_not_found' : 'insufficient_stock',
      };
    }

    const { rows } = await tx.query<Order>(
      `INSERT INTO orders (product_id, quantity) VALUES ($1, $2) RETURNING ${ORDER_COLUMNS}`,
      [productId, quantity],
    );
    const order = rows[0]!;
    await tx.query("INSERT INTO jobs (type, order_id) VALUES ('send_receipt', $1)", [order.id]);
    return { ok: true, order };
  });
}

export async function listOrders(db: Db, page: number) {
  // One statement, so the total and the rows come from the same snapshot.
  // The LEFT JOIN still returns the total (with a null order) when the page is empty.
  const { rows } = await db.query<{ total: number } & (Order | { id: null })>(
    `SELECT t.total, o.*
       FROM (SELECT count(*)::int AS total FROM orders) t
       LEFT JOIN (
         SELECT ${ORDER_COLUMNS} FROM orders ORDER BY id DESC LIMIT $1 OFFSET $2
       ) o ON true
      ORDER BY o.id DESC`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );
  const total = rows[0]!.total;
  const orders: Order[] = [];
  for (const { total: _, ...order } of rows) {
    if (order.id !== null) orders.push(order as Order);
  }
  return { orders, total, nextPage: page * PAGE_SIZE < total ? page + 1 : null };
}
