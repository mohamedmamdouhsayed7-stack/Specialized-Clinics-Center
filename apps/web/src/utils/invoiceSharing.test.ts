import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import en from '../i18n/locales/en.json' with { type: 'json' };
import ar from '../i18n/locales/ar.json' with { type: 'json' };
import {
  buildWhatsAppUrl,
  buildSmsUrl,
  getInvoiceWhatsAppPhone,
  selectInvoiceWhatsAppPhone,
} from './invoiceSharing.ts';

const telephoneInvoice = (patientPhoneSnapshot: string | null) => ({
  isTelephoneConsultation: true,
  patientPhoneSnapshot,
  patient: { phone: '+96555555555' },
});

test('telephone consultation with snapshot uses the snapshot', () => {
  assert.equal(
    getInvoiceWhatsAppPhone(telephoneInvoice('+96569094016')),
    '96569094016',
  );
});

test('telephone consultation without snapshot does not use the master phone', () => {
  assert.equal(selectInvoiceWhatsAppPhone(telephoneInvoice(null)), '');
  assert.equal(getInvoiceWhatsAppPhone(telephoneInvoice(null)), null);
});

test('telephone consultation with an empty snapshot does not use the master phone', () => {
  assert.equal(selectInvoiceWhatsAppPhone(telephoneInvoice('   ')), '');
  assert.equal(getInvoiceWhatsAppPhone(telephoneInvoice('   ')), null);
});

test('ordinary invoice preserves snapshot and legacy fallback behavior', () => {
  assert.equal(
    getInvoiceWhatsAppPhone({
      patientPhoneSnapshot: '+201207637591',
      patient: { phone: '+96555555555' },
    }),
    '201207637591',
  );
  assert.equal(
    getInvoiceWhatsAppPhone({ patient: { phone: '+96555555555' } }),
    '96555555555',
  );
});

test('invalid or missing recipients cannot generate a WhatsApp URL', () => {
  assert.equal(buildWhatsAppUrl('', 'Invoice'), null);
  assert.equal(buildWhatsAppUrl('123', 'Invoice'), null);
  assert.equal(buildWhatsAppUrl('96512345678', 'Invoice'), null);
  assert.equal(
    getInvoiceWhatsAppPhone({
      patientPhoneSnapshot: null,
      patient: { phone: '+96512345678' },
    }),
    null,
  );
  assert.equal(
    buildWhatsAppUrl('96569094016', 'Invoice #1 & مرحبا'),
    'https://wa.me/96569094016?text=Invoice%20%231%20%26%20%D9%85%D8%B1%D8%AD%D8%A8%D8%A7',
  );
});

test('SMS action URL uses the selected normalized recipient and encodes the message', () => {
  assert.equal(
    buildSmsUrl('96569094018', 'Invoice #1 & مرحبا'),
    'sms:96569094018?body=Invoice%20%231%20%26%20%D9%85%D8%B1%D8%AD%D8%A8%D8%A7',
  );
});

test('Arabic and English unavailable-phone messages are available', () => {
  assert.equal(
    en.invoices.whatsappConsultationPhoneUnavailable,
    'A consultation phone number is unavailable for this telephone consultation.',
  );
  assert.equal(
    ar.invoices.whatsappConsultationPhoneUnavailable,
    'رقم هاتف الاستشارة غير متاح لهذه الاستشارة الهاتفية.',
  );
});

test('recipient selection does not retain a previous invoice phone', () => {
  const firstInvoice = telephoneInvoice('+96569094016');
  const secondInvoice = telephoneInvoice(null);

  assert.equal(selectInvoiceWhatsAppPhone(firstInvoice), '+96569094016');
  assert.equal(selectInvoiceWhatsAppPhone(secondInvoice), '');
});
