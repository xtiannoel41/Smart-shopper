// A4 PDF checklist for the weekly shopping list.
// Grouped by shop, tick box beside every item, prices, specials marked,
// shop subtotals and a list total. Built with PDFKit — no external service.
const PDFDocument = require('pdfkit');

const SHOP_ORDER = ['ALDI', 'Woolworths', 'Coles', 'IGA'];
const SHOP_COLOURS = { ALDI: '#1a3a6b', Woolworths: '#125430', Coles: '#e01f26', IGA: '#7a1f2b' };

function money(n) {
  return `$${Number(n).toFixed(2)}`;
}

function groupByShop(list) {
  const groups = {};
  for (const shop of SHOP_ORDER) groups[shop] = [];
  for (const item of list) {
    (groups[item.shop] || (groups[item.shop] = [])).push(item);
  }
  return SHOP_ORDER.map((shop) => ({ shop, items: groups[shop] })).filter((g) => g.items.length);
}

function buildChecklistPdf(list) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const groups = groupByShop(list);
    const total = list.reduce((s, i) => s + (i.price || 0) * (i.qty || 1), 0);
    const date = new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

    // Header
    doc.fillColor('#111111').fontSize(22).font('Helvetica-Bold').text('Weekly Shopping Checklist', { align: 'left' });
    doc.fontSize(11).font('Helvetica').fillColor('#555555').text(`Smart Shopper  ·  ${date}`);
    doc.moveDown(0.5);
    doc.strokeColor('#16a34a').lineWidth(2).moveTo(48, doc.y).lineTo(547, doc.y).stroke();
    doc.moveDown(0.8);

    let page = 1;
    const footer = () => {
      doc.fillColor('#999999').fontSize(8).font('Helvetica')
        .text(`Page ${page}  ·  Smart Shopper weekly checklist`, 48, 800, { align: 'center' });
    };

    for (const group of groups) {
      const subtotal = group.items.reduce((s, i) => s + (i.price || 0) * (i.qty || 1), 0);
      if (doc.y > 720) { footer(); doc.addPage(); page++; }
      doc.fillColor(SHOP_COLOURS[group.shop] || '#111111').fontSize(14).font('Helvetica-Bold')
        .text(group.shop, 48, doc.y);
      doc.fillColor('#555555').fontSize(11).font('Helvetica')
        .text(`Subtotal ${money(subtotal)}`, 400, doc.y - 14, { align: 'right' });
      doc.moveDown(0.4);
      doc.strokeColor('#dddddd').lineWidth(1).moveTo(48, doc.y).lineTo(547, doc.y).stroke();
      doc.moveDown(0.5);

      for (const item of group.items) {
        if (doc.y > 760) { footer(); doc.addPage(); page++; }
        const y = doc.y;
        // Tick box
        doc.strokeColor('#333333').lineWidth(1).rect(48, y, 13, 13).stroke();
        // Name + qty
        doc.fillColor('#111111').fontSize(11).font('Helvetica')
          .text(item.name, 70, y + 1, { width: 330 });
        if (item.qty && item.qty > 1) {
          doc.fillColor('#555555').fontSize(10).text(`x${item.qty}`, 400, y + 1);
        }
        // Price (right aligned) — pending items have no price yet.
        doc.fillColor('#111111').fontSize(11).font('Helvetica-Bold')
          .text(item.pending ? 'no price yet' : money((item.price || 0) * (item.qty || 1)), 440, y + 1, { width: 107, align: 'right' });
        // Special badge line
        if (item.promoPct || item.onSpecial) {
          doc.fillColor('#c2410c').fontSize(9).font('Helvetica-Bold')
            .text(item.promoPct ? `On special — ${item.promoPct}% off${item.wasPrice ? ` · was ${money(item.wasPrice)}` : ''}` : 'On special', 70, y + 15);
          doc.moveDown(0.4);
        }
        doc.moveDown(0.9);
      }
      doc.moveDown(0.4);
    }

    // Total
    if (doc.y > 740) { footer(); doc.addPage(); page++; }
    doc.strokeColor('#16a34a').lineWidth(2).moveTo(48, doc.y).lineTo(547, doc.y).stroke();
    doc.moveDown(0.5);
    doc.fillColor('#111111').fontSize(15).font('Helvetica-Bold').text('List total', 48, doc.y);
    doc.text(money(total), 400, doc.y - 17, { width: 147, align: 'right' });
    doc.moveDown(1.2);
    doc.fillColor('#555555').fontSize(10).font('Helvetica')
      .text('Prices as checked in Smart Shopper. Specials change weekly — check the shelf price in store.', 48, doc.y, { width: 499 });

    footer();
    doc.end();
  });
}

// Plain-text version of the list for the email body.
function listAsText(list) {
  const groups = groupByShop(list);
  const lines = ['Your Smart Shopper weekly checklist:', ''];
  let total = 0;
  for (const g of groups) {
    lines.push(`${g.shop}:`);
    let sub = 0;
    for (const item of g.items) {
      const line = (item.price || 0) * (item.qty || 1);
      sub += line;
      const special = item.promoPct ? ` (on special ${item.promoPct}% off${item.wasPrice ? `, was $${item.wasPrice.toFixed(2)}` : ''})` : '';
      lines.push(`  [ ] ${item.name}${item.qty > 1 ? ` x${item.qty}` : ''} — ${item.pending ? 'no price yet' : `$${line.toFixed(2)}`}${special}`);
    }
    lines.push(`  Subtotal: $${sub.toFixed(2)}`);
    lines.push('');
    total += sub;
  }
  lines.push(`List total: $${total.toFixed(2)}`);
  return lines.join('\n');
}

module.exports = { buildChecklistPdf, listAsText, groupByShop, money };
