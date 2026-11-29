import { populateShippingStates } from './shipping-mexico.js';
import { cartItems, cartUploadLimit, rememberCartPayment, removeCartItem, updateCartQuantity } from './cart-store.js';
import { capModels, checkoutProducts, printLabels, tumblerModels, tumblerTechniques, unitPrice } from './pricing.js?v=10';

const list = document.querySelector('#cart-items');
const content = document.querySelector('#cart-content');
const message = document.querySelector('#cart-message');
const status = document.querySelector('#checkout-status');
const shippingForm = document.querySelector('#shipping-form');
populateShippingStates(shippingForm.elements.region);
const providers = document.querySelectorAll('[data-payment]');
const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const shipping = checkoutProducts.get('playeras').shipping;
let availability = {};
let items = [];
let urls = [];
let busy = false;

function currentPricing(item) {
  return item.product === 'termos' ? tumblerModels[item.model] : checkoutProducts.get(item.product);
}

function refreshTotal() {
  const quantities = [...list.querySelectorAll('input')];
  const valid = quantities.every((input) => input.validity.valid);
  const subtotal = items.reduce((sum, item) => sum + item.quantity * unitPrice(currentPricing(item), item.printSides), 0);
  document.querySelector('#cart-subtotal').textContent = valid ? money.format(subtotal) : '—';
  document.querySelector('#cart-shipping').textContent = money.format(shipping);
  document.querySelector('#cart-total').value = valid ? money.format(subtotal + shipping) : '—';
  for (const provider of providers) provider.disabled = busy || !valid || !availability[provider.dataset.payment];
}

function itemCard(item, index) {
  const pricing = checkoutProducts.get(item.product);
  const model = item.product === 'termos' ? tumblerModels[item.model]?.name : capModels[item.model]?.name;
  const finish = item.technique ? tumblerTechniques.get(item.technique) : printLabels.get(item.printSides);
  const card = document.createElement('article');
  card.className = 'preview-panel cart-item';
  card.innerHTML = '<h3></h3><p></p><div class="cart-previews"></div><div class="cart-item-actions"><div><label>Cantidad</label><input type="number" required step="1" max="10000"></div><button class="button outline small" type="button">Quitar</button></div>';
  card.querySelector('h3').textContent = [pricing.name, model].filter(Boolean).join(' · ');
  card.querySelector('p').textContent = [item.color, finish, `${money.format(unitPrice(currentPricing(item), item.printSides))} por pieza`].filter(Boolean).join(' · ');
  for (const [side, { preview }] of Object.entries(item.designs)) {
    const image = document.createElement('img');
    image.src = URL.createObjectURL(preview);
    urls.push(image.src);
    image.alt = `Vista del ${side}`;
    card.querySelector('.cart-previews').append(image);
  }
  const input = card.querySelector('input');
  input.id = `cart-quantity-${index}`;
  card.querySelector('label').htmlFor = input.id;
  input.min = pricing.minimum;
  input.value = item.quantity;
  input.addEventListener('input', () => {
    if (input.validity.valid) {
      item.quantity = input.valueAsNumber;
      updateCartQuantity(item.id, item.quantity).catch(() => {
        status.textContent = 'No se pudo guardar la cantidad para tu próxima visita.';
      });
    }
    refreshTotal();
  });
  card.querySelector('button').addEventListener('click', async () => {
    try {
      await removeCartItem(item.id);
      await loadItems();
    } catch {
      message.textContent = 'No se pudo quitar el producto.';
    }
  });
  return card;
}

async function loadItems() {
  items = await cartItems();
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  list.replaceChildren(...items.map(itemCard));
  content.hidden = !items.length;
  message.textContent = items.length ? '' : 'Tu carrito está vacío. Elige un producto del catálogo para personalizarlo.';
  refreshTotal();
}

async function loadProviders() {
  try {
    const response = await fetch('api/checkout/config', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    availability = await response.json();
    status.textContent = [
      availability.mode === 'sandbox' && 'Modo de prueba. No se realizan cobros reales.',
      !availability.mercadopago && !availability.paypal && 'Los métodos de pago no están disponibles en este momento.',
    ].filter(Boolean).join(' ');
  } catch {
    status.textContent = 'Los métodos de pago no están disponibles. Intenta de nuevo más tarde.';
  }
  refreshTotal();
}

shippingForm.addEventListener('submit', (event) => event.preventDefault());
for (const button of providers) {
  button.addEventListener('click', async () => {
    if (busy || !shippingForm.reportValidity()) return;
    const form = new FormData();
    const customer = Object.fromEntries(new FormData(shippingForm));
    busy = true;
    content.inert = true;
    refreshTotal();
    status.textContent = 'Guardando el pedido…';
    try {
      // Read the committed rows so the confirmation clears only the versions submitted.
      const submitted = await cartItems();
      if (submitted.length !== items.length || submitted.some((row, index) => row.id !== items[index].id || row.quantity !== items[index].quantity)) {
        await loadItems();
        throw new Error('El carrito cambió. Revisa las cantidades e intenta de nuevo.');
      }
      const lines = submitted.map(({ product, quantity, color, model, technique, printSides, designs }, index) => {
        for (const [side, { original, preview }] of Object.entries(designs)) {
          form.append(`original-${index}-${side}`, original);
          form.append(`preview-${index}-${side}`, preview, `${side}.png`);
        }
        return { product, quantity, color, model, technique, printSides };
      });
      const fileBytes = [...form.values()].reduce((sum, file) => sum + file.size, 0);
      if (fileBytes > cartUploadLimit - 16384) throw new Error('Los diseños del pedido superan 48 MB. Reduce el tamaño de los archivos para continuar.');
      form.append('order', JSON.stringify({ provider: button.dataset.payment, customer, items: lines }));
      const response = await fetch('api/checkout/cart', { method: 'POST', body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      try {
        rememberCartPayment(result.id, submitted);
      } catch {
        // The provider payment can proceed even when browser storage is full.
      }
      window.location.assign(result.url);
    } catch (error) {
      status.textContent = error.message || 'No se pudo iniciar el pago.';
      busy = false;
      content.inert = false;
      refreshTotal();
    }
  });
}

window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    busy = false;
    content.inert = false;
    loadItems().catch(() => { message.textContent = 'No se pudo cargar el carrito.'; });
  }
});
loadItems().then(loadProviders).catch(() => { message.textContent = 'No se pudo cargar el carrito de este navegador.'; });
