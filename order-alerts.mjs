import { buyerEmailHtml } from './buyer-email.mjs';
import { checkoutProducts, printLabels, tumblerTechniques } from './pricing.js';

const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

export function orderDetails(order) {
  const product = checkoutProducts.get(order.product)?.name ?? order.product;
  return {
    id: order.id,
    status: order.status,
    createdAt: order.createdAt,
    product: order.items ? `Pedido combinado · ${order.items.length} productos` : [product, order.model].filter(Boolean).join(' '),
    finish: order.technique ? tumblerTechniques.get(order.technique) : printLabels.get(order.printSides),
    color: order.color,
    quantity: order.items ? order.items.reduce((sum, line) => sum + line.quantity, 0) : order.quantity,
    total: order.total,
    provider: order.provider === 'paypal' ? 'PayPal' : 'Mercado Pago',
  };
}

export function createOrderAlerts(store, base, { key, sender, recipient }) {
  const configured = Boolean(key && sender && recipient);
  const buyerConfigured = Boolean(key && sender);
  let delivering = false;

  function messageFor(order, buyer) {
    const item = orderDetails(order);
    const summary = [
      `Folio Myckprints: ${order.folio || item.id}`,
      `Producto: ${item.product}`,
      `Cantidad: ${item.quantity}`,
      ...(order.items ? order.items.map((line) =>
        `• ${line.quantity} × ${line.title} · ${line.color} · ${line.finish} · ${money.format(line.quantity * line.unit)} MXN`)
        : [`Personalización: ${item.finish || '—'}`, `Color: ${item.color || '—'}`]),
      `Total: ${money.format(item.total)} MXN`,
      `Proveedor: ${item.provider}`,
    ];
    const url = new URL(buyer ? '/checkout.html' : '/admin/pedidos', base);
    if (buyer) url.searchParams.set('pedido', item.id);
    return {
      ...(buyer && {
        html: buyerEmailHtml({
          name: order.customer.name,
          folio: order.folio || item.id,
          lines: (order.items ?? [{ title: item.product, quantity: item.quantity, color: item.color, finish: item.finish }])
            .map(({ title, quantity, color, finish }) => ({ title, quantity, detail: [color, finish].filter(Boolean).join(' · ') })),
          total: `${money.format(item.total)} MXN`,
          provider: item.provider,
          trackingUrl: url,
        }),
      }),
      from: sender,
      to: [buyer ? order.customer.email : recipient],
      subject: buyer ? `Myckprints · Pago de prueba confirmado · ${order.folio}` : 'Myckprints · Pedido de prueba pagado',
      text: [
        ...(buyer ? [`Hola, ${order.customer.name}.`, 'Confirmamos tu pago de prueba. Tu pedido quedó registrado.', ''] : [`Referencia: ${item.id}`]),
        ...summary,
        '',
        `${buyer ? 'Seguimiento' : 'Panel'}: ${url.href}`,
        ...(buyer ? ['Este pedido de sandbox no se enviará.'] : []),
      ].join('\n'),
    };
  }

  async function deliverQueue(buyer) {
    for (const { order, attempts } of store.dueForEmail(new Date().toISOString(), buyer)) {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `myckprints-sandbox/${buyer ? 'comprador-' : ''}${order.id}`,
          },
          body: JSON.stringify(messageFor(order, buyer)),
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        store.markEmailSent(order.id, buyer);
      } catch (error) {
        console.warn(buyer ? 'Correo al comprador:' : 'Aviso de pedido:', order.id, error.message);
        const delay = Math.min(60, 2 ** Math.min(attempts, 6));
        store.retryEmail(order.id, attempts + 1, new Date(Date.now() + delay * 60000).toISOString(), buyer);
      }
    }
  }

  async function flush() {
    if (!buyerConfigured || delivering) return;
    delivering = true;
    try {
      await Promise.all([configured && deliverQueue(false), deliverQueue(true)]);
    } finally {
      delivering = false;
    }
  }

  return { configured, flush };
}
