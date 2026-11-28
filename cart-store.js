export const cartLimit = 4;
export const cartUploadLimit = 48 * 1024 * 1024;

let database;
function openCart() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('myckprints-cart', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('items', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function transaction(mode, operation) {
  const db = await openCart();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items', mode);
    const result = operation(tx.objectStore('items'), tx);
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error || new Error('No se pudo guardar el carrito.'));
  });
}

export async function cartItems() {
  const items = await transaction('readonly', (store) => store.getAll());
  return items.sort((left, right) => left.createdAt - right.createdAt);
}

export async function addCartItem(item) {
  let full = false;
  await transaction('readwrite', (store, tx) => {
    const count = store.count();
    count.onsuccess = () => {
      if (count.result >= cartLimit) full = true;
      else store.add(item);
    };
  });
  if (full) throw new Error(`El carrito admite hasta ${cartLimit} productos personalizados por pedido.`);
}

export function updateCartQuantity(id, quantity) {
  return transaction('readwrite', (store) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const item = request.result;
      if (item) store.put({ ...item, quantity, revision: item.revision + 1 });
    };
  });
}

export function removeCartItem(id) {
  return transaction('readwrite', (store) => store.delete(id));
}

export function rememberCartPayment(id, items) {
  localStorage.setItem(`myckprints-payment-${id}`, JSON.stringify(items.map(({ id, revision }) => ({ id, revision }))));
}

export async function clearPaidCartItems(id) {
  const key = `myckprints-payment-${id}`;
  const paid = JSON.parse(localStorage.getItem(key) || '[]');
  if (!paid.length) return;
  await transaction('readwrite', (store) => {
    for (const { id: itemId, revision } of paid) {
      const request = store.get(itemId);
      request.onsuccess = () => {
        if (request.result?.revision === revision) store.delete(itemId);
      };
    }
  });
  localStorage.removeItem(key);
}
