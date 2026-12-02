import { checkoutProducts } from './pricing.js?v=10';

const form = document.querySelector('#quote-form');
const product = document.querySelector('#product');
const quantity = document.querySelector('#quantity');
const details = document.querySelector('#details');
const status = document.querySelector('#quote-status');
const submit = form.querySelector('button[type=submit]');
let challengeToken;
let widget;
function resetChallenge() {
  challengeToken = undefined;
  submit.disabled = true;
  if (widget !== undefined) window.turnstile.reset(widget);
}

async function setupQuoteChallenge() {
  try {
    const response = await fetch('api/cotizaciones/config', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const { siteKey } = await response.json();
    if (!siteKey) throw new Error();
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onQuoteTurnstileLoad';
    await new Promise((resolve, reject) => {
      window.onQuoteTurnstileLoad = resolve;
      script.onerror = reject;
      document.head.append(script);
    }).finally(() => {
      delete window.onQuoteTurnstileLoad;
    });
    widget = window.turnstile.render('#quote-challenge', {
      sitekey: siteKey, action: 'cotizacion', language: 'es', size: 'flexible',
      callback(token) {
        challengeToken = token;
        submit.disabled = sending;
      },
      'expired-callback': resetChallenge,
      'error-callback': () => {
        challengeToken = undefined;
        submit.disabled = true;
        status.textContent = 'No se pudo cargar la verificación. Puedes cotizar por WhatsApp.';
      },
    });
  } catch {
    status.textContent = 'El formulario de cotizaciones no está disponible. Puedes escribirnos por WhatsApp.';
  }
}

const confirmation = document.querySelector('#quote-success');
document.querySelector('#quote-success-close').addEventListener('click', () => confirmation.close());
confirmation.addEventListener('close', () => submit.focus());
let requestId;
let sending = false;

const minimumHint = document.querySelector('#minimum');
const defaultHint = minimumHint.textContent;
const defaultMinimum = quantity.min;
const minimums = new Map(Array.from(checkoutProducts.values(), ({ quote, minimum }) => [quote, minimum]));

function updateMinimum() {
  const minimum = minimums.get(product.value);
  quantity.min = minimum ?? defaultMinimum;
  minimumHint.textContent = minimum ? `Pedido mínimo: ${minimum} piezas.` : defaultHint;
}

product.addEventListener('change', updateMinimum);
form.addEventListener('input', () => {
  requestId = undefined;
  if (!sending) status.textContent = '';
});

const quoteParams = new URLSearchParams(window.location.search);
const requestedProduct = quoteParams.get('cotizar');
if (Array.from(product.options).some((option) => option.value === requestedProduct)) {
  product.value = requestedProduct;
  updateMinimum();
  const requestedQuantity = quoteParams.get('cantidad');
  if (requestedQuantity && /^\d+$/.test(requestedQuantity) && Number.isSafeInteger(Number(requestedQuantity)) && Number(requestedQuantity) >= Number(quantity.min)) {
    quantity.value = requestedQuantity;
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sending || !challengeToken) return;
  sending = true;
  submit.disabled = true;
  status.textContent = 'Enviando tu solicitud…';
  try {
    requestId ??= crypto.randomUUID();
    const sameProduct = product.value === requestedProduct;
    const contact = new FormData(form);
    const response = await fetch('api/cotizaciones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: requestId, challengeToken, name: contact.get('name'), email: contact.get('email'), website: contact.get('website'),
        product: product.value, quantity: quantity.valueAsNumber, details: details.value,
        model: sameProduct ? quoteParams.get('modelo') : null,
        technique: sameProduct ? quoteParams.get('tecnica') : null,
        printSides: sameProduct ? quoteParams.get('impresion') : null,
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || 'No pudimos recibir tu solicitud. Intenta de nuevo o escríbenos por WhatsApp.');
    }
    form.reset();
    updateMinimum();
    requestId = undefined;
    if (typeof confirmation.showModal === 'function') {
      status.textContent = '';
      confirmation.showModal();
    } else {
      status.textContent = 'Recibimos tu solicitud. Te enviaremos una confirmación por correo y pronto nos pondremos en contacto contigo.';
    }
  } catch (error) {
    status.textContent = error.message || 'No pudimos enviar tu solicitud. Intenta de nuevo o escríbenos por WhatsApp.';
  } finally {
    sending = false;
    resetChallenge();
  }
});

setupQuoteChallenge();

const whatsappTooltip = document.querySelector('#whatsapp-tooltip');
const whatsappStatus = document.querySelector('#whatsapp-status');
const whatsappButton = document.querySelector('.whatsapp-button');
const whatsappDismiss = document.querySelector('#whatsapp-dismiss');

const invitationTimer = window.setTimeout(() => {
  whatsappTooltip.hidden = false;
  whatsappStatus.textContent = document.querySelector('#whatsapp-invitation').textContent;
}, 2000);

function dismissInvitation() {
  window.clearTimeout(invitationTimer);
  whatsappTooltip.hidden = true;
  whatsappStatus.textContent = '';
  if (document.activeElement === whatsappDismiss) {
    whatsappButton.focus();
  }
}

whatsappDismiss.addEventListener('click', dismissInvitation);
whatsappButton.addEventListener('click', dismissInvitation);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !whatsappTooltip.hidden) {
    dismissInvitation();
  }
});
