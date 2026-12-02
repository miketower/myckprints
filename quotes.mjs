import { brandedEmailFrame, escapeHtml } from './buyer-email.mjs';
import { DatabaseSync } from 'node:sqlite';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { capModels, checkoutProducts, printLabels, tumblerModels, tumblerTechniques } from './pricing.js';
import { sendResendEmail } from './resend.mjs';

const catalog = new Map([...checkoutProducts.values()].map(({ quote, name, minimum }) => [quote, { name, minimum }]));
catalog.set('Otro', { name: 'Otro', minimum: 10 });

function clean(input, limit) {
  if (typeof input !== 'string') return '';
  const value = input.trim();
  return value.length <= limit && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value) ? value : '';
}

export function validateQuote(input) {
  if (!input || typeof input !== 'object') return null;
  const { id, product, quantity, model, technique, printSides } = input;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return null;
  const selected = catalog.get(product);
  if (!selected || !Number.isInteger(quantity) || quantity < selected.minimum || quantity > 10000) return null;
  const name = clean(input.name, 100);
  const email = clean(input.email, 254).toLowerCase();
  const details = clean(input.details, 2000);
  if (!name || /\n/.test(name) || !/^[^\s@<>(),;:\\"]+@[^\s@<>(),;:\\"]+\.[^\s@<>(),;:\\"]+$/.test(email)) return null;
  if (input.details != null && (typeof input.details !== 'string' || (input.details.trim() && !details))) return null;

  let variant;
  if (typeof model === 'string') {
    if (product === 'Gorras' && Object.hasOwn(capModels, model)) variant = capModels[model].name;
    if (product === 'Termos' && Object.hasOwn(tumblerModels, model)) variant = tumblerModels[model].name;
  }
  return { id, name, email, product: selected.name, quantity, details, variant,
    technique: product === 'Termos' ? tumblerTechniques.get(technique) : undefined,
    print: printLabels.get(printSides) };
}

export async function openQuotes(directory, { key, sender, recipient, base }) {
  const file = join(directory, 'quotes.sqlite');
  await (await open(file, 'a', 0o600)).close();
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS quotes (id TEXT PRIMARY KEY, email TEXT NOT NULL, received_at TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS quote_received_idx ON quotes(received_at);
    CREATE INDEX IF NOT EXISTS quote_email_idx ON quotes(email, received_at);
    CREATE TABLE IF NOT EXISTS verified_quotes (quote_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS quote_mail (
      quote_id TEXT NOT NULL, kind TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      sent INTEGER NOT NULL DEFAULT 0, next_attempt TEXT, PRIMARY KEY (quote_id, kind)
    );
  `);
  const existing = db.prepare('SELECT EXISTS(SELECT 1 FROM verified_quotes WHERE quote_id = ?) AS verified FROM quotes WHERE id = ?');
  const markVerified = db.prepare('INSERT INTO verified_quotes (quote_id) VALUES (?)');
  const count = db.prepare('SELECT count(*) AS total FROM quotes WHERE received_at > ?');
  const byEmail = db.prepare('SELECT count(*) AS total FROM quotes WHERE email = ? AND received_at > ?');
  const insert = db.prepare('INSERT INTO quotes (id, email, received_at, payload) VALUES (?, ?, ?, ?)');
  const enqueue = db.prepare("INSERT INTO quote_mail (quote_id, kind) VALUES (?, 'tienda'), (?, 'cliente')");
  const due = db.prepare(`
    SELECT quote_id, kind, attempts, payload FROM quote_mail JOIN quotes ON quotes.id = quote_mail.quote_id
    WHERE EXISTS (SELECT 1 FROM verified_quotes WHERE verified_quotes.quote_id = quote_mail.quote_id)
      AND sent = 0 AND (next_attempt IS NULL OR next_attempt <= ?) ORDER BY quotes.received_at LIMIT 10
  `);
  const sent = db.prepare('UPDATE quote_mail SET sent = 1 WHERE quote_id = ? AND kind = ?');
  const retry = db.prepare('UPDATE quote_mail SET attempts = ?, next_attempt = ? WHERE quote_id = ? AND kind = ?');
  const configured = Boolean(key && sender && recipient);
  let delivering = false;

  function accept(quote) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = existing.get(quote.id, quote.id);
      if (previous) {
        db.exec('COMMIT');
        return Boolean(previous.verified);
      }
      const now = Date.now();
      if (count.get(new Date(now - 600000).toISOString()).total >= 30 ||
          byEmail.get(quote.email, new Date(now - 3600000).toISOString()).total >= 3) {
        db.exec('ROLLBACK');
        return false;
      }
      insert.run(quote.id, quote.email, new Date(now).toISOString(), JSON.stringify(quote));
      markVerified.run(quote.id);
      enqueue.run(quote.id, quote.id);
      db.exec('COMMIT');
      return true;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function messageFor(quote, kind) {
    if (kind === 'cliente') {
      return {
        from: sender, to: [quote.email], reply_to: recipient,
        subject: 'Myckprints recibió tu solicitud de cotización',
        html: brandedEmailFrame(base, `
          <p style="margin:0 0 10px;color:#087297;font-size:13px;font-weight:bold">COTIZACIÓN RECIBIDA</p>
          <h1 style="margin:0 0 14px;font-size:28px;line-height:1.15">¡Gracias por escribirnos!</h1>
          <p style="margin:0 0 18px;line-height:1.55">Recibimos tu solicitud. Pronto nos pondremos en contacto contigo para revisar los detalles de tu proyecto.</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff8d8;border:1px solid #f1e8bc;border-radius:8px">
            <tr><td style="padding:14px;line-height:1.5">
              <strong>Tu solicitud</strong><br>${escapeHtml(quote.product)} · ${escapeHtml(quote.quantity)} piezas
            </td></tr>
          </table>
          <p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#514a44">Si quieres agregar algún detalle, responde a este correo.</p>
        `),
        text: `Recibimos tu solicitud de cotización. Pronto nos pondremos en contacto contigo para revisar los detalles.\n\nSi quieres agregar algún detalle, responde a este correo.\n\nGracias por escribir a Myckprints.\n${base.origin}`,
      };
    }
    return {
      from: sender, to: [recipient], reply_to: quote.email,
      subject: 'Myckprints · Nueva solicitud de cotización',
      text: [
        `Nombre: ${quote.name}`, `Correo: ${quote.email}`, `Producto: ${quote.product}`,
        `Cantidad: ${quote.quantity} piezas`,
        quote.variant && `Modelo: ${quote.variant}`,
        quote.technique && `Técnica: ${quote.technique}`,
        quote.print && `Impresión: ${quote.print}`,
        quote.details && `Detalles: ${quote.details}`,
        '', `Referencia: ${quote.id}`,
      ].filter(Boolean).join('\n'),
    };
  }

  async function flush() {
    if (!configured || delivering) return;
    delivering = true;
    try {
      for (const row of due.all(new Date().toISOString())) {
        const { quote_id: id, kind, attempts, payload } = row;
        try {
          await sendResendEmail(key, `myckprints-cotizacion/${kind}-${id}`, messageFor(JSON.parse(payload), kind));
          sent.run(id, kind);
        } catch (error) {
          console.warn('Correo de cotización:', id, kind, error.message);
          const delay = Math.min(60, 2 ** Math.min(attempts, 6));
          retry.run(attempts + 1, new Date(Date.now() + delay * 60000).toISOString(), id, kind);
        }
      }
    } finally {
      delivering = false;
    }
  }
  return { accept, configured, flush };
}
