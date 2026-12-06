import PDFDocument from 'pdfkit';
import {
  calculateBillOutstanding,
  calculateBillTotal,
  formatInr,
} from '../integrations/marwaClient.js';

function renderPdfBuffer(buildFn) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    buildFn(doc);
    doc.end();
  });
}

function drawHeader(doc, title, subtitle) {
  doc
    .rect(40, 36, 515, 58)
    .fill('#0f172a');

  doc
    .fillColor('#34d399')
    .fontSize(11)
    .font('Helvetica-Bold')
    .text('MARWA RENTAL MANAGEMENT', 56, 48);

  doc
    .fillColor('#ffffff')
    .fontSize(17)
    .font('Helvetica-Bold')
    .text(title, 56, 65);

  doc
    .fillColor('#94a3b8')
    .fontSize(9)
    .font('Helvetica')
    .text(`Generated: ${new Date().toISOString().slice(0, 10)}`, 420, 50, {
      width: 120,
      align: 'right',
    });

  doc.y = 108;
  if (subtitle) {
    doc.fillColor('#334155').fontSize(10).font('Helvetica').text(subtitle, 40, doc.y);
    doc.moveDown(0.8);
  }
}

function drawRow(doc, cols, y, isHeader = false) {
  const widths = [110, 65, 65, 60, 70, 70, 75];
  let x = 40;
  if (isHeader) {
    doc.rect(40, y - 4, 515, 20).fill('#e2e8f0');
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5);
  } else {
    doc.fillColor('#1e293b').font('Helvetica').fontSize(8.5);
  }
  cols.forEach((val, idx) => {
    doc.text(String(val ?? ''), x + 4, y, {
      width: widths[idx] - 8,
      align: idx === 0 || idx === 6 ? 'left' : 'right',
      ellipsis: true,
    });
    x += widths[idx];
  });
}

export async function buildPersonStatementPdf(tenant, bills) {
  const totalBilled = bills.reduce((s, b) => s + calculateBillTotal(b), 0);
  const totalPaid = bills.reduce((s, b) => s + Number(b?.paidAmount || 0), 0);
  const totalDue = Math.max(0, totalBilled - totalPaid);

  return renderPdfBuffer((doc) => {
    drawHeader(
      doc,
      `Tenant Statement: ${tenant.name}`,
      `Building: ${tenant.building}  |  Unit: ${tenant.unit}  |  Monthly Rent: ${formatInr(tenant.rent || 0)}  |  Status: ${tenant.status}`
    );

    let y = doc.y + 4;
    drawRow(doc, ['Period', 'Rent', 'Elec/Wtr', 'Total', 'Paid', 'Balance', 'Status'], y, true);
    y += 22;

    if (bills.length === 0) {
      doc.fillColor('#64748b').fontSize(10).text('No bills recorded for this tenant.', 40, y);
      y += 20;
    } else {
      for (const b of bills) {
        if (y > 740) {
          doc.addPage();
          y = 48;
          drawRow(doc, ['Period', 'Rent', 'Elec/Wtr', 'Total', 'Paid', 'Balance', 'Status'], y, true);
          y += 22;
        }
        const total = calculateBillTotal(b);
        const paid = Number(b?.paidAmount || 0);
        const due = Math.max(0, total - paid);
        drawRow(doc, [
          b.period || '-',
          formatInr(b.amount || 0),
          formatInr(b.elecWater || 0),
          formatInr(total),
          formatInr(paid),
          formatInr(due),
          String(b.status || '').toUpperCase(),
        ], y);
        y += 18;
      }
    }

    y += 12;
    doc.moveTo(40, y).lineTo(555, y).strokeColor('#cbd5e1').stroke();
    y += 10;

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10.5);
    doc.text(`Total Billed: ${formatInr(totalBilled)}`, 40, y);
    doc.text(`Total Paid: ${formatInr(totalPaid)}`, 220, y);
    doc.fillColor(totalDue > 0 ? '#dc2626' : '#059669')
      .text(`Outstanding Balance: ${formatInr(totalDue)}`, 370, y, { width: 185, align: 'right' });
  });
}

export async function buildBuildingStatementPdf(stmt) {
  return renderPdfBuffer((doc) => {
    drawHeader(
      doc,
      `Building Statement: ${stmt.building}`,
      `Active Tenants: ${stmt.activeTenants} / ${stmt.totalTenants}  |  Total Bills: ${stmt.billCount}`
    );

    let y = doc.y + 4;
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text('Financial Summary', 40, y);
    y += 18;
    doc.font('Helvetica').fontSize(10).fillColor('#1e293b');
    doc.text(`Total Billed: ${formatInr(stmt.totalBilled)}`, 40, y);
    doc.text(`Total Collected: ${formatInr(stmt.totalCollected)}`, 220, y);
    doc.text(`Total Pending: ${formatInr(stmt.totalPending)}`, 400, y);
    y += 18;
    doc.text(`Expenses: ${formatInr(stmt.totalExpenses)}`, 40, y);
    doc.font('Helvetica-Bold').fillColor('#059669')
      .text(`Net (Collected - Expenses): ${formatInr(stmt.netBalance)}`, 220, y);
    y += 28;

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text('Recent Bills', 40, y);
    y += 18;
    drawRow(doc, ['Tenant (Unit)', 'Period', 'Elec/Wtr', 'Total', 'Paid', 'Balance', 'Status'], y, true);
    y += 22;

    for (const b of stmt.allBills || stmt.recentBills || []) {
      if (y > 740) {
        doc.addPage();
        y = 48;
        drawRow(doc, ['Tenant (Unit)', 'Period', 'Elec/Wtr', 'Total', 'Paid', 'Balance', 'Status'], y, true);
        y += 22;
      }
      const total = calculateBillTotal(b);
      const paid = Number(b?.paidAmount || 0);
      const due = Math.max(0, total - paid);
      drawRow(doc, [
        `${b.tenant} (${b.unit})`,
        b.period || '-',
        formatInr(b.elecWater || 0),
        formatInr(total),
        formatInr(paid),
        formatInr(due),
        String(b.status || '').toUpperCase(),
      ], y);
      y += 18;
    }
  });
}

export async function buildRentReceiptPdf(bill) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 32 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.rect(32, 28, 355, 52).fill('#0f172a');
    doc.fillColor('#34d399').fontSize(10).font('Helvetica-Bold').text('MARWA RENTAL MANAGEMENT', 46, 38);
    doc.fillColor('#ffffff').fontSize(15).font('Helvetica-Bold').text('RENT PAYMENT RECEIPT', 46, 53);

    let y = 98;
    const total = calculateBillTotal(bill);
    const paid = Number(bill?.paidAmount || 0);
    const balance = Math.max(0, total - paid);

    const rows = [
      ['Receipt / Bill ID', bill.id || '-'],
      ['Tenant Name', bill.tenant || '-'],
      ['Property & Unit', `${bill.building || '-'} (${bill.unit || '-'})`],
      ['Billing Period', bill.period || '-'],
      ['Paid Date', bill.paidDate || new Date().toISOString().slice(0, 10)],
      ['Monthly Rent', formatInr(bill.amount || 0)],
      ['Elec / Water', formatInr(bill.elecWater || 0)],
      ['Discount', formatInr(bill.discount || 0)],
      ['Total Bill', formatInr(total)],
      ['Amount Paid', formatInr(paid)],
      ['Pending Balance', formatInr(balance)],
      ['Status', String(bill.status || '').toUpperCase()],
    ];

    for (const [label, val] of rows) {
      doc.fillColor('#64748b').font('Helvetica').fontSize(9.5).text(label, 36, y);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9.5).text(String(val), 180, y, {
        width: 205,
        align: 'right',
      });
      y += 20;
    }

    doc.moveTo(32, y + 6).lineTo(387, y + 6).strokeColor('#cbd5e1').stroke();
    doc.fillColor('#64748b').font('Helvetica').fontSize(8.5).text(
      'Thank you for your payment. Generated automatically by Marwa Renting.',
      32,
      y + 16,
      { width: 355, align: 'center' }
    );
    doc.end();
  });
}
