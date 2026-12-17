import { randomUUID } from 'crypto';
import { PrismaClient, UserRole, InvoiceStatus, InvoicePaymentStatus } from '@prisma/client';
import { InvoicesService } from './invoices.service';

jest.setTimeout(30000);

const nextNumber = (invoiceNumber: string) =>
  String(BigInt(invoiceNumber) + 1n).padStart(7, '0');

describe('invoice number reuse after hard delete of the latest allocation (disposable PostgreSQL)', () => {
  const prisma = new PrismaClient();
  const auditService = { log: jest.fn(), logUserAction: jest.fn() };
  const invoices = () => new InvoicesService(prisma as never, auditService as never);
  const invoiceIds: string[] = [];
  let userId: string;

  beforeAll(async () => {
    await prisma.$connect();
    const user = await prisma.user.create({
      data: {
        email: `invoice-seq-${randomUUID()}@example.test`,
        passwordHash: 'integration-test-hash',
        name: 'Invoice Sequence Test Admin',
        role: UserRole.ADMIN,
      },
      select: { id: true },
    });
    userId = user.id;
  });

  afterEach(async () => {
    const ids = invoiceIds.splice(0);
    const payments = ids.length
      ? await prisma.payment.findMany({ where: { invoiceId: { in: ids } }, select: { id: true } })
      : [];
    const paymentIds = payments.map(({ id }) => id);
    await prisma.paymentAllocation.deleteMany({
      where: { OR: [{ invoiceId: { in: ids } }, { paymentId: { in: paymentIds } }] },
    });
    await prisma.payment.deleteMany({ where: { invoiceId: { in: ids } } });
    await prisma.invoiceItem.deleteMany({ where: { invoiceId: { in: ids } } });
    await prisma.invoiceAdditionalCharge.deleteMany({ where: { invoiceId: { in: ids } } });
    await prisma.invoice.deleteMany({ where: { id: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    if (userId) {
      await prisma.auditLog.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    await prisma.$disconnect();
  });

  async function createDraft() {
    const invoice = await invoices().createTelephoneConsultation({
      patientName: `Sequence test ${randomUUID()}`,
      items: [{ serviceName: 'Consultation', unitPrice: 10 }],
    }, userId);
    invoiceIds.push(invoice.id);
    return invoice;
  }

  async function hardDelete(id: string) {
    return invoices().hardDelete(id, userId, UserRole.ADMIN, '127.0.0.1', 'invoice-seq-spec');
  }

  it('reuses the number of the latest unpaid draft exactly once, then continues the sequence', async () => {
    const first = await createDraft();
    expect(first.invoiceNumber).toMatch(/^\d{7,}$/);
    await hardDelete(first.id);
    expect(await prisma.invoice.findUnique({ where: { id: first.id } })).toBeNull();

    const second = await createDraft();
    expect(second.invoiceNumber).toBe(first.invoiceNumber);

    const third = await createDraft();
    expect(third.invoiceNumber).toBe(nextNumber(first.invoiceNumber));
    expect(new Set([second.invoiceNumber, third.invoiceNumber]).size).toBe(2);
  });

  it('does not fill gaps left by deleting an older draft', async () => {
    const older = await createDraft();
    const newer = await createDraft();
    expect(newer.invoiceNumber).toBe(nextNumber(older.invoiceNumber));

    await hardDelete(older.id);

    const created = await createDraft();
    expect(created.invoiceNumber).not.toBe(older.invoiceNumber);
    expect(created.invoiceNumber).toBe(nextNumber(newer.invoiceNumber));
  });

  it('reuses the number of a deleted issued invoice that still holds the latest allocation', async () => {
    const issued = await createDraft();
    await prisma.invoice.update({
      where: { id: issued.id },
      data: { status: InvoiceStatus.ISSUED, issuedAt: new Date(), issuedById: userId },
    });

    await hardDelete(issued.id);

    const created = await createDraft();
    expect(created.invoiceNumber).toBe(issued.invoiceNumber);
  });

  it('reuses the number of a deleted void invoice that still holds the latest allocation', async () => {
    const voided = await createDraft();
    await prisma.invoice.update({
      where: { id: voided.id },
      data: { status: InvoiceStatus.VOID },
    });

    await hardDelete(voided.id);

    const created = await createDraft();
    expect(created.invoiceNumber).toBe(voided.invoiceNumber);
  });

  it('reuses the number of a deleted partially paid invoice that still holds the latest allocation', async () => {
    const paid = await createDraft();
    await prisma.invoice.update({
      where: { id: paid.id },
      data: { paid: 5, remaining: 5, paymentStatus: InvoicePaymentStatus.PARTIALLY_PAID },
    });

    await hardDelete(paid.id);

    const created = await createDraft();
    expect(created.invoiceNumber).toBe(paid.invoiceNumber);
  });

  it('reuses the number of a deleted issued and fully paid telephone invoice, then continues', async () => {
    // Mirrors the reported case: telephone consultation issued, payment
    // recorded, permanently deleted, then the next invoice takes the number.
    const consultation = await createDraft();

    await invoices().updateStatus(
      consultation.id,
      { status: InvoiceStatus.ISSUED, paymentMethod: 'OTHER' },
      userId,
      UserRole.ADMIN,
    );
    const issuedInvoice = await prisma.invoice.findUniqueOrThrow({ where: { id: consultation.id } });
    expect(issuedInvoice.status).toBe(InvoiceStatus.ISSUED);
    expect(issuedInvoice.paymentStatus).toBe(InvoicePaymentStatus.PAID);
    expect(await prisma.payment.count({ where: { invoiceId: consultation.id, status: 'RECORDED' } })).toBe(1);

    await hardDelete(consultation.id);
    expect(await prisma.payment.count({ where: { invoiceId: consultation.id } })).toBe(0);

    const reused = await createDraft();
    expect(reused.invoiceNumber).toBe(consultation.invoiceNumber);

    const next = await createDraft();
    expect(next.invoiceNumber).toBe(nextNumber(consultation.invoiceNumber));
  });

  it('keeps invoice numbers unique when creates race a direct draft delete', async () => {
    const draft = await createDraft();
    const base = BigInt(draft.invoiceNumber);

    const [deleted, created] = await Promise.all([
      hardDelete(draft.id),
      Promise.all(Array.from({ length: 6 }, () => createDraft())),
    ]);

    expect(deleted).toEqual({ id: draft.id, deleted: true });
    const numbers = created.map((invoice) => invoice.invoiceNumber);
    expect(new Set(numbers).size).toBe(numbers.length);
    // If creation took a newer number before the delete committed, that newer
    // number stays consumed; the freed number may be reused at most once.
    expect(numbers.filter((number) => number === draft.invoiceNumber).length).toBeLessThanOrEqual(1);
    for (const number of numbers) {
      const value = BigInt(number);
      expect(value).toBeGreaterThanOrEqual(base);
      expect(value).toBeLessThanOrEqual(base + 6n);
    }
  });

  it('keeps the deleted number reserved when the delete transaction rolls back', async () => {
    const draft = await createDraft();

    // A nonexistent audit userId violates the AuditLog FK after the sequence
    // restart ran, forcing the whole delete transaction to roll back.
    await expect(invoices().hardDelete(draft.id, randomUUID(), UserRole.ADMIN))
      .rejects.toThrow('Invoice cannot be permanently deleted');

    expect(await prisma.invoice.findUnique({ where: { id: draft.id } })).not.toBeNull();

    const created = await createDraft();
    expect(created.invoiceNumber).not.toBe(draft.invoiceNumber);
    expect(created.invoiceNumber).toBe(nextNumber(draft.invoiceNumber));
  });

  it('keeps the reused number distinguishable in the audit log by invoice id', async () => {
    const draft = await createDraft();
    await hardDelete(draft.id);
    const reused = await createDraft();
    expect(reused.invoiceNumber).toBe(draft.invoiceNumber);

    const logs = await prisma.auditLog.findMany({
      where: { entityType: 'Invoice', entityId: { in: [draft.id, reused.id] } },
      orderBy: { createdAt: 'asc' },
    });
    const deletion = logs.find((log) => log.entityId === draft.id && log.action === 'DELETE_PERMANENT');
    const creation = logs.find((log) => log.entityId === reused.id && log.action === 'CREATE');
    expect(deletion?.beforeState).toMatchObject({ invoiceNumber: draft.invoiceNumber });
    expect(deletion?.afterState).toMatchObject({ invoiceNumberReleasedForReuse: draft.invoiceNumber });
    expect(creation?.afterState).toMatchObject({ invoiceNumber: reused.invoiceNumber });
    expect(deletion?.entityId).not.toBe(creation?.entityId);
  });

  it('ignores legacy INV- numbers and leaves the sequence untouched', async () => {
    const legacy = await prisma.invoice.create({
      data: {
        invoiceNumber: `INV-LEGACY-${randomUUID()}`,
        patientNameSnapshot: 'Legacy patient',
        status: InvoiceStatus.DRAFT,
        subtotal: 1,
        total: 1,
        paid: 0,
        remaining: 1,
        paymentStatus: InvoicePaymentStatus.UNPAID,
        createdById: userId,
      },
    });
    invoiceIds.push(legacy.id);

    const before = await createDraft();
    await hardDelete(legacy.id);
    const after = await createDraft();

    expect(after.invoiceNumber).toBe(nextNumber(before.invoiceNumber));
    expect(after.invoiceNumber).not.toBe(before.invoiceNumber);
  });

  it('keeps telephone consultations, issuance, and replacements on the same sequence', async () => {
    const consultation = await createDraft();

    await invoices().updateStatus(
      consultation.id,
      { status: InvoiceStatus.ISSUED, paymentMethod: 'OTHER' },
      userId,
      UserRole.ADMIN,
    );

    const replacement = await invoices().createReplacement(
      consultation.id,
      { items: [{ serviceName: 'Replacement consult', unitPrice: 5 }] },
      userId,
      UserRole.ADMIN,
    );
    invoiceIds.push(replacement.id);

    expect(replacement.invoiceNumber).toBe(nextNumber(consultation.invoiceNumber));
    expect(replacement.status).toBe(InvoiceStatus.DRAFT);
  });
});
