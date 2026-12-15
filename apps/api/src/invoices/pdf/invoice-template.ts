
import { CLINIC_LOGO_BASE64 } from './clinic-logo';
import { Decimal } from '@prisma/client/runtime/library';
import { createInvoiceDocumentTitle, invoicePatientDisplayName } from '../invoice-filename';

// Loose shape matching InvoicesService.findOne()'s include (invoiceItems + service.code,
// patient, visit + diagnosis, payments). Kept local (rather than importing Prisma's
// generated types) so this template has no dependency beyond the plain data it's handed.
export interface InvoicePdfData {
  invoiceNumber: string;
  status: 'DRAFT' | 'ISSUED' | 'VOID';
  subtotal: number | string | Decimal;
  total: number | string | Decimal;
  paid: number | string | Decimal;
  remaining: number | string | Decimal;
  paymentStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
  issuedAt?: string | Date | null;
  createdAt: string | Date;
  replacedByInvoiceId?: string | null;
  patientNameSnapshot?: string | null;
  patientPhoneSnapshot?: string | null;
  isTelephoneConsultation?: boolean;
  patient?: {
    fullNameAr: string;
    fullNameEn?: string | null;
    civilId: string | null;
    phone?: string | null;
  };
  visit?: {
    type: 'CHECKUP' | 'FOLLOW_UP' | 'OTHER' | 'TELEPHONE_CONSULTATION';
    diagnosis?: string | null;
  } | null;
  invoiceItems: Array<{
    serviceNameSnapshot: string;
    unitPriceSnapshot: number | string | Decimal;
    quantity: number;
    lineTotal: number | string | Decimal;
    service?: { code: string | null } | null;
  }>;
  additionalCharges?: Array<{
    chargeType: 'PERCENTAGE' | 'FIXED';
    chargeValue: number | string | Decimal;
    calculatedAmount: number | string | Decimal;
    description?: string | null;
  }>;
  payments: Array<{
    amount: number | string | Decimal;
    method: 'LINK' | 'KNET' | 'OTHER';
    paymentDate: string | Date;
    status?: 'RECORDED' | 'REVERSED';
  }>;
}

// Re-exported so callers (e.g. the invoices controller) can keep writing
// `import { InvoiceLocale } from './invoice-template'` exactly like before —
// this file previously exported this type and the controller depends on it.
export type InvoiceLocale = 'ar' | 'en';

// Fixed clinic identity — single-doctor clinic, this never changes per invoice.
const DOCTOR_NAME_AR = 'د. نداء بوخضور';
const DOCTOR_TITLE_AR = 'استشاري أمراض النساء والولادة والعقم';

const CLINIC_NAME_AR = 'مركز العيادات التخصصية';
const CLINIC_NAME_EN = 'Specialized Clinics Center';

// Address/contact are English-only on the invoice per the latest client
// request — no Arabic address lines anywhere on the printed document.
const CLINIC_ADDRESS_EN =
  'Hawally - Block 4 - Al-Motasim St. - Specialized Clinics Center - 6th Floor';
const CLINIC_PHONE_EN = 'Tel.: 22650700 ext. 607';
const CLINIC_MOBILE_EN = 'Mobile & WhatsApp: 60008977';

const PAYMENT_METHOD_LABELS_EN: Record<
  InvoicePdfData['payments'][number]['method'],
  string
> = {
  LINK: 'LINK',
  KNET: 'KNET',
  OTHER: 'OTHER',
};

interface InvoicePdfLabels {
  invoice: string;
  invoiceNo: string;
  date: string;
  patientName: string;
  civilId: string;
  mobile: string;
  service: string;
  code: string;
  qty: string;
  unitPrice: string;
  total: string;
  paid: string;
  remaining: string;
  paymentMethod: string;
  additional: string;
  fixed: string;
  percentage: string;
  paymentMethods: Record<InvoicePdfData['payments'][number]['method'], string>;
  telephoneConsultation: string;
}

function formatMoney(value: number | string | Decimal): string {
  return new Decimal(String(value)).toDecimalPlaces(2).toFixed(2);
}

function formatDate(value: string | Date): string {
  const d = new Date(value);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuwait',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(d);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('day')}/${part('month')}/${part('year')}`;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Inline SVG icons (feather-style) ──
// Plain emoji aren't used because headless Chromium in the PDF-rendering
// container has no color-emoji font installed — SVG paths need no font.
const ICON_PATHS: Record<string, string> = {
  document: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  person:
    '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-5 5-7 8-7s6.5 2 8 7"/>',
  idCard:
    '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M13 10h6M13 14h4"/>',
  phone:
    '<path d="M6.6 10.8c1.4 2.8 3.8 5.2 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.5.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.2c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.5.1.4 0 .8-.2 1z"/>',
  mapPin:
    '<path d="M12 21s7-6.1 7-11.5A7 7 0 0 0 5 9.5C5 14.9 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.3"/>',
  coins:
    '<ellipse cx="9" cy="7" rx="6" ry="3"/><path d="M3 7v4c0 1.7 2.7 3 6 3s6-1.3 6-3V7"/><path d="M3 11v4c0 1.7 2.7 3 6 3 .9 0 1.8-.1 2.5-.4"/><ellipse cx="17" cy="14.5" rx="4.5" ry="2.5"/><path d="M12.5 14.5v3c0 1.4 2 2.5 4.5 2.5s4.5-1.1 4.5-2.5v-3"/>',
  card:
    '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
};

function icon(name: keyof typeof ICON_PATHS, size = 16): string {
  return `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</svg>`;
}

// ── One compact invoice copy per A4 page ──
function renderInvoiceCopy(
  invoice: InvoicePdfData,
  language: InvoiceLocale,
  labels: InvoicePdfLabels,
): string {
  const isArabic = language === 'ar';
  const isTelephoneConsultation = Boolean(
    invoice.isTelephoneConsultation || invoice.visit?.type === 'TELEPHONE_CONSULTATION',
  );
  const displayPhone = isTelephoneConsultation
    ? invoice.patientPhoneSnapshot
    : invoice.patient?.phone || invoice.patientPhoneSnapshot;

  const itemsRows = invoice.invoiceItems
    .map(
      (item) => `
        <tr>
          <td class="col-service">${escapeHtml(item.serviceNameSnapshot)}</td>
          <td class="col-code">${item.service?.code ? escapeHtml(item.service.code) : '&mdash;'}</td>
          ${isTelephoneConsultation ? '' : `<td class="col-qty">${item.quantity}</td>`}
          <td class="col-price">${formatMoney(item.unitPriceSnapshot)}</td>
          <td class="col-total">${formatMoney(item.lineTotal)}</td>
        </tr>`,
    )
    .join('');

  const chargesRows = (invoice.additionalCharges || [])
    .map((charge) => {
      const chargeLabel = charge.description
        ? escapeHtml(charge.description)
        : charge.chargeType === 'PERCENTAGE'
          ? labels.percentage
          : labels.fixed;

      const priceDisplay =
        charge.chargeType === 'PERCENTAGE'
          ? formatMoney(charge.chargeValue) + '%'
          : formatMoney(charge.chargeValue);

      return `
        <tr class="charge-row">
          <td class="col-service">${chargeLabel}</td>
          <td class="col-code">&mdash;</td>
          ${isTelephoneConsultation ? '' : '<td class="col-qty">1</td>'}
          <td class="col-price">${priceDisplay}</td>
          <td class="col-total">${formatMoney(charge.calculatedAmount)}</td>
        </tr>`;
    })
    .join('');

  const lastPayment =
    invoice.payments.length > 0
      ? invoice.payments[invoice.payments.length - 1]
      : null;

  const voidWatermark =
    invoice.status === 'VOID' ? `<div class="watermark">VOID</div>` : '';

  const replacementNote = invoice.replacedByInvoiceId
    ? `<div class="replacement-note">${isArabic
      ? 'تم استبدال هذه الفاتورة.'
      : 'This invoice has been replaced.'
    }</div>`
    : '';

  return `
  <div class="copy">
    ${voidWatermark}
    <div class="top-bar"></div>

    <div class="c-header">
      <img class="logo" src="data:image/png;base64,${CLINIC_LOGO_BASE64}" alt="${CLINIC_NAME_EN}" />

      <div class="clinic-name">
        <div class="clinic-name-ar">${CLINIC_NAME_AR}</div>
        <div class="clinic-name-en">${CLINIC_NAME_EN}</div>
      </div>

      <div class="divider"></div>

      <div class="doctor-info">
        <div class="doctor-name">${DOCTOR_NAME_AR}</div>
        <div class="doctor-title">${DOCTOR_TITLE_AR}</div>
      </div>
    </div>

    <div class="title-row">
      <div class="invoice-title">
        <span class="arrow">&#8594;</span>${labels.invoice}<span class="arrow">&#8592;</span>
      </div>

      <div class="meta-inline">
        <span class="meta-chip">
          ${icon('document', 10)}
          <b>${labels.invoiceNo}:</b> ${escapeHtml(invoice.invoiceNumber)}
        </span>

        <span class="meta-chip">
          ${icon('calendar', 10)}
          <b>${labels.date}:</b> ${formatDate(invoice.issuedAt || invoice.createdAt)}
        </span>
      </div>
    </div>

    ${invoice.isTelephoneConsultation || invoice.visit?.type === 'TELEPHONE_CONSULTATION' ? `<div class="consultation-badge">${labels.telephoneConsultation}</div>` : ''}

    <div class="patient-row">
      <div class="p-field">
        <span class="p-icon">${icon('person', 11)}</span>
        <span class="p-label">${labels.patientName}:</span>
        <span class="p-value ${isArabic ? 'ar' : 'en'}">${escapeHtml(invoicePatientDisplayName(invoice.patient, language, invoice.patientNameSnapshot))}</span>
      </div>

      <div class="p-field">
        <span class="p-icon">${icon('idCard', 11)}</span>
        <span class="p-label">${labels.civilId}:</span>
        <span class="p-value">
          ${invoice.patient?.civilId ? escapeHtml(invoice.patient.civilId) : '&mdash;'}
        </span>
      </div>

      <div class="p-field">
        <span class="p-icon">${icon('phone', 11)}</span>
        <span class="p-label">${labels.mobile}:</span>
        <span class="p-value">
          ${displayPhone ? escapeHtml(displayPhone) : '&mdash;'}
        </span>
      </div>
    </div>

    <table class="items">
      <thead>
        <tr>
          <th class="col-service">${labels.service}</th>
          <th class="col-code">${labels.code}</th>
          ${isTelephoneConsultation ? '' : `<th class="col-qty">${labels.qty}</th>`}
          <th class="col-price">${labels.unitPrice}</th>
          <th class="col-total">${labels.total}</th>
        </tr>
      </thead>

      <tbody>
        ${itemsRows}
        ${chargesRows}
      </tbody>
    </table>

    ${replacementNote}

    <div class="pay-row">
      <div class="pay-box">
        <span class="pay-icon">${icon('coins', 12)}</span>
        <span class="pay-label">${labels.total}</span>
        <span class="pay-value">${formatMoney(invoice.total)} KD</span>
      </div>

      <div class="pay-box">
        <span class="pay-icon">${icon('coins', 12)}</span>
        <span class="pay-label">${labels.paid}</span>
        <span class="pay-value">${formatMoney(invoice.paid)} KD</span>
      </div>

      <div class="pay-box">
        <span class="pay-icon">${icon('coins', 12)}</span>
        <span class="pay-label">${labels.remaining}</span>
        <span class="pay-value">${formatMoney(invoice.remaining)} KD</span>
      </div>

      <div class="pay-box">
        <span class="pay-icon">${icon('card', 12)}</span>
        <span class="pay-label">${labels.paymentMethod}</span>
        <span class="pay-value">
          ${lastPayment ? labels.paymentMethods[lastPayment.method] : '&mdash;'}
        </span>
      </div>
    </div>

    <div class="copy-footer">
      <span class="cf-item">${icon('mapPin', 8)} ${CLINIC_ADDRESS_EN}</span>
      <span class="cf-sep">&middot;</span>
      <span class="cf-item">${icon('phone', 8)} ${CLINIC_PHONE_EN}</span>
      <span class="cf-sep">&middot;</span>
      <span class="cf-item">${CLINIC_MOBILE_EN}</span>
    </div>

    <div class="thanks">
      &#9829; ${isArabic
      ? 'شكرًا لاختياركم عيادتنا'
      : 'Thank you for choosing our clinic'
    } &#9829;
    </div>
  </div>`;
}

export interface InvoiceRenderOptions {
  copies?: 1 | 2;
}

export function renderInvoiceHtml(
  invoice: InvoicePdfData,
  language: InvoiceLocale = 'ar',
  options: InvoiceRenderOptions = {},
): string {
  // Retain the legacy option parameter for callers while enforcing one copy.
  void options;
  const isArabic = language === 'ar';

  const labels: InvoicePdfLabels = isArabic
    ? {
      invoice: 'فاتورة',
      invoiceNo: 'رقم الفاتورة',
      date: 'التاريخ',
      patientName: 'اسم المريض',
      civilId: 'الرقم المدني',
      mobile: 'رقم الهاتف',
      service: 'الخدمة',
      code: 'الرمز',
      qty: 'الكمية',
      unitPrice: 'سعر الوحدة (د.ك)',
      total: 'الإجمالي (د.ك)',
      paid: 'المدفوع',
      remaining: 'المتبقي',
      paymentMethod: 'طريقة الدفع',
      additional: 'رسوم إضافية',
      fixed: 'رسوم ثابتة',
      percentage: 'رسوم إضافية',
      paymentMethods: {
        KNET: 'كي نت',
        LINK: 'لينك',
        OTHER: 'أخرى',
      },
      telephoneConsultation: 'استشارة هاتفية',
    }
    : {
      invoice: 'INVOICE',
      invoiceNo: 'Invoice No.',
      date: 'Date',
      patientName: 'Patient Name',
      civilId: 'Civil ID',
      mobile: 'Mobile Number',
      service: 'SERVICE',
      code: 'CODE',
      qty: 'QTY',
      unitPrice: 'UNIT PRICE (KD)',
      total: 'TOTAL (KD)',
      paid: 'Paid',
      remaining: 'Remaining',
      paymentMethod: 'PAYMENT METHOD',
      additional: 'Additional Charges',
      fixed: 'Fixed Charge',
      percentage: 'Additional Charge',
      paymentMethods: PAYMENT_METHOD_LABELS_EN,
      telephoneConsultation: 'Telephone consultation',
    };

  const copyHtml = renderInvoiceCopy(invoice, language, labels);
  const documentTitle = createInvoiceDocumentTitle(
    invoicePatientDisplayName(invoice.patient, language, invoice.patientNameSnapshot),
    invoice.invoiceNumber,
  );

  return `
<!DOCTYPE html>
<html lang="${language}" dir="${isArabic ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(documentTitle)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Naskh+Arabic:wght@400;700&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; }

  @page {
    size: A4;
    margin: 0;
  }

  body {
    font-family: 'Noto Naskh Arabic', 'Arial', sans-serif;
    color: #1F2430;
    margin: 0;
    padding: 0;
    background: #FFFFFF;
  }

  .sheet {
    width: 210mm;
    min-height: 297mm;
    margin: 0 auto;
    background: #FFFFFF;
    display: flex;
    flex-direction: column;
  }

  .invoice-copy {
    flex: 0 0 auto;
    min-height: 148.5mm;
    display: flex;
    flex-direction: column;
    padding: 5mm 12mm;
  }

  .cut-line {
    border-top: 1px dashed #CCCCCC;
    margin: 2px 0;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 8px;
  }

  .cut-line::after {
    content: '${isArabic ? '✂' : '✂'}';
    font-size: 8px;
    color: #999999;
    background: #FFFFFF;
    padding: 0 4px;
  }

  .copy {
    flex: 0 0 auto;
    min-height: 138.5mm;
    position: relative;
    border: 1px solid #E1E6EF;
    border-radius: 6px;
    padding: 5mm 8mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  .watermark {
    position: absolute;
    top: 35%;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 60px;
    font-weight: bold;
    color: #C4362B;
    opacity: 0.15;
    transform: rotate(-25deg);
    z-index: 10;
  }

  .top-bar {
    height: 2.5px;
    width: 100%;
    border-radius: 999px;
    background: #C4362B;
    margin-bottom: 7px;
  }

  .c-header {
    display: grid;
    grid-template-columns: 42px minmax(0,1fr) auto minmax(120px,1fr);
    align-items: center;
    gap: 8px;
    padding-bottom: 7px;
    border-bottom: 1px solid #E1E6EF;
    margin-bottom: 7px;
  }

  .c-header .logo {
    width: 40px;
    height: 40px;
    object-fit: contain;
  }

  .clinic-name-ar {
    font-family: 'Noto Naskh Arabic', 'Noto Sans Arabic', sans-serif;
    font-size: 12.5px;
    line-height: 1.4;
    font-weight: bold;
    color: #102F63;
    direction: rtl;
  }

  .clinic-name-en {
    font-size: 10px;
    line-height: 1.35;
    font-weight: 700;
    color: #102F63;
  }

  .divider {
    width: 1px;
    align-self: stretch;
    background: #DCE3EE;
  }

  .doctor-info {
    text-align: right;
  }

  .doctor-info .doctor-name {
    font-family: 'Noto Naskh Arabic', 'Noto Sans Arabic', sans-serif;
    font-size: 12px;
    line-height: 1.4;
    font-weight: bold;
    color: #102F63;
    direction: rtl;
  }

  .doctor-info .doctor-title {
    font-family: 'Noto Naskh Arabic', 'Noto Sans Arabic', sans-serif;
    font-size: 8.2px;
    line-height: 1.4;
    color: #4B5694;
    direction: rtl;
    margin-top: 1px;
  }

  .c-icon {
    flex: 0 0 8px;
    width: 8px;
    height: 8px;
    color: #4B5694;
  }

  .c-icon svg {
    display: block;
    width: 8px;
    height: 8px;
  }

  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 7px;
  }

  .consultation-badge {
    align-self: flex-start;
    margin: 0 0 4px;
    padding: 1px 6px;
    border-radius: 8px;
    background: #EEF4FF;
    color: #102F63;
    font-size: 8px;
    font-weight: 700;
  }

  .invoice-title {
    font-size: 15px;
    line-height: 1.3;
    font-weight: 800;
    color: #111844;
    letter-spacing: 1px;
  }

  .invoice-title .arrow {
    color: #4B5694;
    font-weight: normal;
    padding: 0 5px;
  }

  .meta-inline {
    display: flex;
    gap: 7px;
  }

  .meta-chip {
    display: flex;
    align-items: center;
    gap: 3px;
    background: #F3F7FC;
    border: 1px solid #DCE3EE;
    border-radius: 5px;
    padding: 4px 8px;
    font-size: 8.2px;
    line-height: 1.35;
    color: #102F63;
  }

  .meta-chip svg {
    flex-shrink: 0;
  }

  .meta-chip b {
    font-weight: 700;
  }

  .patient-row {
    display: flex;
    gap: 8px;
    background: #F8FBFF;
    border: 1px solid #DCE3EE;
    border-radius: 6px;
    padding: 7px 10px;
    margin-bottom: 0;
  }

  .p-field {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: 9px;
    line-height: 1.45;
  }

  .p-icon {
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #E4EDF9;
    color: #17447F;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .p-icon svg {
    display: block;
    width: 10px;
    height: 10px;
  }

  .p-label {
    color: #7D879B;
    flex-shrink: 0;
  }

  .p-value {
    font-weight: bold;
    color: #1F2430;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }

  .p-value.ar {
    font-family: 'Noto Naskh Arabic', 'Noto Sans Arabic', sans-serif;
    direction: rtl;
  }

  table.items {
    width: 100%;
    flex: 0 0 auto;
    border-collapse: collapse;
    margin-bottom: 0;
  }

  table.items th {
    background: #102F63;
    color: #FFFFFF;
    padding: 4px 7px;
    font-size: 8.2px;
    line-height: 1.3;
    text-align: ${isArabic ? 'right' : 'left'};
  }

  table.items td {
    padding: 4px 7px;
    font-size: 8.6px;
    line-height: 1.35;
    border-bottom: 1px solid #EEF1F6;
  }

  table.items tbody tr:only-child td {
    padding-top: 7px;
    padding-bottom: 7px;
  }

  table.items td.col-service { overflow-wrap: anywhere; }

  table.items tr:nth-child(even) td {
    background: #F7F9FC;
  }

  table.items tr.charge-row td {
    background: #FFF6EC;
    font-style: italic;
  }

  .col-qty,
  .col-price,
  .col-total,
  .col-code {
    text-align: center;
  }

  table.items th.col-qty,
  table.items th.col-price,
  table.items th.col-total,
  table.items th.col-code {
    text-align: center;
  }

  .replacement-note {
    text-align: center;
    font-size: 8.2px;
    line-height: 1.4;
    color: #C4362B;
    font-weight: bold;
    margin-bottom: 0;
    padding: 5px;
    border: 1px solid #E0A09A;
    border-radius: 4px;
    background: #FFF5F4;
  }

  .pay-row {
    display: flex;
    gap: 7px;
    margin-top: 0;
    padding-top: 0;
    margin-bottom: 0;
  }

  .pay-box {
    flex: 1;
    min-width: 0;
    min-height: 17mm;
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr);
    grid-template-rows: auto auto;
    align-content: center;
    align-items: center;
    column-gap: 7px;
    row-gap: 2px;
    border: 1px solid #AABBD4;
    border-radius: 6px;
    padding: 7px 8px;
    background: #F8FBFF;
  }

  .pay-icon {
    grid-row: 1 / span 2;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #E4EDF9;
    color: #17447F;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .pay-icon svg {
    display: block;
    width: 13px;
    height: 13px;
  }

  .pay-label {
    grid-column: 2;
    min-width: 0;
    font-size: 8px;
    line-height: 1.3;
    color: #7D879B;
    display: block;
  }

  .pay-value {
    grid-column: 2;
    min-width: 0;
    font-size: 11px;
    line-height: 1.3;
    font-weight: bold;
    color: #102F63;
    display: block;
  }

  .copy-footer {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 7px;
    font-size: 7px;
    line-height: 1.4;
    color: #4B5694;
    border-top: 1px solid #EEF1F6;
    padding-top: 6px;
    margin-bottom: 0;
  }

  .copy-footer .cf-item {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  .copy-footer .cf-item svg {
    flex-shrink: 0;
  }

  .copy-footer .cf-sep {
    color: #C7D2E3;
  }

  .thanks {
    text-align: center;
    font-style: italic;
    font-size: 8.2px;
    line-height: 1.4;
    color: #4B5694;
  }

  @media print {
    body {
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    tr { break-inside: avoid; }
  }
</style>
</head>

<body>
  <div class="sheet">
    <div class="invoice-copy">
      ${copyHtml}
    </div>
  </div>
</body>
</html>`;
}

// Re-added — this existed in the previous version of this file and is kept
// for compatibility with any caller (frontend or backend) that imports it.
// Only pre-fills a WhatsApp message; WhatsApp does not allow attaching a
// file via a wa.me link, so the user still attaches the downloaded PDF
// manually inside the chat that opens.
export function buildWhatsAppShareUrl(
  patientPhone: string,
  invoiceNumber: string,
  language: InvoiceLocale = 'ar',
): string {
  const digitsOnly = patientPhone.replace(/[^\d]/g, '');

  const message =
    language === 'ar'
      ? `مرفق فاتورتكم رقم ${invoiceNumber} من مركز العيادات التخصصية.`
      : `Attached is your invoice No. ${invoiceNumber} from Specialized Clinics Center.`;

  return `https://wa.me/${digitsOnly}?text=${encodeURIComponent(message)}`;
}
