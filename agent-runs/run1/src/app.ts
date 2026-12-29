import express, { type ErrorRequestHandler } from 'express';
import type { Db } from './db.ts';
import { listOrders, placeOrder } from './orders.ts';

const MAX_INT = 2_147_483_647; // Postgres integer

const isPositiveInt = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= MAX_INT;

export function createApp(db: Db) {
  const app = express();
  app.use(express.json());

  app.post('/orders', async (req, res) => {
    const { productId, quantity } = req.body ?? {};
    if (!isPositiveInt(productId) || !isPositiveInt(quantity)) {
      res.status(400).json({ error: 'productId and quantity must be positive integers' });
      return;
    }
    const result = await placeOrder(db, productId, quantity);
    if (result.ok) {
      res.status(201).json(result.order);
    } else if (result.reason === 'product_not_found') {
      res.status(404).json({ error: 'Product not found' });
    } else {
      res.status(409).json({ error: 'Not enough stock' });
    }
  });

  app.get('/orders', async (req, res) => {
    const raw = req.query.page ?? '1';
    const page = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!isPositiveInt(page)) {
      res.status(400).json({ error: 'page must be a positive integer' });
      return;
    }
    res.json(await listOrders(db, page));
  });

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    // Body-parser errors (such as malformed JSON) carry a 4xx status and a safe message.
    if (err?.expose && err.status) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(onError);

  return app;
}
