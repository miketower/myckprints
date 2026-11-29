const filter = document.querySelector('#order-filter');
const refresh = document.querySelector('#order-refresh');
const note = document.querySelector('#order-note');
const table = document.querySelector('#orders-table');
const rows = document.querySelector('#order-rows');
const pagination = document.querySelector('#order-pagination');
const previous = document.querySelector('#order-prev');
const next = document.querySelector('#order-next');
const email = document.querySelector('#email-config');
const designDialog = document.querySelector('#order-design-dialog');
const designPictures = document.querySelector('#design-pictures');
const closeDesign = document.querySelector('#order-design-close');
const customerDetails = document.querySelector('#customer-details');
const fulfillmentControls = document.querySelector('#fulfillment-controls');
const fulfillmentSelect = document.querySelector('#fulfillment-select');
const fulfillmentSave = document.querySelector('#fulfillment-save');
const fulfillmentStatus = document.querySelector('#fulfillment-status');
let selectedOrder;
const sideLabels = { frente: 'Frente', reverso: 'Reverso' };
const statusLabels = { pendiente: 'Pendiente', pagado: 'Pagado', no_aprobado: 'No aprobado' };
const date = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' });
const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
let page = 1;
let latest = 0;

async function loadOrders() {
  const request = ++latest;
  const params = new URLSearchParams({ pagina: page });
  if (filter.value) params.set('estado', filter.value);
  note.textContent = 'Cargando pedidos…';
  try {
    const response = await fetch(`/api/admin/pedidos?${params}`, { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (request !== latest) return;
    email.hidden = data.emailConfigured;
    document.querySelector('.notice').textContent = data.mode === 'sandbox' ? 'Myckprints · Sandbox' : 'Myckprints';
    const items = data.orders.map((order) => {
      const row = document.createElement('tr');
      const shipping = order.shippingAddress;
      const shippingText = shipping
        ? [shipping.name, shipping.address, [shipping.city, shipping.region, shipping.postal, shipping.country].join(', ')].join('\n')
        : order.hasCustomer ? 'Disponible al confirmar el pago' : 'Sin dirección registrada';
      const values = [
        date.format(new Date(order.createdAt)),
        order.folio || order.id,
        [order.product, order.color, order.finish].filter(Boolean).join(' · '),
        shippingText,
        order.quantity,
        money.format(order.total),
        `${order.provider} · ${statusLabels[order.status]}`,
        `Tienda: ${order.emailState || '—'} · Comprador: ${order.buyerEmailState || '—'}`,
      ];
      for (const [index, value] of values.entries()) {
        const cell = row.insertCell();
        cell.textContent = value;
        if (index === 3) cell.className = 'order-shipping';
      }
      const designCell = row.insertCell();
      if (order.designSides.length || order.hasCustomer) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button outline small';
        button.textContent = order.hasCustomer ? 'Ver pedido' : 'Ver diseño';
        button.addEventListener('click', () => showDesign(order));
        designCell.append(button);
      } else {
        designCell.textContent = 'Sin archivos';
      }
      return row;
    });
    rows.replaceChildren(...items);
    table.hidden = items.length === 0;
    note.textContent = items.length ? '' : 'No hay pedidos para este filtro.';
    pagination.hidden = page === 1 && !data.hasMore;
    previous.disabled = page === 1;
    next.disabled = !data.hasMore;
    document.querySelector('#order-page').textContent = `Página ${page}`;
  } catch {
    if (request !== latest) return;
    table.hidden = true;
    pagination.hidden = true;
    note.textContent = 'No se pudieron consultar los pedidos. Intenta de nuevo.';
  }
}

async function showDesign(order) {
  selectedOrder = order;
  customerDetails.hidden = true;
  customerDetails.textContent = '';
  fulfillmentControls.hidden = true;
  fulfillmentSave.disabled = false;
  fulfillmentStatus.textContent = '';
  document.querySelector('#design-reference').textContent = `${order.product} · ${order.folio || order.id}`;
  const pictures = order.designSides.map((side) => {
    const panel = document.createElement('section');
    panel.className = 'order-preview';
    const heading = document.createElement('h3');
    const [index, key] = side.includes('-') ? side.split('-') : [null, side];
    const line = index !== null ? order.items?.[Number(index)] : null;
    heading.textContent = line ? `${line.title} · ${sideLabels[key]}` : sideLabels[key];
    const path = `/api/admin/pedidos/${encodeURIComponent(order.id)}/${encodeURIComponent(side)}`;
    const image = document.createElement('img');
    image.src = `${path}/preview`;
    image.alt = `Vista previa · ${heading.textContent}`;
    image.width = image.height = 600;
    const actions = document.createElement('div');
    actions.className = 'actions';
    const enlarge = document.createElement('a');
    enlarge.className = 'button outline small';
    enlarge.href = image.src;
    enlarge.target = '_blank';
    enlarge.rel = 'noopener';
    enlarge.textContent = 'Ampliar vista';
    const original = document.createElement('a');
    original.className = 'button dark small';
    original.href = `${path}/original`;
    original.textContent = 'Descargar original';
    actions.append(enlarge, original);
    panel.append(heading, image, actions);
    return panel;
  });
  const breakdown = document.querySelector('#order-line-items');
  breakdown.replaceChildren();
  for (const line of order.items ?? []) {
    const li = document.createElement('li');
    li.textContent = `${line.quantity} × ${line.title} · ${line.color} · ${line.finish} · ${money.format(line.quantity * line.unit)}`;
    breakdown.append(li);
  }
  breakdown.hidden = !order.items;
  designPictures.replaceChildren(...pictures);
  designDialog.showModal();
  if (!order.hasCustomer) return;
  fulfillmentStatus.textContent = 'Cargando datos de envío…';
  try {
    const response = await fetch(`/api/admin/pedidos/${encodeURIComponent(order.id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const { customer, fulfillment } = await response.json();
    if (selectedOrder !== order) return;
    if (customer) {
      customerDetails.textContent = [
        customer.name, customer.email, customer.address,
        [customer.city, customer.region, customer.postal, customer.country].join(', '),
      ].join('\n');
      customerDetails.hidden = false;
    }
    fulfillmentSelect.value = fulfillment || 'recibido';
    fulfillmentControls.hidden = order.status !== 'pagado';
    fulfillmentStatus.textContent = '';
  } catch {
    if (selectedOrder === order) fulfillmentStatus.textContent = 'No se pudieron consultar los datos de envío.';
  }
}

fulfillmentSave.addEventListener('click', async () => {
  const order = selectedOrder;
  if (!order) return;
  fulfillmentSave.disabled = true;
  fulfillmentStatus.textContent = 'Guardando…';
  try {
    const response = await fetch(`/api/admin/pedidos/${encodeURIComponent(order.id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fulfillment: fulfillmentSelect.value }),
    });
    const data = await response.json();
    if (selectedOrder !== order) return;
    if (!response.ok) throw new Error(data.error);
    fulfillmentSelect.value = data.fulfillment;
    fulfillmentStatus.textContent = 'Estado actualizado.';
  } catch (error) {
    if (selectedOrder === order) fulfillmentStatus.textContent = error.message || 'No se pudo guardar el estado.';
  } finally {
    if (selectedOrder === order) fulfillmentSave.disabled = false;
  }
});

closeDesign.addEventListener('click', () => designDialog.close());
designDialog.addEventListener('close', () => {
  selectedOrder = null;
  designPictures.replaceChildren();
  customerDetails.textContent = '';
});
filter.addEventListener('change', () => { page = 1; loadOrders(); });
refresh.addEventListener('click', loadOrders);
previous.addEventListener('click', () => { page--; loadOrders(); });
next.addEventListener('click', () => { page++; loadOrders(); });
loadOrders();
