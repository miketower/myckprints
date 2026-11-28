import { DatabaseSync } from 'node:sqlite';
import { mkdir, open, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const orderStatuses = ['pendiente', 'pagado', 'no_aprobado'];
const orderFile = /^[a-f0-9-]{36}\.json$/;

export async function openOrders(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = join(directory, 'orders.sqlite');
  await (await open(filename, 'a', 0o600)).close();
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      payload TEXT NOT NULL,
      checked_at TEXT,
      email_state TEXT,
      email_attempts INTEGER NOT NULL DEFAULT 0,
      email_next TEXT
    );
    CREATE INDEX IF NOT EXISTS orders_status_created ON orders(status, created_at DESC);
  `);

  const importOrder = db.prepare(`
    INSERT OR IGNORE INTO orders (id, status, created_at, payload, email_state)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !orderFile.test(entry.name)) continue;
    try {
      const order = JSON.parse(await readFile(join(directory, entry.name), 'utf8'));
      if (entry.name === `${order.id}.json` && orderStatuses.includes(order.status) && typeof order.createdAt === 'string') {
        importOrder.run(order.id, order.status, order.createdAt, JSON.stringify(order), order.status === 'pagado' ? 'histórico' : null);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      console.warn('Se omitió un JSON de pedido que no se pudo leer:', entry.name);
    }
  }

  const insert = db.prepare('INSERT INTO orders (id, status, created_at, payload) VALUES (?, ?, ?, ?)');
  const read = db.prepare('SELECT payload FROM orders WHERE id = ?');
  const change = db.prepare(`
    UPDATE orders SET status = ?, payload = ?, email_state =
      CASE WHEN ? = 'pagado' AND email_state IS NULL THEN 'pendiente' ELSE email_state END
    WHERE id = ? AND status != 'pagado'
  `);
  const list = db.prepare(`
    SELECT payload, email_state FROM orders WHERE (? IS NULL OR status = ?)
    ORDER BY created_at DESC, id DESC LIMIT 51 OFFSET ?
  `);
  const checks = db.prepare(`
    SELECT payload FROM orders
    WHERE status IN ('pendiente', 'no_aprobado') AND created_at >= ?
      AND (checked_at IS NULL OR checked_at <= ?)
      AND ((json_extract(payload, '$.provider') = 'mercadopago' AND ?)
        OR (json_extract(payload, '$.provider') = 'paypal' AND ?))
    ORDER BY COALESCE(checked_at, '') ASC, created_at DESC LIMIT 5
  `);
  const checked = db.prepare('UPDATE orders SET checked_at = ? WHERE id = ?');
  const emails = db.prepare(`
    SELECT payload, email_attempts FROM orders
    WHERE email_state = 'pendiente' AND (email_next IS NULL OR email_next <= ?)
    ORDER BY created_at ASC LIMIT 5
  `);
  const sent = db.prepare("UPDATE orders SET email_state = 'enviado', email_next = NULL WHERE id = ?");
  const retry = db.prepare('UPDATE orders SET email_attempts = ?, email_next = ? WHERE id = ?');

  return {
    create(order) { insert.run(order.id, order.status, order.createdAt, JSON.stringify(order)); },
    get(id) {
      const row = read.get(id);
      return row ? JSON.parse(row.payload) : null;
    },
    updateStatus(order, status) {
      change.run(status, JSON.stringify({ ...order, status }), status, order.id);
      return this.get(order.id).status;
    },
    list(status, offset) {
      return list.all(status, status, offset).map(({ payload, email_state }) => ({
        order: JSON.parse(payload), emailState: email_state,
      }));
    },
    dueForCheck(since, before, mp, paypal) {
      return checks.all(since, before, Number(mp), Number(paypal)).map(({ payload }) => JSON.parse(payload));
    },
    markChecked(id, time) { checked.run(time, id); },
    dueForEmail(now) {
      return emails.all(now).map(({ payload, email_attempts }) => ({ order: JSON.parse(payload), attempts: email_attempts }));
    },
    markEmailSent(id) { sent.run(id); },
    retryEmail(id, attempts, time) { retry.run(attempts, time, id); },
  };
}
