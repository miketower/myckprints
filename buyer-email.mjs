export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (entity) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[entity]);

export function buyerEmailHtml({ name, folio, lines, total, provider, trackingUrl, sandbox = true }) {
  const rows = lines.map(({ title, detail, quantity }) => `
    <tr>
      <td style="padding:12px 0;border-bottom:1px solid #efeae1">
        <strong>${escapeHtml(title)}</strong>
        ${detail ? `<br><span style="font-size:13px;color:#514a44">${escapeHtml(detail)}</span>` : ''}
      </td>
      <td align="right" style="padding:12px 0 12px 10px;border-bottom:1px solid #efeae1;white-space:nowrap">${escapeHtml(quantity)} pzas.</td>
    </tr>`).join('');
  return brandedEmailFrame(trackingUrl, `
        <p style="margin:0 0 10px;color:#087297;font-size:13px;font-weight:bold">${sandbox ? 'PAGO DE PRUEBA CONFIRMADO' : 'PAGO CONFIRMADO'}</p>
        <h1 style="margin:0 0 14px;font-size:28px;line-height:1.1">Tu pedido quedó registrado</h1>
        <p style="margin:0 0 18px;line-height:1.5">Hola, ${escapeHtml(name)}. Ya puedes consultar el estado de tu pedido con el enlace de abajo.</p>
        <p style="margin:0 0 18px;padding:12px;background:#fff8d8;line-height:1.45;overflow-wrap:anywhere">
          Folio Myckprints<br><strong>${escapeHtml(folio)}</strong>
        </p>
        <h2 style="margin:0;font-size:19px">Resumen del pedido</h2>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:14px">${rows}</table>
        <p style="margin:16px 0 4px;font-size:17px"><strong>Total con envío ${escapeHtml(total)}</strong></p>
        <p style="margin:0 0 18px;font-size:13px;color:#514a44">Medio de pago: ${escapeHtml(provider)}</p>
        <table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#151515" style="border-radius:7px">
          <a href="${escapeHtml(trackingUrl)}" style="display:inline-block;padding:13px 17px;color:#fff;text-decoration:none;font-weight:bold">Ver seguimiento</a>
        </td></tr></table>
        ${sandbox ? '<p style="margin:18px 0 0;color:#514a44;font-size:13px;line-height:1.5">Tu pedido es de prueba. No se realizará ningún envío.</p>' : ''}
    `);
}

export function brandedEmailFrame(url, content) {
  const logo = new URL('/assets/logo-horizontal.png', url);
  const brand = logo.protocol === 'https:'
    ? `<img src="${escapeHtml(logo.href)}" width="165" alt="Myckprints" style="display:block;width:165px;max-width:100%;height:auto;border:0">`
    : '<strong style="font-size:23px;color:#151515">Myckprints</strong>';
  return `<!doctype html>
<html lang="es-MX">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#fbf8f2;color:#151515;font-family:Arial,sans-serif">
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background:#fbf8f2">
  <tr><td align="center" style="padding:24px 12px">
    <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:580px;background:#fff;border:1px solid #ded6c8;border-radius:12px">
      <tr><td style="padding:20px 24px;border-bottom:4px solid #ffd333">${brand}</td></tr>
      <tr><td style="padding:24px">
${content}
      </td></tr>
    </table>
  </td></tr>
  </table>
</body></html>`;
}
