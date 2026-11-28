import { checkoutProducts, printLabels, tumblerTechniques } from './pricing.js';

const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

export function orderDetails(order) {
  const product = checkoutProducts.get(order.product)?.name ?? order.product;
  return {
    id: order.id,
    status: order.status,
    createdAt: order.createdAt,
    product: [product, order.model].filter(Boolean).join(' '),
    finish: order.technique ? tumblerTechniques.get(order.technique) : printLabels.get(order.printSides),
    color: order.color,
    quantity: order.quantity,
    total: order.total,
    provider: order.provider === 'paypal' ? 'PayPal' : 'Mercado Pago',
  };
}

export function createOrderAlerts(store, base, { key, sender, recipient }) {
  const configured = Boolean(key && sender && recipient);
  let delivering = false;

  async function flush() {
    if (!configured || delivering) return;
    delivering = true;
    try {
      for (const { order, attempts } of store.dueForEmail(new Date().toISOString())) {
        try {
          const item = orderDetails(order);
          const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': `myckprints-sandbox/${item.id}`,
            },
            body: JSON.stringify({
              from: sender,
              to: [recipient],
              subject: 'Myckprints · Pedido de prueba pagado',
              text: [
                `Referencia: ${item.id}`,
                `Producto: ${item.product}`,
                `Cantidad: ${item.quantity}`,
                `Personalización: ${item.finish || '—'}`,
                `Color: ${item.color || '—'}`,
                `Total: ${money.format(item.total)} MXN`,
                `Proveedor: ${item.provider}`,
                '',
                `Panel: ${new URL('/admin/pedidos', base).href}`,
              ].join('\n'),
            }),
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          store.markEmailSent(item.id);
        } catch (error) {
          console.warn('Aviso de pedido:', order.id, error.message);
          const delay = Math.min(60, 2 ** Math.min(attempts, 6));
          store.retryEmail(order.id, attempts + 1, new Date(Date.now() + delay * 60000).toISOString());
        }
      }
    } finally {
      delivering = false;
    }
  }

  return { configured, flush };
}
