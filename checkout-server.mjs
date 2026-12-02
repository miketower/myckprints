import { paymentMode } from './payment-mode.mjs';
import { openQuotes, validateQuote } from './quotes.mjs';
import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capModels, checkoutProducts, poloColors, printLabels, tumblerModels, tumblerTechniques, unitPrice } from './pricing.js';

import { openOrders, orderStatuses } from './orders-store.mjs';
import { createOrderAlerts, orderDetails } from './order-alerts.mjs';
import { cartLimit, cartUploadLimit } from './cart-store.js';
import { fulfillmentLabels, validateCustomer } from './checkout-customer.mjs';
import { artworkPath, artworkRequestLimit, readArtwork, removeArtwork, saveArtwork } from './order-artwork.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const base = new URL(process.env.CHECKOUT_BASE_URL || `http://localhost:${port}/`);
if (!['https:', 'http:'].includes(base.protocol) || (base.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(base.hostname)) || base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
  throw new Error('CHECKOUT_BASE_URL debe ser un origen HTTPS o localhost para pruebas.');
}
const {
  mode, live, mpToken, mpReady, paypalId, paypalSecret, paypalReady, mpApi, paypalApi,
  mpCheckoutHosts, paypalCheckoutHosts, mpWebhookSecret, paypalWebhookId,
} = paymentMode(process.env, base);

const configuredOrdersDir = process.env.CHECKOUT_ORDER_DIR;
const dataDir = resolve(configuredOrdersDir || resolve(homedir(), '.myckprints'));
const ordersDir = live ? resolve(dataDir, 'live') : dataDir;
const legacyDir = live || configuredOrdersDir ? undefined : resolve(root, '.checkout-orders');
const artworkDir = ordersDir;
const store = await openOrders(ordersDir, legacyDir);
const alerts = createOrderAlerts(store, base, {
  key: process.env.RESEND_API_KEY,
  sender: process.env.ORDERS_EMAIL_FROM,
  recipient: process.env.ORDERS_EMAIL_TO,
  sandbox: !live,
});
const quotes = await openQuotes(dataDir, {
  key: process.env.RESEND_API_KEY,
  sender: process.env.ORDERS_EMAIL_FROM,
  recipient: process.env.QUOTES_EMAIL_TO || 'hello@monstercloudhub.com',
  base,
});
const turnstileSiteKey = process.env.QUOTES_TURNSTILE_SITE_KEY;
const turnstileSecret = process.env.QUOTES_TURNSTILE_SECRET_KEY;
const quotesAvailable = Boolean(quotes.configured && turnstileSiteKey && turnstileSecret);

async function verifyQuoteChallenge(token, id) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: turnstileSecret, response: token, idempotency_key: id }),
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    return result.success === true && result.hostname === base.hostname && result.action === 'cotizacion';
  } catch (error) {
    console.warn('Verificación de cotizaciones:', error.name);
    throw new CheckoutError(503, 'No pudimos verificar tu solicitud. Intenta de nuevo o escríbenos por WhatsApp.');
  }
}

function sendQuoteEmails() {
  if (!quotesAvailable) return;
  quotes.flush().catch((error) => console.error('Correos de cotización:', error.message));
}

const adminPassword = process.env.ORDERS_ADMIN_PASSWORD;
const adminUser = process.env.ORDERS_ADMIN_USER || 'admin';
const credentialHash = (value) => createHash('sha256').update(value).digest();
const adminHash = adminPassword && credentialHash(`${adminUser}:${adminPassword}`);
const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const staticFiles = new Set(['index.html', 'privacidad.html', 'mockup.html', 'mockup.css', 'mockup.js', 'site.js', 'styles.css', 'pricing.js', 'checkout.html', 'checkout.js', 'checkout-tracking.css', 'pedidos-admin.js', 'carrito.html', 'carrito.js', 'cart-store.js', 'shipping-mexico.js', 'assets/logo-mercadopago.svg', 'assets/logo-paypal.svg']);
const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

class CheckoutError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function providerRequest(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!response.ok) {
    throw new Error(`El proveedor respondió HTTP ${response.status}`);
  }
  return response.json();
}

async function paypalToken() {
  const credentials = Buffer.from(`${paypalId}:${paypalSecret}`).toString('base64');
  const result = await providerRequest(`${paypalApi}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  return result.access_token;
}

function returnUrl(order, canceled = false) {
  const url = new URL('/checkout.html', base);
  url.searchParams.set('pedido', order.id);
  if (canceled) url.searchParams.set('cancelado', '1');
  return url.href;
}

function approvalUrl(value, hosts) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port) {
    throw new Error('URL de aprobación inesperada.');
  }
  return url.href;
}

async function createPayment(order, lines, shipping) {
  const items = lines.map(({ product, title, finish, quantity, unit }) => ({
    id: product, title: `${title} · ${finish}`, quantity, unit_price: unit, currency_id: 'MXN',
  }));
  if (order.provider === 'mercadopago') {
    const data = await providerRequest(`${mpApi}/checkout/preferences`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mpToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        external_reference: order.id,
        ...(live && { auto_return: 'approved' }),
        ...(mpWebhookSecret && { notification_url: new URL('/api/webhooks/mercadopago?source_news=webhooks', base).href }),
        items: [...items, { id: 'envio', title: 'Envío', quantity: 1, unit_price: shipping, currency_id: 'MXN' }],
        back_urls: { success: returnUrl(order), pending: returnUrl(order), failure: returnUrl(order) },
      }),
    });
    return { providerId: data.id, url: approvalUrl(live ? data.init_point : data.sandbox_init_point, mpCheckoutHosts) };
  }

  const token = await paypalToken();
  const data = await providerRequest(`${paypalApi}/v2/checkout/orders`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': order.id },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: order.id,
        description: order.items ? 'Pedido combinado Myckprints' : `${order.quantity} × ${items[0].title} · Envío incluido`,
        amount: {
          currency_code: 'MXN', value: order.total.toFixed(2),
          breakdown: {
            item_total: { currency_code: 'MXN', value: (order.total - shipping).toFixed(2) },
            shipping: { currency_code: 'MXN', value: shipping.toFixed(2) },
          },
        },
        items: items.map(({ title, quantity, unit_price }) => ({
          name: title, quantity: String(quantity), unit_amount: { currency_code: 'MXN', value: unit_price.toFixed(2) },
        })),
      }],
      payment_source: { paypal: { experience_context: {
        user_action: 'PAY_NOW', return_url: returnUrl(order), cancel_url: returnUrl(order, true),
      } } },
    }),
  });
  const approve = data.links.find(({ rel }) => rel === 'payer-action' || rel === 'approve');
  return { providerId: data.id, url: approvalUrl(approve?.href, paypalCheckoutHosts) };
}

function matchesPayment(order, amount, currency) {
  return currency === 'MXN' && Number(amount) === order.total;
}

async function verifyMercadoPago(order) {
  const url = new URL('/v1/payments/search', mpApi);
  url.searchParams.set('external_reference', order.id);
  url.searchParams.set('sort', 'date_created');
  url.searchParams.set('criteria', 'desc');
  const { results } = await providerRequest(url, { headers: { Authorization: `Bearer ${mpToken}` } });
  const payments = results.filter((payment) => payment.external_reference === order.id &&
    payment.live_mode === live && matchesPayment(order, payment.transaction_amount, payment.currency_id));
  if (payments.some(({ status }) => status === 'approved')) return 'pagado';
  if (payments.some(({ status }) => ['pending', 'in_process', 'in_mediation', 'authorized'].includes(status))) return 'pendiente';
  if (payments.length) return 'no_aprobado';
  return 'pendiente';
}

async function verifyPayPal(order, capture) {
  const authorization = { Authorization: `Bearer ${await paypalToken()}` };
  const url = `${paypalApi}/v2/checkout/orders/${encodeURIComponent(order.providerId)}`;
  let data = await providerRequest(url, { headers: authorization });
  const expectedUnit = data.purchase_units?.find(({ reference_id }) => reference_id === order.id);
  if (data.id !== order.providerId || !expectedUnit ||
      !matchesPayment(order, expectedUnit.amount?.value, expectedUnit.amount?.currency_code)) {
    throw new Error('Pedido de PayPal inesperado.');
  }
  if (capture && data.status === 'APPROVED') {
    data = await providerRequest(`${url}/capture`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json', 'PayPal-Request-Id': `capture-${order.id}`, Prefer: 'return=representation' },
      body: '{}',
    });
  }
  const unit = data.purchase_units?.find(({ reference_id }) => reference_id === order.id);
  if (data.id !== order.providerId || !unit) throw new Error('Pedido de PayPal inesperado.');
  const payments = unit.payments?.captures || [];
  if (payments.some((payment) => payment.status === 'COMPLETED' &&
    matchesPayment(order, payment.amount?.value, payment.amount?.currency_code))) return 'pagado';
  if (data.status === 'VOIDED' || payments.some(({ status }) => status === 'DECLINED' || status === 'FAILED')) return 'no_aprobado';
  return 'pendiente';
}

async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) {
    throw new CheckoutError(413, 'La solicitud supera el tamaño permitido.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new CheckoutError(413, 'La solicitud supera el tamaño permitido.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request, limit = 8192) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new CheckoutError(415, 'Envía datos JSON.');
  const body = await readBody(request, limit);
  try {
    return JSON.parse(body.toString());
  } catch {
    throw new CheckoutError(400, 'La solicitud no es válida.');
  }
}

async function readCheckout(request, limit = artworkRequestLimit) {
  const type = request.headers['content-type'];
  if (!type?.startsWith('multipart/form-data;')) throw new CheckoutError(415, 'Adjunta el diseño desde el editor.');
  const body = await readBody(request, limit);
  try {
    const form = await new Response(body, { headers: { 'Content-Type': type } }).formData();
    const order = form.get('order');
    if (typeof order !== 'string' || order.length > 8192) throw new Error();
    return { form, input: JSON.parse(order) };
  } catch {
    throw new CheckoutError(400, 'No se pudo leer el pedido y sus archivos.');
  }
}

function json(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

function loadOrder(id) {
  const order = typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && store.get(id);
  if (!order) throw new CheckoutError(404, 'Pedido no encontrado.');
  return order;
}

function requireAdmin(request, response) {
  if (!adminHash) throw new CheckoutError(404, 'Página no encontrada.');
  if (!localAddresses.has(request.socket.remoteAddress) ||
      (base.protocol === 'https:' && request.headers['x-forwarded-proto'] !== 'https')) {
    throw new CheckoutError(403, 'Abre el panel desde el dominio HTTPS configurado.');
  }
  const authorization = request.headers.authorization || '';
  if (authorization.startsWith('Basic ') &&
      timingSafeEqual(credentialHash(Buffer.from(authorization.slice(6), 'base64')), adminHash)) {
    return true;
  }
  response.setHeader('WWW-Authenticate', 'Basic realm="Myckprints Pedidos", charset="UTF-8"');
  json(response, 401, { error: 'Inicia sesión para consultar los pedidos.' });
  return false;
}

function sendAlerts() {
  alerts.flush().catch((error) => console.error('Avisos de pedidos:', error.message));
}

const statusChecks = new Map();

async function checkOrder(order, capture) {
  const existing = statusChecks.get(order.id);
  if (existing) {
    await existing;
    return checkOrder(await loadOrder(order.id), capture);
  }
  if (order.status === 'pagado') return order.status;

  const lookup = (async () => {
    const status = order.provider === 'mercadopago'
      ? await verifyMercadoPago(order)
      : await verifyPayPal(order, capture);
    if (status === order.status) return status;
    const recorded = store.updateStatus(order, status);
    if (recorded === 'pagado') sendAlerts();
    return recorded;
  })();
  statusChecks.set(order.id, lookup);
  try {
    return await lookup;
  } finally {
    statusChecks.delete(order.id);
  }
}

let checkingPending = false;
async function maintainOrders() {
  sendAlerts();
  if (checkingPending) return;
  checkingPending = true;
  try {
    const now = Date.now();
    const since = new Date(now - 7 * 86400000).toISOString();
    const before = new Date(now - 10 * 60000).toISOString();
    for (const order of store.dueForCheck(since, before, mpReady, paypalReady)) {
      store.markChecked(order.id, new Date().toISOString());
      try {
        // PayPal is only captured after its API reports buyer approval.
        await checkOrder(order, true);
      } catch (error) {
        console.warn('Reconsulta de pedido:', order.id, error.message);
      }
    }
  } finally {
    checkingPending = false;
  }
}

function validateLine(input) {
  const { product, quantity, color, model, technique, printSides = 'frente' } = input || {};
  const pricing = checkoutProducts.get(product);
  if (!pricing) throw new CheckoutError(400, 'Este producto aún no está disponible para pagos.');
  if (!Number.isInteger(quantity) || quantity < pricing.minimum || quantity > 10000) {
    throw new CheckoutError(400, `Selecciona entre ${pricing.minimum} y 10,000 piezas.`);
  }
  const capModel = product === 'gorras' && typeof model === 'string' && Object.hasOwn(capModels, model) ? capModels[model] : null;
  if (product === 'gorras' && (!capModel || printSides !== 'frente')) {
    throw new CheckoutError(400, 'Selecciona el modelo DKPS 600 o 601 con impresión frontal.');
  }
  const tumbler = product === 'termos' && typeof model === 'string' && Object.hasOwn(tumblerModels, model) ? tumblerModels[model] : null;
  if (product === 'termos' && (!tumbler || !tumblerTechniques.has(technique) || printSides !== 'frente')) {
    throw new CheckoutError(400, 'Selecciona un modelo de termo y una técnica de personalización frontal.');
  }
  if (!printLabels.has(printSides)) throw new CheckoutError(400, 'Selecciona los lados a imprimir.');
  const colorOptions = capModel?.colors ?? tumbler?.colors ?? pricing.colors ?? (product === 'playeras-polo' ? poloColors : null);
  const validColor = typeof color === 'string' &&
    (colorOptions ? Object.hasOwn(colorOptions, color) : /^[A-Z]{2,3}$/.test(color));
  if (tumbler && !validColor) throw new CheckoutError(400, 'Selecciona un color disponible para el termo.');
  if (capModel && !validColor) throw new CheckoutError(400, 'Selecciona un color disponible para el modelo de gorra.');
  if (colorOptions && color != null && !validColor) {
    throw new CheckoutError(400, 'Selecciona un color disponible para el producto.');
  }
  const variant = capModel ? model : tumbler?.name;
  return {
    product, title: variant ? `${pricing.name} ${variant}` : pricing.name, quantity, printSides,
    ...(variant && { model: variant }),
    ...(tumbler && { technique }),
    finish: (tumbler ? tumblerTechniques.get(technique) : printLabels.get(printSides)),
    color: validColor ? color : (pricing.defaultColor ?? (product === 'playeras' ? 'BK' : 'WH')),
    unit: unitPrice(tumbler ?? pricing, printSides),
    shipping: pricing.shipping,
  };
}

function verifyMercadoPagoSignature(request, id) {
  const signature = Object.fromEntries((request.headers['x-signature'] || '').split(',').map((part) => part.trim().split('=')));
  const requestId = request.headers['x-request-id'];
  if (!requestId || !/^\d+$/.test(signature.ts || '') || !/^[a-f0-9]{64}$/i.test(signature.v1 || '')) return false;
  const signed = `id:${id};request-id:${requestId};ts:${signature.ts};`;
  const expected = createHmac('sha256', mpWebhookSecret).update(signed).digest();
  return timingSafeEqual(Buffer.from(signature.v1, 'hex'), expected);
}

async function mercadoPagoWebhook(request, url) {
  if (!mpReady || !mpWebhookSecret) throw new CheckoutError(404, 'Notificación no configurada.');
  const event = await readJson(request, 128 * 1024);
  if ((event?.type ?? url.searchParams.get('type')) !== 'payment') return;
  const id = url.searchParams.get('data.id');
  if (!id || !/^\d+$/.test(id) || !verifyMercadoPagoSignature(request, id)) {
    throw new CheckoutError(403, 'Firma de notificación inválida.');
  }
  const payment = await providerRequest(`${mpApi}/v1/payments/${id}`, {
    headers: { Authorization: `Bearer ${mpToken}` },
  });
  if (payment.live_mode !== live || typeof payment.external_reference !== 'string') return;
  const order = store.get(payment.external_reference);
  if (order?.provider === 'mercadopago' && matchesPayment(order, payment.transaction_amount, payment.currency_id)) {
    await checkOrder(order, false);
  }
}

async function paypalWebhook(request) {
  if (!paypalReady || !paypalWebhookId) throw new CheckoutError(404, 'Notificación no configurada.');
  const event = await readJson(request, 128 * 1024);
  const approval = event?.event_type === 'CHECKOUT.ORDER.APPROVED';
  if (!approval && event?.event_type !== 'PAYMENT.CAPTURE.COMPLETED') return;
  const fields = ['auth-algo', 'cert-url', 'transmission-id', 'transmission-sig', 'transmission-time'];
  if (fields.some((name) => typeof request.headers[`paypal-${name}`] !== 'string')) {
    throw new CheckoutError(403, 'Firma de notificación inválida.');
  }
  const signature = Object.fromEntries(fields.map((name) => [name.replaceAll('-', '_'), request.headers[`paypal-${name}`]]));
  const authorization = { Authorization: `Bearer ${await paypalToken()}`, 'Content-Type': 'application/json' };
  const verification = await providerRequest(`${paypalApi}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: authorization,
    body: JSON.stringify({ ...signature, webhook_id: paypalWebhookId, webhook_event: event }),
  });
  if (verification.verification_status !== 'SUCCESS') throw new CheckoutError(403, 'Firma de notificación inválida.');
  const providerId = approval ? event.resource?.id : event.resource?.supplementary_data?.related_ids?.order_id;
  const order = typeof providerId === 'string' && store.getByProvider('paypal', providerId);
  if (order) await checkOrder(order, approval);
}

async function handle(request, response) {
  const url = new URL(request.url, base);
  const { pathname } = url;
  if (request.method === 'POST' && pathname === '/api/webhooks/mercadopago') {
    await mercadoPagoWebhook(request, url);
    return json(response, 200, { received: true });
  }
  if (request.method === 'POST' && pathname === '/api/webhooks/paypal') {
    await paypalWebhook(request);
    return json(response, 200, { received: true });
  }
  if (pathname === '/admin/pedidos' && request.method === 'GET') {
    if (!requireAdmin(request, response)) return;
    const body = await readFile(resolve(root, 'pedidos-admin.html'));
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    });
    return response.end(body);
  }
  const artworkRoute = /^\/api\/admin\/pedidos\/([a-f0-9-]{36})\/((?:[0-3]-)?(?:frente|reverso))\/(original|preview)$/.exec(pathname);
  if (artworkRoute && request.method === 'GET') {
    if (!requireAdmin(request, response)) return;
    const [, id, side, kind] = artworkRoute;
    const order = loadOrder(id);
    const design = order.designs?.[side];
    if (!design) throw new CheckoutError(404, 'No hay un diseño guardado para este lado.');
    const preview = kind === 'preview';
    const ext = preview ? 'png' : design.ext;
    const body = await readFile(artworkPath(artworkDir, id, side, kind, ext)).catch((error) => {
      if (error.code === 'ENOENT') throw new CheckoutError(404, 'Archivo de diseño no encontrado.');
      throw error;
    });
    response.writeHead(200, {
      'Content-Type': preview ? 'image/png' : design.mime,
      'Content-Disposition': `${preview ? 'inline' : 'attachment'}; filename="myckprints-${id}-${side}-${kind}.${ext}"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    });
    return response.end(body);
  }
  const orderRoute = /^\/api\/admin\/pedidos\/([a-f0-9-]{36})$/.exec(pathname);
  if (orderRoute && ['GET', 'POST'].includes(request.method)) {
    if (!requireAdmin(request, response)) return;
    const order = loadOrder(orderRoute[1]);
    if (request.method === 'GET') {
      return json(response, 200, { customer: order.customer ?? null, fulfillment: order.fulfillment ?? null });
    }
    if (request.headers.origin !== base.origin) throw new CheckoutError(403, 'Actualiza el pedido desde el panel.');
    const { fulfillment } = (await readJson(request)) || {};
    if (typeof fulfillment !== 'string' || !Object.hasOwn(fulfillmentLabels, fulfillment)) {
      throw new CheckoutError(400, 'El estado de envío no es válido.');
    }
    if (!store.setFulfillment(order.id, fulfillment)) throw new CheckoutError(409, 'El pedido debe estar pagado y contar con datos de envío.');
    return json(response, 200, { fulfillment });
  }
  if (pathname === '/api/admin/pedidos' && request.method === 'GET') {
    if (!requireAdmin(request, response)) return;
    const status = url.searchParams.get('estado');
    const page = Number(url.searchParams.get('pagina') ?? 1);
    if ((status && !orderStatuses.includes(status)) || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger((page - 1) * 50)) {
      throw new CheckoutError(400, 'El filtro o la página no son válidos.');
    }
    const rows = store.list(status || null, (page - 1) * 50);
    return json(response, 200, {
      orders: rows.slice(0, 50).map(({ order, emailState, buyerEmailState }) => {
        const { customer } = order;
        let shippingAddress = null;
        if (order.status === 'pagado' && customer) {
          const { name, address, city, region, postal, country } = customer;
          shippingAddress = { name, address, city, region, postal, country };
        }
        return {
          ...orderDetails(order),
          folio: order.folio ?? null, fulfillment: order.fulfillment ?? null,
          hasCustomer: Boolean(customer), shippingAddress,
          designSides: Object.keys(order.designs ?? {}), items: order.items ?? null, emailState, buyerEmailState,
        };
      }),
      hasMore: rows.length > 50,
      emailConfigured: alerts.configured, mode,
    });
  }
  if (pathname === '/api/cotizaciones/config' && request.method === 'GET') {
    return json(response, 200, { siteKey: quotesAvailable ? turnstileSiteKey : null });
  }
  if (pathname === '/api/cotizaciones' && request.method === 'POST') {
    const input = await readJson(request);
    if (input?.website) return json(response, 202, { received: true });
    const quote = validateQuote(input);
    if (!quote) throw new CheckoutError(400, 'Revisa el nombre, correo, producto y cantidad de tu solicitud.');
    if (!quotesAvailable) throw new CheckoutError(503, 'El correo de cotizaciones no está disponible. Escríbenos por WhatsApp.');
    if (!(await verifyQuoteChallenge(input.challengeToken, quote.id))) {
      throw new CheckoutError(403, 'Completa la verificación y vuelve a enviar tu solicitud.');
    }
    if (!quotes.accept(quote)) throw new CheckoutError(429, 'Hay demasiadas solicitudes. Intenta más tarde o escríbenos por WhatsApp.');
    sendQuoteEmails();
    return json(response, 202, { received: true });
  }
  if (pathname === '/api/checkout/config' && request.method === 'GET') {
    return json(response, 200, { mercadopago: mpReady, paypal: paypalReady, mode });
  }
  if (['/api/checkout/orders', '/api/checkout/cart'].includes(pathname) && request.method === 'POST') {
    const combined = pathname.endsWith('/cart');
    const { form, input } = await readCheckout(request, combined ? cartUploadLimit : artworkRequestLimit);
    const { provider, customer: customerInput } = input || {};
    if (!['mercadopago', 'paypal'].includes(provider)) throw new CheckoutError(400, 'Selecciona un método de pago.');
    const rawItems = combined ? input.items : [input];
    if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > cartLimit) {
      throw new CheckoutError(400, `Agrega entre 1 y ${cartLimit} productos personalizados.`);
    }
    const lines = rawItems.map(validateLine);
    if (!(provider === 'paypal' ? paypalReady : mpReady)) throw new CheckoutError(503, 'Este método de pago no está disponible.');
    const customer = validateCustomer(customerInput);
    if (!customer) throw new CheckoutError(400, 'Completa el nombre, correo y una dirección de envío válida en México.');
    const shipping = lines[0].shipping;
    const order = {
      id: randomUUID(), folio: `MYCK-${randomBytes(8).toString('hex').toUpperCase()}`,
      provider, customer,
      ...(combined ? { items: lines } : lines[0]),
      total: lines.reduce((sum, line) => sum + line.quantity * line.unit, shipping),
      status: 'pendiente', createdAt: new Date().toISOString(),
    };
    const artwork = [];
    for (const [index, line] of lines.entries()) {
      const files = await readArtwork(form, line.printSides, combined ? `${index}-` : '');
      if (!files) throw new CheckoutError(400, `Falta un diseño válido para ${line.title}.`);
      artwork.push(...files);
    }
    const designs = await saveArtwork(artworkDir, order.id, artwork);
    let payment;
    try {
      payment = await createPayment(order, lines, shipping);
      store.create({ ...order, providerId: payment.providerId, designs });
    } catch (error) {
      await removeArtwork(artworkDir, order.id);
      throw error;
    }
    return json(response, 201, { url: payment.url, id: order.id });
  }
  if (pathname === '/api/checkout/status' && ['GET', 'POST'].includes(request.method)) {
    const input = request.method === 'POST' ? await readJson(request) : { id: url.searchParams.get('pedido') };
    const order = await loadOrder(input?.id);
    if (request.method === 'POST' && (order.provider !== 'paypal' || input.token !== order.providerId)) {
      throw new CheckoutError(400, 'No se pudo verificar la aprobación de PayPal.');
    }
    const status = await checkOrder(order, request.method === 'POST');
    const recorded = store.get(order.id);
    const fulfillment = status === 'pagado' && recorded.customer ? recorded.fulfillment || 'recibido' : null;
    return json(response, 200, {
      id: order.id, status, folio: order.folio ?? null, mode,
      fulfillment: fulfillment ? fulfillmentLabels[fulfillment] : null,
      tracking: {
        stage: fulfillment,
        receivedAt: recorded.createdAt,
        paidAt: recorded.paidAt ?? null,
        preparingAt: recorded.tracking?.en_preparacion ?? null,
        shippedAt: recorded.tracking?.enviado ?? null,
        deliveredAt: recorded.tracking?.entregado ?? null,
      },
      designSaved: Boolean(order.designs),
    });
  }
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (request.method !== 'GET' || (!staticFiles.has(file) && !/^assets\/(?:mockups\/)?[a-z0-9-]+\.(?:png|webp)$/.test(file))) {
    throw new CheckoutError(404, 'Página no encontrada.');
  }
  const body = await readFile(resolve(root, file)).catch((error) => {
    if (error.code === 'ENOENT') throw new CheckoutError(404, 'Archivo no encontrado.');
    throw error;
  });
  response.writeHead(200, { 'Content-Type': contentTypes[extname(file)], 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
  response.end(body);
}

setInterval(() => {
  sendQuoteEmails();
  maintainOrders().catch((error) => console.error('Revisión de pedidos:', error.message));
}, 60000).unref();
sendAlerts();
sendQuoteEmails();
createServer((request, response) => {
  handle(request, response).catch((error) => {
    if (error instanceof CheckoutError) return json(response, error.status, { error: error.message });
    console.error('Checkout:', error.name, error.message);
    return json(response, 502, { error: 'No se pudo consultar el proveedor de pago. Intenta de nuevo en unos momentos.' });
  });
}).listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Myckprints ${mode} · puerto ${port}`));
