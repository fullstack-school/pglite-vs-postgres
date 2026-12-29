import type { Db } from "./db.ts";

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

export class ProductNotFoundError extends Error {}
export class OutOfStockError extends Error {}

export function placeOrder(db: Db, productId: number, quantity: number): Promise<Order> {
  return db.transaction(async (tx) => {
    // Check and decrement in one statement. Concurrent orders for a product queue
    // on its row lock, and Postgres re-checks the WHERE against the updated stock.
    const taken = await tx.query(
      "UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING id",
      [productId, quantity],
    );
    if (taken.rows.length === 0) {
      const product = await tx.query("SELECT id FROM products WHERE id = $1", [productId]);
      if (product.rows.length === 0) throw new ProductNotFoundError("Product not found");
      throw new OutOfStockError("Not enough stock");
    }

    const inserted = await tx.query<Order>(
      `INSERT INTO orders (product_id, quantity) VALUES ($1, $2)
       RETURNING id, product_id AS "productId", quantity, created_at AS "createdAt"`,
      [productId, quantity],
    );
    const order = inserted.rows[0]!;
    await tx.query("INSERT INTO jobs (type, order_id) VALUES ('send_receipt', $1)", [order.id]);
    return order;
  });
}

export async function listOrders(db: Db, page: number): Promise<OrderPage> {
  // One statement, so the count and the rows come from the same snapshot. The left
  // join still returns the count (with a null order) when the page is empty.
  const { rows } = await db.query<{ total: number } & (Order | { id: null })>(
    `SELECT c.total, o.id, o.product_id AS "productId", o.quantity, o.created_at AS "createdAt"
     FROM (SELECT count(*)::integer AS total FROM orders) c
     LEFT JOIN (
       SELECT * FROM orders ORDER BY id DESC LIMIT $1::bigint OFFSET $2::bigint
     ) o ON true
     ORDER BY o.id DESC`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );
  const total = rows[0]!.total;
  const orders = rows.flatMap(({ total: _, ...order }) => (order.id === null ? [] : [order as Order]));
  return { orders, total, nextPage: page * PAGE_SIZE < total ? page + 1 : null };
}
