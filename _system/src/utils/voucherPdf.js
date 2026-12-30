// Real-vector jsPDF printable accounting voucher (Sales, Purchase, Expense, Receipt, Payment, Journal, Contra).
import { jsPDF } from 'jspdf';
import { numberToWords } from '../utils';

const inrNum = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const safe = (v) =>
  String(v ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\ufeff]/g, ' ')
    .replace(/[^\x20-\x7E\n\r]/g, (ch) => (ch === '₹' ? 'Rs. ' : ch === '—' || ch === '–' ? '-' : ch === '·' ? '·' : ' '))
    .replace(/\s+/g, ' ')
    .trim();

const VOUCHER_TYPE_META = {
  tax_invoice:   { heading: 'SALES ACCOUNTING VOUCHER', label: 'Sales / Tax Invoice' },
  invoice:       { heading: 'SALES ACCOUNTING VOUCHER', label: 'Sales / Tax Invoice' },
  sales:         { heading: 'SALES ACCOUNTING VOUCHER', label: 'Sales' },
  credit_note:   { heading: 'CREDIT NOTE ACCOUNTING VOUCHER', label: 'Credit Note' },
  debit_note:    { heading: 'DEBIT NOTE ACCOUNTING VOUCHER', label: 'Debit Note' },
  purchase:      { heading: 'PURCHASE ACCOUNTING VOUCHER', label: 'Purchase Bill' },
  purchase_bill: { heading: 'PURCHASE ACCOUNTING VOUCHER', label: 'Purchase Bill' },
  expense:       { heading: 'EXPENSE ACCOUNTING VOUCHER', label: 'Expense' },
  receipt:       { heading: 'RECEIPT ACCOUNTING VOUCHER', label: 'Receipt' },
  payment:       { heading: 'PAYMENT ACCOUNTING VOUCHER', label: 'Payment' },
  contra:        { heading: 'CONTRA ACCOUNTING VOUCHER', label: 'Contra' },
  journal:       { heading: 'JOURNAL ACCOUNTING VOUCHER', label: 'Journal' },
  reversal:      { heading: 'REVERSAL ACCOUNTING VOUCHER', label: 'Reversal' },
};

function resolveVoucherMeta(voucher = {}) {
  const rawType = String(voucher.sourceType || voucher.refType || voucher.type || 'journal')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const found = VOUCHER_TYPE_META[rawType];
  if (found) return found;
  const pretty = rawType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    heading: `${pretty.toUpperCase()} ACCOUNTING VOUCHER`,
    label: pretty || 'Journal',
  };
}

function resolveDocRef(voucher = {}) {
  const internalId = safe(voucher.id || '');
  const candidates = [voucher.refLabel, voucher.invoiceNumber, voucher.billNumber, voucher.docNumber, voucher.sourceId];
  for (const c of candidates) {
    const s = safe(c);
    if (s && !/^(jnl_|pur_|exp_|pay_|rcpt_|rcp_)/i.test(s)) return { primary: s, internalId };
  }
  const narr = safe(voucher.narration || '');
  const m = narr.match(/\b((?:SD|INV|PUR|EXP|REC|PAY|PO|WO|CN|DN|DC|PI|QUO)\/[\d-]+\/\d+)\b/i);
  if (m) return { primary: m[1], internalId };
  return { primary: internalId || safe(voucher.sourceId || '-'), internalId: '' };
}

function resolveStatus(voucher = {}) {
  if (voucher.isReversed || voucher.IsReversed || String(voucher.status || '').toLowerCase() === 'reversed') {
    return { text: 'REVERSED', bg: [254, 226, 226], border: [220, 38, 38], ink: [153, 27, 27] };
  }
  const st = String(voucher.status || '').trim().toLowerCase();
  if (st === 'draft' || voucher.docstatus === 0) {
    return { text: 'DRAFT', bg: [254, 243, 199], border: [217, 119, 6], ink: [146, 64, 14] };
  }
  return { text: 'POSTED', bg: [220, 252, 231], border: [22, 163, 74], ink: [22, 101, 52] };
}

function fitImage(doc, dataUrl, maxW, maxH) {
  const props = doc.getImageProperties(dataUrl);
  const ratio = (props.width || 1) / Math.max(1, props.height || 1);
  let w = maxW;
  let h = w / ratio;
  if (h > maxH) {
    h = maxH;
    w = h * ratio;
  }
  const fmt = /image\/jpe?g/i.test(dataUrl) ? 'JPEG' : /image\/webp/i.test(dataUrl) ? 'WEBP' : 'PNG';
  return { w, h, fmt };
}

export function downloadVoucherPdf({ voucher = {}, profile = {} }) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const W = 210;
  const H = 297;
  const M = 14;
  const inner = W - M * 2;
  const lines = Array.isArray(voucher.lines) ? voucher.lines : (Array.isArray(voucher.entries) ? voucher.entries : []);
  const typeMeta = resolveVoucherMeta(voucher);
  const docRef = resolveDocRef(voucher);
  const status = resolveStatus(voucher);
  const company = safe(profile.businessName || profile.name || 'SD Dynamics');
  const gstin = safe(profile.gstin || '');
  const addr = safe([profile.address, profile.city, profile.state, profile.pincode].filter(Boolean).join(', '));
  const logoSrc = profile?.logo && String(profile.logo).startsWith('data:image/') ? profile.logo : '';

  // Header bar with optional company logo
  doc.setFillColor(30, 64, 175);
  doc.rect(M, M, inner, 21, 'F');

  let textStartX = M + 5;
  if (logoSrc) {
    try {
      const boxS = 14;
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(M + 3.5, M + 3.5, boxS, boxS, 1.5, 1.5, 'F');
      const fit = fitImage(doc, logoSrc, boxS - 2, boxS - 2);
      doc.addImage(logoSrc, fit.fmt, M + 3.5 + (boxS - fit.w) * 0.5, M + 3.5 + (boxS - fit.h) * 0.5, fit.w, fit.h);
      textStartX = M + 21;
    } catch { /* ignore invalid logo */ }
  }

  const maxTitleW = W - M - 76 - textStartX;
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text(doc.splitTextToSize(company, Math.max(40, maxTitleW))[0] || company, textStartX, M + 8.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  if (gstin || addr) {
    const infoLine = safe([gstin ? `GSTIN: ${gstin}` : '', addr].filter(Boolean).join('  |  '));
    const infoWrapped = doc.splitTextToSize(infoLine, Math.max(45, inner - (textStartX - M) - 68));
    doc.text(infoWrapped.slice(0, 2), textStartX, M + 13.8);
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  const headingLines = doc.splitTextToSize(typeMeta.heading, 66);
  const headingY = headingLines.length > 1 ? M + 9.2 : M + 11.5;
  doc.text(headingLines, W - M - 4.5, headingY, { align: 'right' });

  // Meta box (prominent doc number, internal ID secondary, status pill)
  doc.setTextColor(15, 23, 42);
  let y = M + 26;
  const showInternal = docRef.internalId && docRef.internalId !== docRef.primary;
  const metaH = showInternal ? 21 : 16;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.rect(M, y, inner, metaH, 'FD');

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.text(`Voucher / Doc No: ${docRef.primary}`, M + 4, y + 6.2);

  // Status badge top-right beside date
  const badgeW = 20;
  const badgeH = 5;
  const badgeX = W - M - 4 - badgeW;
  const badgeY = y + 2.5;
  doc.setFillColor(...status.bg);
  doc.setDrawColor(...status.border);
  doc.setLineWidth(0.25);
  doc.roundedRect(badgeX, badgeY, badgeW, badgeH, 1, 1, 'FD');
  doc.setTextColor(...status.ink);
  doc.setFontSize(6.6);
  doc.text(status.text, badgeX + badgeW / 2, badgeY + 3.55, { align: 'center' });

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text(`Date: ${safe(String(voucher.date || '').slice(0, 10) || '-')}`, badgeX - 4, y + 6.2, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  const party = safe(voucher.party || '');
  doc.text(`Type: ${typeMeta.label}${party ? `   |   Party: ${party}` : ''}`, M + 4, y + 11.8);

  if (showInternal) {
    doc.setFontSize(6.9);
    doc.setTextColor(100, 116, 139);
    doc.text(`Internal Journal ID: ${docRef.internalId}`, M + 4, y + 17.2);
    doc.setTextColor(15, 23, 42);
  }

  // Entries table
  y += metaH + 5.5;
  const colAcc = M;
  const colDr = M + inner - 62;
  const colCr = M + inner - 31;

  const drawTableHeader = () => {
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.28);
    doc.rect(M, y, inner, 8, 'FD');
    doc.line(colDr, y, colDr, y + 8);
    doc.line(colCr, y, colCr, y + 8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text('Account / Particulars', colAcc + 3, y + 5.4);
    doc.text('Debit (Rs.)', colDr + 28, y + 5.4, { align: 'right' });
    doc.text('Credit (Rs.)', colCr + 28, y + 5.4, { align: 'right' });
    y += 8;
  };
  drawTableHeader();

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.6);
  let totDr = 0;
  let totCr = 0;
  lines.forEach((l) => {
    const dr = Number(l.debit) || 0;
    const cr = Number(l.credit) || 0;
    totDr += dr;
    totCr += cr;
    const accText = safe(l.account || l.accountId || '-') + (l.party ? ` (${safe(l.party)})` : '');
    const wrapped = doc.splitTextToSize(accText, inner - 70);
    const rowH = Math.max(7.6, wrapped.length * 4.3 + 3);
    if (y + rowH > H - 40) {
      doc.addPage();
      y = M;
      drawTableHeader();
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.6);
    }
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.22);
    doc.rect(M, y, inner, rowH);
    doc.line(colDr, y, colDr, y + rowH);
    doc.line(colCr, y, colCr, y + rowH);
    doc.setTextColor(15, 23, 42);
    doc.text(wrapped, colAcc + 3, y + 5);
    if (dr > 0) doc.text(inrNum(dr), colDr + 28, y + 5, { align: 'right' });
    if (cr > 0) doc.text(inrNum(cr), colCr + 28, y + 5, { align: 'right' });
    y += rowH;
  });

  // Totals row
  if (y + 10 > H - 40) {
    doc.addPage();
    y = M;
  }
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.32);
  doc.rect(M, y, inner, 8.8, 'FD');
  doc.line(colDr, y, colDr, y + 8.8);
  doc.line(colCr, y, colCr, y + 8.8);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text('Total', colAcc + 3, y + 5.8);
  doc.text(inrNum(totDr), colDr + 28, y + 5.8, { align: 'right' });
  doc.text(inrNum(totCr), colCr + 28, y + 5.8, { align: 'right' });
  y += 13.5;

  // Amount in words + narration
  doc.setFontSize(8.6);
  doc.setFont('helvetica', 'bold');
  doc.text('Amount in words:', M, y);
  doc.setFont('helvetica', 'normal');
  const words = safe(numberToWords(Math.round(totDr || totCr || 0)));
  const wordLines = doc.splitTextToSize(words, inner - 32);
  doc.text(wordLines, M + 32, y);
  y += Math.max(7.5, wordLines.length * 4.4 + 3.5);

  doc.setFont('helvetica', 'bold');
  doc.text('Narration:', M, y);
  doc.setFont('helvetica', 'normal');
  const narrLines = doc.splitTextToSize(safe(voucher.narration || '-'), inner - 22);
  doc.text(narrLines, M + 22, y);
  y += Math.max(8, narrLines.length * 4.4 + 4);

  // Subtle notice linking accounting voucher to source tax invoice
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.2);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Internal accounting posting record. Refer to the corresponding source document for complete party/GST line-item details.',
    M,
    y
  );
  y += 7;

  // Compact, well-spaced signature block (removes excessive blank middle gap)
  if (y + 34 > H - 24) {
    doc.addPage();
    y = M + 12;
  }
  const sigLineY = y + 20;
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.3);
  doc.setTextColor(15, 23, 42);
  const sigW = 48;
  const x1 = M;
  const x2 = M + (inner - sigW) / 2;
  const x3 = W - M - sigW;
  doc.line(x1, sigLineY, x1 + sigW, sigLineY);
  doc.line(x2, sigLineY, x2 + sigW, sigLineY);
  doc.line(x3, sigLineY, x3 + sigW, sigLineY);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.text('Prepared By', x1 + sigW / 2, sigLineY + 4.8, { align: 'center' });
  doc.text('Verified / Checked By', x2 + sigW / 2, sigLineY + 4.8, { align: 'center' });
  doc.text('Authorised Signatory', x3 + sigW / 2, sigLineY + 4.8, { align: 'center' });

  // Clean audit footer on every page
  const pageCount = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.24);
    doc.line(M, H - 18, W - M, H - 18);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(51, 65, 85);
    doc.text(
      `${company.toUpperCase()}   ·   ACCOUNTING VOUCHER   ·   Voucher: ${docRef.primary}`,
      M,
      H - 13.5
    );
    doc.text(`Page ${p} of ${pageCount}`, W - M, H - 13.5, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.9);
    doc.setTextColor(100, 116, 139);
    doc.text('Computer-generated accounting voucher · SD Dynamics', W / 2, H - 9, { align: 'center' });
  }

  const fileSafe = String(docRef.primary || voucher.id || 'voucher').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Voucher_${fileSafe}.pdf`);
}
