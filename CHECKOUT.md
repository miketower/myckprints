# Pagos de prueba en Myckprints

Usa Node.js 24 o posterior para servir el sitio y la API desde el mismo origen. El checkout está disponible para la playera de manga corta ($180 MXN por pieza, mínimo 10), la playera de manga larga ($220 MXN por pieza, mínimo 12), la polo Dry Fit ($260 MXN por pieza, mínimo 12), la sudadera con capucha ($420 MXN por pieza, mínimo 10) y la sudadera sin capucha ($390 MXN por pieza, mínimo 10). La impresión en frente y reverso suma $40 MXN por prenda. La playera deportiva Dry Fit cuesta $200 MXN por pieza, con mínimo de 12. Las gorras de red DKPS 600 y 601 cuestan $90 MXN por pieza, con mínimo de 12 y solo impresión frontal. Los termos Kansas ($180 MXN) y Nevada ($250 MXN) tienen mínimo de 12 piezas y opciones de impresión a todo color y grabado láser. El envío fijo es de $150 MXN. El descuento por volumen se consulta por separado.

Define estas variables en la terminal o en un gestor de secretos:

| Variable | Uso |
| --- | --- |
| `MERCADOPAGO_TEST_ACCESS_TOKEN` | Access Token de prueba de Checkout Pro México. El servidor acepta el prefijo `TEST-`. |
| `PAYPAL_SANDBOX_CLIENT_ID` | Client ID de una aplicación REST de PayPal Sandbox. |
| `PAYPAL_SANDBOX_CLIENT_SECRET` | Client Secret de esa aplicación. |
| `CHECKOUT_BASE_URL` | Origen de regreso. Mercado Pago requiere una URL HTTPS pública de prueba. PayPal puede iniciarse con el origen local predeterminado. |
| `CHECKOUT_ORDER_DIR` | Directorio privado de pedidos de prueba. Por defecto se usa `~/.myckprints/`, fuera de la carpeta del sitio. |
| `HOST`, `PORT` | Dirección y puerto de Node. Por defecto, `127.0.0.1:3000`. |

Guarda las credenciales fuera de Git. Si se usa un archivo local ignorado por Git, inicia con `node --env-file=.env checkout-server.mjs`. Si las variables ya están exportadas, usa `node checkout-server.mjs`. Abre `http://localhost:3000/` para probar. MAMP puede seguir sirviendo la versión estática, y para probar los pagos abre el sitio desde Node o configura un proxy del mismo origen a Node.

Para Mercado Pago, abre el sitio desde el mismo origen HTTPS configurado en `CHECKOUT_BASE_URL`. Usa cuentas de comprador de prueba. Checkout Pro muestra los medios que habilite Mercado Pago para la cuenta y el flujo. La opción OXXO se debe verificar con la cuenta de prueba y su confirmación puede llegar después de generar la referencia.

La pantalla de regreso consulta al proveedor y admite volver a consultar. PayPal captura el pedido autorizado en el servidor. Al iniciar el pago, los originales y las vistas previas se adjuntan al pedido. En los pedidos anteriores sin archivos, la confirmación mantiene el enlace para compartir el diseño manualmente. Los pedidos de prueba se guardan en SQLite y son exclusivos del sandbox. El servidor consulta en segundo plano los pedidos sin pago confirmado de los últimos siete días. Procesa hasta cinco por minuto y espacia las consultas por pedido al menos diez minutos. PayPal se captura únicamente si su API confirma la aprobación del comprador.


## Panel y avisos de pedidos

La base `orders.sqlite` se crea dentro de `CHECKOUT_ORDER_DIR`. En Lightsail, el servicio debe conservar `CHECKOUT_ORDER_DIR=/var/lib/myckprints` y una instancia de Node 24. Al arrancar, el servidor importa los JSON existentes sin sobrescribir pedidos de SQLite. En local, si no se define `CHECKOUT_ORDER_DIR`, la primera ejecución copia la base anterior de `.checkout-orders/` a `~/.myckprints/` cuando la nueva aún no existe. Los pedidos pagados que se importan aparecen como históricos y no generan correos. Mantén los archivos de la base fuera de Git.

Para activar el panel, añade a `/etc/myckprints.env` una contraseña aleatoria larga y, opcionalmente, un usuario. Puedes generar una contraseña con `openssl rand -hex 24`. Reinicia el servicio y entra a `https://myckprints.com/admin/pedidos`. En local puedes usar `http://localhost:3000/admin/pedidos` si el origen configurado es local.

```dotenv
ORDERS_ADMIN_USER=admin
ORDERS_ADMIN_PASSWORD="TU_CONTRASEÑA_ALEATORIA"
```

Para enviar avisos, verifica tu dominio remitente en Resend y genera una clave con permisos de envío. Añade estas variables al mismo archivo protegido:

```dotenv
RESEND_API_KEY="TU_CLAVE_DE_ENVÍO"
ORDERS_EMAIL_FROM="Myckprints <pedidos@myckprints.com>"
ORDERS_EMAIL_TO="CORREO_QUE_RECIBIRÁ_LOS_AVISOS"
```

Aplica ambos cambios con `sudo systemctl restart myckprints`. El panel muestra pedidos pendientes, pagados y no aprobados. Cuando el proveedor confirma un pago, el servidor programa un correo que identifica el pedido como prueba. Los fallos de envío se reintentan y se pueden consultar con `sudo journalctl -u myckprints -n 50 --no-pager`. El panel marca el aviso como enviado cuando el servicio de correo acepta la solicitud.


## Diseños de cada pedido

El editor requiere un diseño por lado seleccionado al iniciar un pago de prueba. El panel privado muestra **Ver diseño** para abrir las vistas previas y descargar los originales. Las vistas conservan el color y la técnica elegidos y la posición y el tamaño del diseño. Los pedidos anteriores aparecen como **Sin archivos**.

Con `CHECKOUT_ORDER_DIR=/var/lib/myckprints` en Lightsail, los archivos se guardan en `/var/lib/myckprints/designs/` junto con la base de datos. En local, con la configuración predeterminada, los diseños se guardan en `~/.myckprints/designs/`, fuera de la carpeta del sitio. Conserva ambos al respaldar los pedidos.


## Confirmación al comprador y seguimiento

Antes de pagar se solicitan el nombre, el correo y la dirección de envío. Los datos aparecen en **Ver pedido** dentro del panel privado. En pedidos pagados, el administrador puede actualizar el estado de preparación y envío.

Al confirmarse el pago se envía un correo al comprador con el folio Myckprints y un enlace privado para consultar el estado del pedido. Se reutilizan `RESEND_API_KEY` y `ORDERS_EMAIL_FROM`. `ORDERS_EMAIL_TO` sigue siendo el destinatario del aviso a la tienda. Ambos avisos se registran y se reintentan por separado. El correo y la página indican que el pedido es de prueba.


## Carrito

El carrito guarda en el navegador hasta cuatro líneas personalizadas y sus archivos. Cada línea conserva su mínimo, modelo, color, técnica y diseños. El checkout valida cada línea en el servidor, cobra el envío fijo de $150 MXN una vez y genera un folio para todo el pedido. El límite combinado de envío de archivos es 48 MB.

El panel y los correos desglosan los productos. En el detalle privado se pueden descargar los originales y las vistas por línea. El navegador quita del carrito las líneas del pedido cuando consulta el pago y lo encuentra confirmado, y conserva las que se hayan modificado mientras tanto.


## Formulario de cotizaciones

El formulario de inicio envía la solicitud a `hello@monstercloudhub.com` y una confirmación al cliente. Usa `RESEND_API_KEY` y `ORDERS_EMAIL_FROM` del servicio. Para cambiar el destinatario interno, configura `QUOTES_EMAIL_TO`. El correo interno permite responder directamente al cliente.

Las solicitudes y los avisos pendientes se guardan en `quotes.sqlite` dentro de `CHECKOUT_ORDER_DIR`, o en `~/.myckprints/` por defecto. Los dos correos se reintentan por separado. Consulta los fallos de envío con `sudo journalctl -u myckprints --no-pager`.

## Activar cobros reales en Lightsail

El modo predeterminado es `sandbox`. El interruptor explícito `CHECKOUT_MODE=live` usa las credenciales y las pasarelas de producción, y quita las etiquetas de prueba de la tienda, el seguimiento y los correos de pedidos. Los pedidos y diseños reales se guardan en el subdirectorio `live/` de `CHECKOUT_ORDER_DIR`; las cotizaciones conservan su base existente.

1. Activa Checkout Pro en la cuenta de Mercado Pago México y crea o selecciona una aplicación **Live** en PayPal Developer. Activa los proveedores que vayas a ofrecer.
2. En SSH, actualiza el repositorio y haz una copia de seguridad coherente de los datos del servicio. Para copiar los archivos de SQLite directamente, detén temporalmente el servicio durante esa copia.
3. Edita `/etc/myckprints.env` con `sudo nano /etc/myckprints.env`. Conserva Resend y las credenciales del panel. Agrega únicamente los valores que uses y guarda los secretos fuera de Git.

```dotenv
CHECKOUT_MODE=live
CHECKOUT_BASE_URL=https://myckprints.com
CHECKOUT_ORDER_DIR=/var/lib/myckprints
MERCADOPAGO_LIVE_ACCESS_TOKEN="APP_USR-TU_TOKEN_DE_PRODUCCIÓN"
PAYPAL_LIVE_CLIENT_ID="TU_CLIENT_ID_LIVE"
PAYPAL_LIVE_CLIENT_SECRET="TU_SECRET_LIVE"
MERCADOPAGO_LIVE_WEBHOOK_SECRET="TU_SECRETO_DE_FIRMA_DE_MERCADO_PAGO"
PAYPAL_LIVE_WEBHOOK_ID="TU_WEBHOOK_ID_DE_PAYPAL_LIVE"
```

4. Configura las notificaciones de producción en las aplicaciones activas:
   - **Mercado Pago**. En **Webhooks**, registra `https://myckprints.com/api/webhooks/mercadopago` para el evento **Pagos**. Copia la firma secreta a `MERCADOPAGO_LIVE_WEBHOOK_SECRET`.
   - **PayPal Live**. En la misma aplicación de las credenciales, registra `https://myckprints.com/api/webhooks/paypal` para `CHECKOUT.ORDER.APPROVED` y `PAYMENT.CAPTURE.COMPLETED`. Copia el ID en `PAYPAL_LIVE_WEBHOOK_ID`.
   - Los webhooks son opcionales en la configuración. La página de regreso y la reconsulta periódica siguen verificando los pagos. En producción conviene configurarlos para recibir cambios cuando el cliente cierra la página.
5. Reinicia el servicio y comprueba los métodos habilitados:

```bash
sudo systemctl restart myckprints
sudo systemctl status myckprints --no-pager
curl -fsS https://myckprints.com/api/checkout/config
```

La respuesta debe incluir `"mode":"live"` y `true` para cada proveedor configurado. Esto confirma la configuración local. Completa una compra real controlada por cada proveedor habilitado y revisa el total, el pago confirmado, el panel, los diseños, el envío y los avisos. Coordina cualquier devolución desde el panel de la pasarela. Las devoluciones y disputas se gestionan en el proveedor. Si quieres aceptar OXXO, comprueba que Checkout Pro lo ofrezca para tu cuenta y que el pedido permanezca pendiente hasta que el pago se acredite.

Para volver a las pruebas, configura `CHECKOUT_MODE=sandbox`, conserva las variables de prueba y reinicia el servicio. Los pedidos reales se conservan en su directorio separado.

Para habilitar el formulario, crea un widget **Managed** en Cloudflare Turnstile y autoriza el dominio del sitio. El dominio debe coincidir con el host de `CHECKOUT_BASE_URL`. Añade al archivo `/etc/myckprints.env`:

```dotenv
QUOTES_TURNSTILE_SITE_KEY="TU_SITE_KEY"
QUOTES_TURNSTILE_SECRET_KEY="TU_SECRET_KEY"
```

Reinicia con `sudo systemctl restart myckprints`. Sin ambas claves, el formulario dirige al cliente a WhatsApp. Esto solo afecta a las cotizaciones. Los correos pendientes de solicitudes anteriores a la verificación se conservan en SQLite y quedan fuera de los reintentos automáticos.
