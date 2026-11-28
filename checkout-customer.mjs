import { mexicoStates } from './shipping-mexico.js';

export const fulfillmentLabels = Object.freeze({
  recibido: 'Pedido recibido',
  en_preparacion: 'En preparación',
  enviado: 'Enviado',
  entregado: 'Entregado',
});

const fields = { name: 100, email: 254, address: 250, city: 90, region: 90, postal: 16, country: 90 };

export function validateCustomer(input) {
  if (!input || typeof input !== 'object') return null;
  const customer = {};
  for (const [name, limit] of Object.entries(fields)) {
    if (typeof input[name] !== 'string') return null;
    const value = input[name].trim();
    if (!value || value.length > limit || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) return null;
    customer[name] = name === 'address' ? value : value.replace(/\s+/g, ' ');
  }
  if (!/^[^\s@<>(),;:\\"]+@[^\s@<>(),;:\\"]+\.[^\s@<>(),;:\\"]+$/.test(customer.email)) return null;
  if (customer.country !== 'México' || !mexicoStates.includes(customer.region)) return null;
  return customer;
}
