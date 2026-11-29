export function paymentMode(env, base) {
  const mode = env.CHECKOUT_MODE || 'sandbox';
  if (!['sandbox', 'live'].includes(mode)) throw new Error('CHECKOUT_MODE debe ser sandbox o live.');
  const live = mode === 'live';
  if (live && base.protocol !== 'https:') throw new Error('El checkout live requiere CHECKOUT_BASE_URL con HTTPS.');

  const mpToken = live ? env.MERCADOPAGO_LIVE_ACCESS_TOKEN : env.MERCADOPAGO_TEST_ACCESS_TOKEN;
  const paypalId = live ? env.PAYPAL_LIVE_CLIENT_ID : env.PAYPAL_SANDBOX_CLIENT_ID;
  const paypalSecret = live ? env.PAYPAL_LIVE_CLIENT_SECRET : env.PAYPAL_SANDBOX_CLIENT_SECRET;
  if (live && mpToken && !mpToken.startsWith('APP_USR-')) {
    throw new Error('Mercado Pago live requiere un Access Token de producción.');
  }
  if (live && Boolean(paypalId) !== Boolean(paypalSecret)) {
    throw new Error('PayPal live requiere Client ID y Client Secret de la misma app Live.');
  }

  const mpReady = Boolean(mpToken?.startsWith(live ? 'APP_USR-' : 'TEST-') && base.protocol === 'https:');
  const paypalReady = Boolean(paypalId && paypalSecret);
  if (live && !mpReady && !paypalReady) throw new Error('Configura al menos un proveedor de pago de producción.');

  return {
    mode, live, mpToken, mpReady, paypalId, paypalSecret, paypalReady,
    mpApi: 'https://api.mercadopago.com',
    paypalApi: live ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
    mpCheckoutHosts: live
      ? ['www.mercadopago.com.mx', 'mercadopago.com.mx', 'www.mercadopago.com', 'mercadopago.com']
      : ['sandbox.mercadopago.com.mx', 'sandbox.mercadopago.com'],
    paypalCheckoutHosts: live ? ['www.paypal.com', 'paypal.com'] : ['www.sandbox.paypal.com', 'sandbox.paypal.com'],
    mpWebhookSecret: live ? env.MERCADOPAGO_LIVE_WEBHOOK_SECRET : env.MERCADOPAGO_TEST_WEBHOOK_SECRET,
    paypalWebhookId: live ? env.PAYPAL_LIVE_WEBHOOK_ID : env.PAYPAL_SANDBOX_WEBHOOK_ID,
  };
}
