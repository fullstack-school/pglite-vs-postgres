import express, { type ErrorRequestHandler } from 'express';
import type { Db } from './db.ts';
import { listOrders, placeOrder } from './orders.ts';

const MAX_INT = 2_147_483_647; // Postgres integer

function isPositiveInt(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_INT;
}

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
    } else if (result.reason === 'unknown_product') {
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
    // express.json() sets a 4xx status on bad input, e.g. malformed JSON.
    if (err.status >= 400 && err.status < 500) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(onError);

  return app;
}
