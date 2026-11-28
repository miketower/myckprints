const filter = document.querySelector('#order-filter');
const refresh = document.querySelector('#order-refresh');
const note = document.querySelector('#order-note');
const table = document.querySelector('#orders-table');
const rows = document.querySelector('#order-rows');
const pagination = document.querySelector('#order-pagination');
const previous = document.querySelector('#order-prev');
const next = document.querySelector('#order-next');
const email = document.querySelector('#email-config');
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
    const items = data.orders.map((order) => {
      const row = document.createElement('tr');
      const values = [
        date.format(new Date(order.createdAt)),
        order.id,
        [order.product, order.color, order.finish].filter(Boolean).join(' · '),
        order.quantity,
        money.format(order.total),
        `${order.provider} · ${statusLabels[order.status]}`,
        order.emailState || '—',
      ];
      for (const value of values) {
        const cell = row.insertCell();
        cell.textContent = value;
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

filter.addEventListener('change', () => { page = 1; loadOrders(); });
refresh.addEventListener('click', loadOrders);
previous.addEventListener('click', () => { page--; loadOrders(); });
next.addEventListener('click', () => { page++; loadOrders(); });
loadOrders();
