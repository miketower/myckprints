import { clearPaidCartItems } from './cart-store.js';
const callback = new URLSearchParams(window.location.search);
const id = callback.get('pedido');
const token = callback.get('token');
const canceled = callback.get('cancelado') === '1';
const modeNotice = document.querySelector('#checkout-mode');
const result = document.querySelector('#checkout-result');
const reference = document.querySelector('#checkout-reference');
const timeline = document.querySelector('#checkout-timeline');
const stages = [...timeline.querySelectorAll('li')];
const stageIndexes = { recibido: 1, en_preparacion: 2, enviado: 3, entregado: 4 };
const date = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Mexico_City',
});

function renderTimeline(order) {
  const { stage, receivedAt, paidAt, preparingAt, shippedAt, deliveredAt } = order.tracking ?? {};
  const dates = [receivedAt, paidAt, preparingAt, shippedAt, deliveredAt];
  const current = order.status === 'pagado' ? stageIndexes[stage] ?? 1 : 1;
  for (const [index, step] of stages.entries()) {
    const failed = order.status === 'no_aprobado' && index === 1;
    const complete = index < current || (index === current && order.status === 'pagado' && (index === 1 || index === 4));
    step.dataset.state = failed ? 'failed' : complete ? 'complete' : index === current ? 'current' : 'pending';
    if (index === current) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
    step.querySelector('.tracking-marker').textContent = failed ? '×' : complete ? '✓' : String(index + 1);
    const timestamp = new Date(dates[index] || '');
    const when = Number.isNaN(timestamp.getTime()) ? '' : date.format(timestamp);
    const label = failed ? 'Pago no aprobado'
      : index === current && order.status === 'pendiente' ? 'Por confirmar'
      : index === current && !complete ? 'Estado actual'
      : complete ? 'Completado'
      : 'Pendiente';
    step.querySelector('.tracking-meta').textContent = [label, when && (complete || index === current) ? when : ''].filter(Boolean).join(' · ');
  }
  timeline.hidden = false;
}
const refresh = document.querySelector('#checkout-refresh');
const design = document.querySelector('#checkout-design');

async function checkStatus() {
  refresh.disabled = true;
  timeline.hidden = true;
  result.textContent = 'Consultando el pago…';
  try {
    const url = new URL('api/checkout/status', window.location.href);
    const options = { cache: 'no-store' };
    if (token && !canceled) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify({ id, token });
    } else {
      url.searchParams.set('pedido', id);
    }
    const response = await fetch(url, options);
    const order = await response.json();
    if (!response.ok) throw new Error(order.error);
    modeNotice.hidden = order.mode !== 'sandbox';
    reference.textContent = `${order.folio ? 'Folio Myckprints' : 'Referencia del pedido'}: ${order.folio || order.id}`;
    reference.hidden = false;
    renderTimeline(order);
    if (order.status === 'pagado') {
      clearPaidCartItems(id).catch(() => {});
      result.textContent = order.mode === 'sandbox'
        ? 'Pago de prueba confirmado. Los estados de preparación y envío son de demostración.'
        : 'Pago confirmado. Aquí puedes consultar la preparación y el envío de tu pedido.';
      if (order.designSaved) {
        result.textContent += ' Tus archivos de diseño quedaron asociados al pedido.';
      } else {
        const link = new URL(design.href);
        link.searchParams.set('text', `Hola, Myckprints. Quiero compartir el diseño para el pedido ${order.folio || order.id}.`);
        design.href = link.href;
        design.hidden = false;
      }
    } else if (order.status === 'no_aprobado') {
      result.textContent = 'El proveedor no aprobó el pago.';
    } else {
      result.textContent = canceled ? 'Saliste de la pantalla de pago. El proveedor aún no confirma un pago.' : 'El pago todavía está pendiente de confirmación.';
    }
  } catch (error) {
    result.textContent = error.message || 'No se pudo consultar el pedido.';
  } finally {
    refresh.disabled = false;
  }
}

if (id) {
  refresh.addEventListener('click', checkStatus);
  checkStatus();
} else {
  result.textContent = 'Falta la referencia del pedido.';
  refresh.hidden = true;
}
