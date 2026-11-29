import { backup, DatabaseSync } from 'node:sqlite';
import { access, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const orderStatuses = ['pendiente', 'pagado', 'no_aprobado'];
const orderFile = /^[a-f0-9-]{36}\.json$/;

async function restoreLegacyDatabase(filename, legacyDir) {
  if (!legacyDir) return;
  try {
    await access(filename);
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const legacyFile = join(legacyDir, 'orders.sqlite');
  try {
    await access(legacyFile);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const source = new DatabaseSync(legacyFile, { readOnly: true });
  const staged = `${filename}.migration`;
  try {
    await (await open(staged, 'a', 0o600)).close();
    await backup(source, staged);
    await rename(staged, filename);
  } finally {
    source.close();
    await rm(staged, { force: true });
  }
}

export async function openOrders(directory, legacyDir) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = join(directory, 'orders.sqlite');
  await restoreLegacyDatabase(filename, legacyDir);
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
    CREATE TABLE IF NOT EXISTS buyer_emails (
      order_id TEXT PRIMARY KEY REFERENCES orders(id),
      state TEXT NOT NULL DEFAULT 'pendiente',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt TEXT
    );
    CREATE TRIGGER IF NOT EXISTS enqueue_paid_buyer
    AFTER UPDATE OF status ON orders
    WHEN OLD.status != 'pagado' AND NEW.status = 'pagado' AND json_type(NEW.payload, '$.customer.email') = 'text'
    BEGIN
      INSERT OR IGNORE INTO buyer_emails (order_id) VALUES (NEW.id);
    END;
    CREATE UNIQUE INDEX IF NOT EXISTS orders_folio ON orders(json_extract(payload, '$.folio'))
      WHERE json_extract(payload, '$.folio') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS orders_status_created ON orders(status, created_at DESC);
  `);

  const importOrder = db.prepare(`
    INSERT OR IGNORE INTO orders (id, status, created_at, payload, email_state)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const sourceDir of [directory, legacyDir].filter(Boolean)) {
    let entries;
    try {
      entries = await readdir(sourceDir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !orderFile.test(entry.name)) continue;
      try {
        const order = JSON.parse(await readFile(join(sourceDir, entry.name), 'utf8'));
        if (entry.name === `${order.id}.json` && orderStatuses.includes(order.status) && typeof order.createdAt === 'string') {
          importOrder.run(order.id, order.status, order.createdAt, JSON.stringify(order), order.status === 'pagado' ? 'histórico' : null);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        console.warn('Se omitió un JSON de pedido que no se pudo leer:', entry.name);
      }
    }
  }

  const insert = db.prepare('INSERT INTO orders (id, status, created_at, payload) VALUES (?, ?, ?, ?)');
  const byProvider = db.prepare(`
    SELECT payload FROM orders WHERE json_extract(payload, '$.provider') = ?
      AND json_extract(payload, '$.providerId') = ? LIMIT 1
  `);
  const read = db.prepare('SELECT payload FROM orders WHERE id = ?');
  const change = db.prepare(`
    UPDATE orders SET status = ?, payload = ?, email_state =
      CASE WHEN ? = 'pagado' AND email_state IS NULL THEN 'pendiente' ELSE email_state END
    WHERE id = ? AND status != 'pagado'
  `);
  const list = db.prepare(`
    SELECT payload, email_state, buyer_emails.state AS buyer_email_state
    FROM orders LEFT JOIN buyer_emails ON buyer_emails.order_id = orders.id
    WHERE (? IS NULL OR status = ?)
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
  const buyerEmails = db.prepare(`
    SELECT payload, attempts AS email_attempts FROM buyer_emails JOIN orders ON orders.id = buyer_emails.order_id
    WHERE state = 'pendiente' AND (next_attempt IS NULL OR next_attempt <= ?)
    ORDER BY created_at ASC LIMIT 5
  `);
  const buyerSent = db.prepare("UPDATE buyer_emails SET state = 'enviado', next_attempt = NULL WHERE order_id = ?");
  const buyerRetry = db.prepare('UPDATE buyer_emails SET attempts = ?, next_attempt = ? WHERE order_id = ?');
  const fulfillment = db.prepare(`
    UPDATE orders SET payload = json_set(payload, '$.fulfillment', ?,
      ?, COALESCE(json_extract(payload, ?), ?))
    WHERE id = ? AND status = 'pagado' AND json_type(payload, '$.customer.email') = 'text'
  `);
  const sent = db.prepare("UPDATE orders SET email_state = 'enviado', email_next = NULL WHERE id = ?");
  const retry = db.prepare('UPDATE orders SET email_attempts = ?, email_next = ? WHERE id = ?');

  return {
    create(order) { insert.run(order.id, order.status, order.createdAt, JSON.stringify(order)); },
    get(id) {
      const row = read.get(id);
      return row ? JSON.parse(row.payload) : null;
    },
    getByProvider(provider, providerId) {
      const row = byProvider.get(provider, providerId);
      return row ? JSON.parse(row.payload) : null;
    },
    updateStatus(order, status) {
      const paid = status === 'pagado' ? { paidAt: new Date().toISOString() } : {};
      change.run(status, JSON.stringify({ ...order, ...paid, status }), status, order.id);
      return this.get(order.id).status;
    },
    list(status, offset) {
      return list.all(status, status, offset).map(({ payload, email_state, buyer_email_state }) => ({
        order: JSON.parse(payload), emailState: email_state, buyerEmailState: buyer_email_state,
      }));
    },
    dueForCheck(since, before, mp, paypal) {
      return checks.all(since, before, Number(mp), Number(paypal)).map(({ payload }) => JSON.parse(payload));
    },
    markChecked(id, time) { checked.run(time, id); },
    setFulfillment(id, status) {
      const path = `$.tracking.${status}`;
      return fulfillment.run(status, path, path, new Date().toISOString(), id).changes > 0;
    },
    dueForEmail(now, buyer = false) {
      return (buyer ? buyerEmails : emails).all(now).map(({ payload, email_attempts }) => ({ order: JSON.parse(payload), attempts: email_attempts }));
    },
    markEmailSent(id, buyer = false) { (buyer ? buyerSent : sent).run(id); },
    retryEmail(id, attempts, time, buyer = false) { (buyer ? buyerRetry : retry).run(attempts, time, id); },
  };
}
