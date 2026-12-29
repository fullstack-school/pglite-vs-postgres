import express from "express";
import type { ErrorRequestHandler } from "express";
import type { Db } from "./db.ts";
import { listOrders, OutOfStockError, placeOrder, ProductNotFoundError } from "./orders.ts";

const MAX_INT = 2_147_483_647; // Postgres integer

const isPositiveInt = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_INT;

export function createApp(db: Db) {
  const app = express();
  app.use(express.json());

  app.post("/orders", async (req, res) => {
    const { productId, quantity } = req.body ?? {};
    if (!isPositiveInt(productId) || !isPositiveInt(quantity)) {
      res.status(400).json({ error: "productId and quantity must be positive integers" });
      return;
    }
    res.status(201).json(await placeOrder(db, productId, quantity));
  });

  app.get("/orders", async (req, res) => {
    const raw = req.query.page ?? "1";
    const page = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!isPositiveInt(page)) {
      res.status(400).json({ error: "page must be a positive integer" });
      return;
    }
    res.json(await listOrders(db, page));
  });

  const handleError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ProductNotFoundError) {
      res.status(404).json({ error: err.message });
    } else if (err instanceof OutOfStockError) {
      res.status(409).json({ error: err.message });
    } else if (err?.expose && err.status < 500) {
      // Body parser errors, such as malformed JSON
      res.status(err.status).json({ error: err.message });
    } else {
      console.error(err);
      res.status(500).json({ error: "Internal server error" });
    }
  };
  app.use(handleError);

  return app;
}
