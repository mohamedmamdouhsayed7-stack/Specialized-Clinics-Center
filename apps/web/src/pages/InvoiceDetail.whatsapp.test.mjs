import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';

const currentDirectory = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(currentDirectory, '../..');

function createInvoice({
  id,
  invoiceNumber,
  isTelephoneConsultation,
  patientPhoneSnapshot = null,
  patientPhone,
}) {
  const telephoneConsultation = isTelephoneConsultation;

  return {
    id,
    invoiceNumber,
    visitId: telephoneConsultation ? `visit-${id}` : null,
    patientId: `patient-${id}`,
    patientNameSnapshot: `Synthetic ${id}`,
    patientPhoneSnapshot,
    isTelephoneConsultation: telephoneConsultation,
    status: 'DRAFT',
    subtotal: '10.00',
    total: '10.00',
    paid: '0.00',
    remaining: '10.00',
    paymentStatus: 'UNPAID',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    invoiceItems: [{
      id: `item-${id}`,
      serviceId: null,
      serviceNameSnapshot: 'Synthetic consultation',
      unitPriceSnapshot: '10.00',
      quantity: 1,
      lineTotal: '10.00',
      service: { code: null },
    }],
    additionalCharges: [],
    patient: {
      id: `patient-${id}`,
      civilId: null,
      fullNameAr: `Synthetic ${id}`,
      fullNameEn: `Synthetic ${id}`,
      phone: patientPhone,
    },
    visit: telephoneConsultation
      ? {
          id: `visit-${id}`,
          type: 'TELEPHONE_CONSULTATION',
          visitDate: '2026-01-01T00:00:00.000Z',
          diagnosis: null,
        }
      : null,
  };
}

test('InvoiceDetail resets WhatsApp recipient state when invoice changes', async (t) => {
  const invoices = {
    A: createInvoice({
      id: 'A',
      invoiceNumber: '0000236',
      isTelephoneConsultation: true,
      patientPhoneSnapshot: '+96569094016',
      patientPhone: '+96555555555',
    }),
    B: createInvoice({
      id: 'B',
      invoiceNumber: 'TC-B',
      isTelephoneConsultation: true,
      patientPhone: '+96555555556',
    }),
    C: createInvoice({
      id: 'C',
      invoiceNumber: 'LEG-C',
      isTelephoneConsultation: false,
      patientPhone: '+96555555557',
    }),
  };

  const server = await createServer({
    root: webRoot,
    configFile: resolve(webRoot, 'vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());

  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  t.after(() => browser.close());

  const whatsappUrls = [];

  const waitForWhatsAppCount = async (count) => {
    for (let attempt = 0; attempt < 50 && whatsappUrls.length !== count; attempt += 1) {
      await delay(20);
    }
    assert.equal(whatsappUrls.length, count);
  };

  const createInvoicePage = async (invoiceId) => {
    const page = await browser.newPage();
    const cdp = await page.createCDPSession();
    await cdp.send('Page.enable');
    cdp.on('Page.frameRequestedNavigation', ({ url }) => {
      if (new globalThis.URL(url).hostname === 'wa.me') whatsappUrls.push(url);
    });
    page.on('dialog', (dialog) => {
      if (dialog.type() === 'beforeunload') void dialog.dismiss();
    });
    const waitForText = (text) => page.waitForFunction(
      (expected) => globalThis.document.body.innerText.includes(expected),
      {},
      text,
    );
    const clickButtonByText = async (text) => {
      await page.waitForFunction(
        (expected) => [...globalThis.document.querySelectorAll('button')]
          .some((button) => button.innerText.trim() === expected),
        {},
        text,
      );
      await page.evaluate((expected) => {
        [...globalThis.document.querySelectorAll('button')]
          .find((button) => button.innerText.trim() === expected)
          ?.click();
      }, text);
    };

    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new globalThis.URL(request.url());

      if (url.origin === origin && url.pathname.startsWith('/api/')) {
        const body = url.pathname === '/api/auth/refresh'
          ? {
              accessToken: 'synthetic-test-token',
              user: {
                id: 'synthetic-admin',
                email: 'synthetic@example.invalid',
                name: 'Synthetic Admin',
                role: 'ADMIN',
              },
            }
          : url.pathname === '/api/payments'
            ? []
            : url.pathname.startsWith('/api/invoices/')
              ? invoices[url.pathname.split('/').at(-1)]
              : null;

        void request.respond({
          status: body ? 200 : 404,
          contentType: 'application/json',
          body: JSON.stringify(body ?? { message: 'Not found' }),
        });
        return;
      }

      void request.continue();
    });

    await page.goto(`${origin}/invoices/${invoiceId}`, { waitUntil: 'domcontentloaded' });
    await waitForText(invoices[invoiceId].invoiceNumber);
    await page.evaluate(() => {
      globalThis.addEventListener('beforeunload', (event) => {
        event.preventDefault();
        event.returnValue = '';
      });
    });

    const openWhatsAppFlow = async () => {
      await page.locator('button[aria-haspopup="menu"]').click();
      await clickButtonByText('Send via WhatsApp');
      const modal = page.locator('div.fixed.inset-0.z-50');
      await modal.wait();
      const modalButtons = await page.$$('div.fixed.inset-0.z-50 button');
      await modalButtons[1].click();
    };

    return { page, openWhatsAppFlow, waitForText };
  };

  const firstInvoicePage = await createInvoicePage('A');
  const { page, openWhatsAppFlow, waitForText } = firstInvoicePage;

  await openWhatsAppFlow();
  await waitForWhatsAppCount(1);
  assert.equal(new globalThis.URL(whatsappUrls[0]).pathname, '/96569094016');
  assert.ok(new globalThis.URL(whatsappUrls[0]).searchParams.get('text')?.includes('0000236'));

  const navigateWithinInvoiceDetail = async (invoiceId) => {
    const invoiceResponse = page.waitForResponse((response) => (
      new globalThis.URL(response.url()).pathname === `/api/invoices/${invoiceId}`
    ));
    await page.evaluate((nextId) => {
      globalThis.history.pushState({}, '', `/invoices/${nextId}`);
      globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'));
    }, invoiceId);
    await invoiceResponse;
    await waitForText(invoices[invoiceId].invoiceNumber);
  };

  await navigateWithinInvoiceDetail('B');
  assert.equal(await page.$$('input[type="tel"]').then((inputs) => inputs.length), 0);
  await waitForText(
    'A consultation phone number is unavailable for this telephone consultation.',
  );

  await openWhatsAppFlow();
  await waitForText('This patient has no phone number');
  assert.equal(whatsappUrls.length, 1, 'missing telephone snapshot must not open WhatsApp');

  await navigateWithinInvoiceDetail('C');
  assert.ok((await page.$eval('body', (body) => body.innerText)).includes('+96555555557'));

  await openWhatsAppFlow();
  await waitForWhatsAppCount(2);
  assert.equal(new globalThis.URL(whatsappUrls[1]).pathname, '/96555555557');
});

test('SMS recipient dialog handles consultation snapshots, manual numbers, and ordinary invoices', async (t) => {
  const invoices = {
    A: createInvoice({
      id: 'A',
      invoiceNumber: '0000236',
      isTelephoneConsultation: true,
      patientPhoneSnapshot: '+96569094017',
      patientPhone: '+96555555551',
    }),
    B: createInvoice({
      id: 'B',
      invoiceNumber: 'TC-SMS-MISSING',
      isTelephoneConsultation: true,
      patientPhone: '+96555555552',
    }),
    C: createInvoice({
      id: 'C',
      invoiceNumber: 'LEG-SMS-ORDINARY',
      isTelephoneConsultation: false,
      patientPhone: '+96555555553',
    }),
  };
  const server = await createServer({
    root: webRoot,
    configFile: resolve(webRoot, 'vite.config.ts'),
    plugins: [{
      name: 'capture-sms-handoff',
      enforce: 'pre',
      transform(code, id) {
        if (!id.replaceAll('\\', '/').split('?')[0].endsWith('/src/pages/InvoiceDetail.tsx')) return;
        const handoff = 'const url = buildSmsUrl(phone, message);';
        const original = `${handoff}\n\n        window.location.assign(url);`;
        assert.ok(code.includes(original), 'SMS handoff must be intercepted before running this test');
        return code.replace(original, `${handoff}\n        void globalThis.captureSmsHandoff(url);`);
      },
    }],
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());

  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  t.after(() => browser.close());

  const pageErrors = [];
  const pdfRequests = [];
  const smsUrls = [];
  const createInvoicePage = async (invoiceId) => {
    const invoicePage = await browser.newPage();
    await invoicePage.exposeFunction('captureSmsHandoff', (url) => smsUrls.push(url));
    await invoicePage.evaluateOnNewDocument(() => {
      Object.defineProperty(globalThis.navigator, 'share', { value: undefined });
    });
    invoicePage.on('dialog', (dialog) => {
      if (dialog.type() === 'beforeunload') void dialog.dismiss();
    });
    invoicePage.on('pageerror', (error) => pageErrors.push(error.message));
    await invoicePage.setRequestInterception(true);
    invoicePage.on('request', (request) => {
      const url = new globalThis.URL(request.url());
      if (url.origin === origin && url.pathname.startsWith('/api/')) {
        if (/^\/api\/invoices\/[ABC]\/pdf\/share$/.test(url.pathname)) {
          pdfRequests.push(url.pathname);
          void request.respond({
            status: 200,
            contentType: 'application/pdf',
            body: '%PDF-1.4 synthetic invoice fixture',
          });
          return;
        }
        const body = url.pathname === '/api/auth/refresh'
          ? {
              accessToken: 'synthetic-test-token',
              user: {
                id: 'synthetic-admin',
                email: 'synthetic@example.invalid',
                name: 'Synthetic Admin',
                role: 'ADMIN',
              },
            }
          : url.pathname === '/api/payments'
            ? []
            : url.pathname.startsWith('/api/invoices/')
              ? invoices[url.pathname.split('/').at(-1)]
              : null;
        void request.respond({
          status: body ? 200 : 404,
          contentType: 'application/json',
          body: JSON.stringify(body ?? { message: 'Not found' }),
        });
        return;
      }
      void request.continue();
    });

    await invoicePage.goto(`${origin}/invoices/${invoiceId}`, { waitUntil: 'domcontentloaded' });
    await invoicePage.waitForFunction((invoiceNumber) => (
      globalThis.document.body.innerText.includes(invoiceNumber)
    ), {}, invoices[invoiceId].invoiceNumber);
    return invoicePage;
  };
  let page = await createInvoicePage('A');

  const openSmsDialog = async () => {
    await page.locator('button[aria-haspopup="menu"]').click();
    await page.waitForFunction(() => (
      [...globalThis.document.querySelectorAll('[role="menuitem"]')]
        .some((button) => button.innerText.trim() === 'Send via SMS')
    ));
    await page.evaluate(() => {
      [...globalThis.document.querySelectorAll('[role="menuitem"]')]
        .find((button) => button.innerText.trim() === 'Send via SMS')
        ?.click();
    });
    await page.waitForFunction(() => Boolean(globalThis.document.querySelector('[role="dialog"]')));
  };
  const sendSms = async (expectedPath) => {
    const expectedSmsCount = smsUrls.length + 1;
    const response = page.waitForResponse((item) => (
      new globalThis.URL(item.url()).pathname === expectedPath
    ));
    await page.evaluate(() => {
      [...globalThis.document.querySelectorAll('[role="dialog"] button')]
        .find((button) => button.innerText.trim() === 'Send SMS')
        ?.click();
    });
    assert.equal((await response).status(), 200);
    assert.equal(pdfRequests.at(-1), expectedPath);
    for (let attempt = 0; attempt < 50 && smsUrls.length !== expectedSmsCount; attempt += 1) {
      await delay(20);
    }
    assert.equal(smsUrls.length, expectedSmsCount);
    return new globalThis.URL(smsUrls.at(-1));
  };

  await openSmsDialog();
  assert.equal(await page.$eval('[role="dialog"] input[type="tel"]', (input) => input.value), '+96569094017');
  const snapshotSms = await sendSms('/api/invoices/A/pdf/share');
  assert.equal(snapshotSms.pathname, '96569094017');
  assert.ok(snapshotSms.searchParams.get('body')?.includes('0000236'));

  await page.close();
  page = await createInvoicePage('B');
  await openSmsDialog();
  const recipient = page.locator('[role="dialog"] input[type="tel"]');
  assert.equal(await page.$eval('[role="dialog"] input[type="tel"]', (input) => input.value), '');
  assert.equal(pdfRequests.length, 1, 'opening the missing-snapshot flow must not use the master phone');

  await recipient.fill('123');
  await page.evaluate(() => {
    [...globalThis.document.querySelectorAll('[role="dialog"] button')]
      .find((button) => button.innerText.trim() === 'Send SMS')
      ?.click();
  });
  await page.waitForFunction(() => globalThis.document.body.innerText.includes('This patient has no phone number'));
  assert.equal(pdfRequests.length, 1, 'invalid recipient must be rejected before preparing the PDF');

  await recipient.fill('+96569094018');
  assert.equal((await sendSms('/api/invoices/B/pdf/share')).pathname, '96569094018');

  await page.close();
  page = await createInvoicePage('C');
  await openSmsDialog();
  assert.equal(await page.$eval('[role="dialog"] input[type="tel"]', (input) => input.value), '+96555555553');
  assert.equal((await sendSms('/api/invoices/C/pdf/share')).pathname, '96555555553');
  assert.deepEqual(pageErrors, []);
});

test('TelephoneConsultationForm never copies the master phone and clears the entry when changing patients', async (t) => {
  const server = await createServer({
    root: webRoot,
    configFile: resolve(webRoot, 'vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());

  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const clickButtonByText = async (text) => {
    await page.waitForFunction((expected) => (
      [...globalThis.document.querySelectorAll('button')]
        .some((button) => button.innerText.trim() === expected)
    ), {}, text);
    await page.evaluate((expected) => {
      [...globalThis.document.querySelectorAll('button')]
        .find((button) => button.innerText.trim() === expected)
        ?.click();
    }, text);
  };
  let submittedBody;
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new globalThis.URL(request.url());

    if (url.origin === origin && url.pathname === '/api/auth/refresh') {
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          accessToken: 'synthetic-test-token',
          user: {
            id: 'synthetic-admin',
            email: 'synthetic@example.invalid',
            name: 'Synthetic Admin',
            role: 'ADMIN',
          },
        }),
      });
      return;
    }

    if (url.origin === origin && url.pathname === '/api/patients') {
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 'patient-a',
              fullNameAr: 'Synthetic Patient A',
              phone: '+96555555551',
              isArchived: false,
            },
            {
              id: 'patient-b',
              fullNameAr: 'Synthetic Patient B',
              phone: '+96555555552',
              isArchived: false,
            },
          ],
          meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
        }),
      });
      return;
    }

    if (url.origin === origin && url.pathname === '/api/services') {
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{
            id: 'service-1',
            name: 'Synthetic service',
            currentPrice: '10.00',
            isActive: true,
          }],
          meta: { total: 1, page: 1, limit: 100, totalPages: 1 },
        }),
      });
      return;
    }

    if (url.origin === origin && url.pathname === '/api/invoices/telephone-consultation') {
      submittedBody = JSON.parse(request.postData());
      void request.respond({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'synthetic-invoice', invoiceNumber: '000001' }),
      });
      return;
    }

    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      void request.respond({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not found' }),
      });
      return;
    }

    void request.continue();
  });

  await page.goto(`${origin}/invoices/telephone-consultation`, {
    waitUntil: 'domcontentloaded',
  });

  const search = page.locator('input[placeholder="Search by name, civil ID, or phone..."]');
  await search.fill('Synthetic');
  await page.waitForFunction(() => (
    [...globalThis.document.querySelectorAll('button')]
      .some((button) => button.innerText.includes('Synthetic Patient A'))
  ));
  await page.evaluate(() => {
    [...globalThis.document.querySelectorAll('button')]
      .find((button) => button.innerText.includes('Synthetic Patient A'))
      ?.click();
  });
  assert.equal(await page.$eval('input[type="tel"]', (input) => input.value), '');

  await page.type('input[type="tel"]', '69094016');
  const countrySelectIndex = await page.$$eval('select', (selects) => (
    selects.findIndex((select) => (
      [...select.options].some((option) => option.value === 'KW')
    ))
  ));
  assert.notEqual(countrySelectIndex, -1);
  let formSelects = await page.$$('select');
  await formSelects[countrySelectIndex].select('KW');
  assert.equal(await page.$eval('input[type="tel"]', (input) => input.value), '69094016');
  await clickButtonByText('Change');
  await page.locator('input[placeholder="Search by name, civil ID, or phone..."]').fill('Synthetic');
  await page.waitForFunction(() => (
    [...globalThis.document.querySelectorAll('button')]
      .some((button) => button.innerText.includes('Synthetic Patient B'))
  ));
  await page.evaluate(() => {
    [...globalThis.document.querySelectorAll('button')]
      .find((button) => button.innerText.includes('Synthetic Patient B'))
      ?.click();
  });
  assert.equal(await page.$eval('input[type="tel"]', (input) => input.value), '');
  formSelects = await page.$$('select');
  assert.equal(await formSelects[countrySelectIndex].evaluate((select) => select.value), '');

  await page.waitForFunction(() => (
    [...globalThis.document.querySelectorAll('select')]
      .some((select) => [...select.options].some((option) => option.value === 'service-1'))
  ));
  const selects = await page.$$('select');
  await selects[3].select('service-1');
  await page.waitForFunction(() => (
    [...globalThis.document.querySelectorAll('button')]
      .some((button) => button.innerText.trim() === 'Create draft invoice' && !button.disabled)
  ));
  await clickButtonByText('Create draft invoice');
  await page.waitForFunction(() => globalThis.location.pathname === '/invoices/synthetic-invoice');

  assert.equal(submittedBody.patientId, 'patient-b');
  assert.equal(Object.hasOwn(submittedBody, 'patientPhone'), false);
  assert.equal(JSON.stringify(submittedBody).includes('+96555555552'), false);
});
