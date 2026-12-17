import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../database/prisma.service';
import { InvoicesService } from '../invoices/invoices.service';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import { UserRole } from '@prisma/client';

jest.setTimeout(120000);

const pad7 = (value: bigint) => value.toString().padStart(7, '0');

describe('IT console access and invoice counter tools (disposable PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let invoicesService: InvoicesService;
  let itToken: string;
  let adminToken: string;
  let receptionistToken: string;
  let itUserId: string;
  let adminUserId: string;
  let receptionistUserId: string;
  const createdInvoiceIds: string[] = [];

  async function login(email: string, password: string) {
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password })
      .expect(200);
    return response.body.accessToken as string;
  }

  async function currentNextNumber(): Promise<bigint> {
    const [sequence] = await prisma.$queryRaw<Array<{ last_value: bigint; is_called: boolean }>>`
      SELECT last_value, is_called FROM invoice_number_count_seq
    `;
    return sequence.is_called ? sequence.last_value + 1n : sequence.last_value;
  }

  async function sequenceState() {
    const [sequence] = await prisma.$queryRaw<Array<{ last_value: bigint; is_called: boolean }>>`
      SELECT last_value, is_called FROM invoice_number_count_seq
    `;
    return sequence;
  }

  function preview(target: string) {
    return request(app.getHttpServer())
      .get(`/api/it/invoice-counter/preview?target=${target}`)
      .set('Authorization', `Bearer ${itToken}`);
  }

  async function previewTokenFor(target: string): Promise<string> {
    const response = await preview(target).expect(200);
    expect(response.body.allowed).toBe(true);
    return response.body.previewToken as string;
  }

  async function createInvoiceThroughService() {
    const invoice = await invoicesService.createTelephoneConsultation(
      {
        patientName: `IT counter spec ${randomUUID()}`,
        items: [{ serviceName: 'Consultation', unitPrice: 10 }],
      },
      itUserId,
    );
    createdInvoiceIds.push(invoice.id);
    return invoice;
  }

  async function counterSetAuditCount(): Promise<number> {
    return prisma.auditLog.count({
      where: { entityType: 'InvoiceNumberSequence', action: 'IT_INVOICE_COUNTER_SET' },
    });
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();

    prisma = app.get<PrismaService>(PrismaService);
    invoicesService = app.get<InvoicesService>(InvoicesService);

    const passwordHash = await argon2.hash('it-test-password');
    const suffix = randomUUID();

    const itUser = await prisma.user.create({
      data: {
        email: `it.user.${suffix}@test.com`,
        passwordHash,
        name: 'IT Operator',
        role: UserRole.ADMIN,
        isActive: true,
        itAccess: true,
      },
    });
    itUserId = itUser.id;

    const admin = await prisma.user.create({
      data: {
        email: `plain.admin.${suffix}@test.com`,
        passwordHash,
        name: 'Plain Admin',
        role: UserRole.ADMIN,
        isActive: true,
      },
    });
    adminUserId = admin.id;

    const receptionist = await prisma.user.create({
      data: {
        email: `it.receptionist.${suffix}@test.com`,
        passwordHash,
        name: 'IT-less Receptionist',
        role: UserRole.RECEPTIONIST,
        isActive: true,
      },
    });
    receptionistUserId = receptionist.id;

    itToken = await login(itUser.email, 'it-test-password');
    adminToken = await login(admin.email, 'it-test-password');
    receptionistToken = await login(receptionist.email, 'it-test-password');
  });

  afterAll(async () => {
    const userIds = [itUserId, adminUserId, receptionistUserId].filter(Boolean);
    await prisma.paymentAllocation.deleteMany({ where: { payment: { recordedById: { in: userIds } } } });
    await prisma.payment.deleteMany({ where: { recordedById: { in: userIds } } });
    await prisma.invoiceItem.deleteMany({ where: { invoice: { createdById: { in: userIds } } } });
    await prisma.invoiceAdditionalCharge.deleteMany({ where: { invoice: { createdById: { in: userIds } } } });
    await prisma.invoice.deleteMany({ where: { OR: [{ id: { in: createdInvoiceIds } }, { createdById: { in: userIds } }] } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.auditLog.deleteMany({ where: { entityType: 'InvoiceNumberSequence' } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  describe('access control', () => {
    it('rejects unauthenticated requests', async () => {
      await request(app.getHttpServer()).get('/api/it/invoice-counter').expect(401);
      await request(app.getHttpServer()).get('/api/it/operations').expect(401);
      await request(app.getHttpServer()).post('/api/it/invoice-counter').send({}).expect(401);
    });

    it('rejects an ADMIN without the IT flag on every endpoint', async () => {
      await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .get('/api/it/invoice-counter/preview?target=9999999')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ targetNumber: '9999999', previewToken: 'x', reason: 'x', confirm: true })
        .expect(403);
      await request(app.getHttpServer())
        .get('/api/it/operations')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
    });

    it('rejects a RECEPTIONIST without the IT flag', async () => {
      await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .expect(403);
    });
  });

  describe('invoice counter diagnostics', () => {
    it('returns a read-only snapshot with time, next number, and pending state', async () => {
      const before = await currentNextNumber();
      const response = await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);

      expect(response.body.sequenceName).toBe('invoice_number_count_seq');
      expect(response.body.readAt).toBeDefined();
      expect(response.body.nextNumber).toBe(pad7(before));
      expect(response.body.nextAvailableNumber).toMatch(/^\d{7,}$/
      );
      // pendingAllocation is either null (is_called) or a classified state.
      if (response.body.pendingAllocation !== null) {
        expect(['ready-to-allocate', 'reserved-for-reuse']).toContain(
          response.body.pendingAllocation.kind,
        );
        expect(response.body.pendingAllocation.number).toMatch(/^\d{7,}$/);
      }
      // The read consumed nothing.
      expect(await currentNextNumber()).toBe(before);
    });

    it('reports reserved-for-reuse only when the audit log proves a delete released the pending number', async () => {
      // A freshly created-then-deleted invoice holds the latest allocation,
      // so its number is staged on the sequence with is_called=false.
      const draft = await createInvoiceThroughService();
      await invoicesService.hardDelete(draft.id, itUserId, UserRole.ADMIN, '127.0.0.1', 'it-spec');

      const response = await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);

      expect(response.body.pendingAllocation).toMatchObject({
        number: draft.invoiceNumber,
        kind: 'reserved-for-reuse',
        deletedInvoiceId: draft.id,
      });
      expect(response.body.pendingAllocation.releasedAt).toBeDefined();
    });

    it('reports ready-to-allocate after a manual counter set, not reserved-for-reuse', async () => {
      const next = await currentNextNumber();
      const target = next + 500n;
      const token = await previewTokenFor(pad7(target));
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(target), previewToken: token, reason: 'ready-state probe', confirm: true })
        .expect(201);

      const response = await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);

      // RESTART leaves is_called=false on the new target, but no delete
      // released it — the audit log must not label it reserved-for-reuse.
      expect(response.body.pendingAllocation).toMatchObject({
        number: pad7(target),
        kind: 'ready-to-allocate',
      });
      expect(response.body.pendingAllocation.releasedAt).toBeUndefined();
    });
  });

  describe('invoice counter preview', () => {
    it('reports forward, unchanged, backward, and used targets without writing', async () => {
      const next = await currentNextNumber();

      const forward = await preview(pad7(next + 5n)).expect(200);
      expect(forward.body).toMatchObject({ direction: 'forward', allowed: true });
      expect(forward.body.previewToken).toBeDefined();
      expect(forward.body.previewExpiresAt).toBeDefined();

      const unchanged = await preview(pad7(next)).expect(200);
      expect(unchanged.body).toMatchObject({ direction: 'unchanged', allowed: false });

      const backward = await preview(pad7(next - 5n)).expect(200);
      expect(backward.body).toMatchObject({ direction: 'backward', allowed: false });

      // A number already held by an existing invoice is never allowed.
      const [existing] = await prisma.$queryRaw<Array<{ invoiceNumber: string }>>`
        SELECT "invoiceNumber" FROM "Invoice" WHERE "invoiceNumber" ~ '^[0-9]{7,}$' LIMIT 1
      `;
      if (existing) {
        const used = await preview(existing.invoiceNumber).expect(200);
        expect(used.body.targetAlreadyUsed).toBe(true);
        expect(used.body.allowed).toBe(false);
      }

      expect(await currentNextNumber()).toBe(next);
    });

    it('rejects malformed and out-of-range targets', async () => {
      for (const target of ['123', 'abc', '0000000', '10000000', '99999999999999999999999']) {
        const response = await preview(target).expect(400);
        expect(response.body.message).toMatch(/targetNumber/);
      }
    });
  });

  describe('invoice counter set', () => {
    it('requires reason, confirmation, and a preview token', async () => {
      const next = await currentNextNumber();
      const target = pad7(next + 50n);
      const token = await previewTokenFor(target);

      // Missing token fails DTO validation.
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, reason: 'test', confirm: true })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, previewToken: token, reason: 'test', confirm: false })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, previewToken: token, reason: '   ', confirm: true })
        .expect(400);

      expect(await currentNextNumber()).toBe(next);
    });

    it('moves the counter forward and the next allocation uses the new number', async () => {
      const next = await currentNextNumber();
      const target = next + 20n;
      const token = await previewTokenFor(pad7(target));

      const response = await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(target), previewToken: token, reason: 'IT spec forward move', confirm: true })
        .expect(201);

      expect(response.body).toEqual({ previousNextNumber: pad7(next), nextNumber: pad7(target) });
      expect(await currentNextNumber()).toBe(target);

      const [{ nextval }] = await prisma.$queryRaw<Array<{ nextval: bigint }>>`
        SELECT nextval('invoice_number_count_seq') as nextval
      `;
      expect(nextval).toBe(target);
    });

    it('rejects a forged or malformed preview token', async () => {
      const next = await currentNextNumber();
      const target = pad7(next + 70n);

      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, previewToken: 'not-a-jwt', reason: 'forged', confirm: true })
        .expect(401);

      // A real access token is signed with JWT_SECRET, not the derived
      // preview key, so it is rejected as a preview credential.
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, previewToken: itToken, reason: 'access token as preview', confirm: true })
        .expect(401);

      expect(await currentNextNumber()).toBe(next);
    });

    it('rejects a preview token when used as a login credential', async () => {
      const next = await currentNextNumber();
      const previewToken = await previewTokenFor(pad7(next + 80n));

      // The preview token is signed with a derived key, so the JWT auth
      // guard must refuse it on every protected route.
      await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${previewToken}`)
        .expect(401);
      await request(app.getHttpServer())
        .get('/api/invoices')
        .set('Authorization', `Bearer ${previewToken}`)
        .expect(401);
    });

    it('rejects backward, unchanged, duplicate, and stale-preview targets server-side', async () => {
      const next = await currentNextNumber();

      // Backward / unchanged still need valid preview tokens to reach the check.
      const backwardToken = (await preview(pad7(next - 1n)).expect(200)).body.previewToken;
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next - 1n), previewToken: backwardToken, reason: 'backward attempt', confirm: true })
        .expect(400);
      const unchangedToken = (await preview(pad7(next)).expect(200)).body.previewToken;
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next), previewToken: unchangedToken, reason: 'unchanged attempt', confirm: true })
        .expect(400);

      // Duplicate: an invoice already holding the target number.
      const duplicateTarget = next + 100n;
      const duplicate = await prisma.invoice.create({
        data: {
          invoiceNumber: pad7(duplicateTarget),
          patientNameSnapshot: 'IT duplicate probe',
          status: 'DRAFT',
          subtotal: 1,
          total: 1,
          paid: 0,
          remaining: 1,
          paymentStatus: 'UNPAID',
          createdById: itUserId,
        },
      });
      createdInvoiceIds.push(duplicate.id);
      const duplicateToken = (await preview(pad7(duplicateTarget)).expect(200)).body.previewToken;
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(duplicateTarget), previewToken: duplicateToken, reason: 'duplicate attempt', confirm: true })
        .expect(409);

      // Stale preview: move the counter past a previously previewed target,
      // then the old target must be rejected on execution.
      const staleTarget = next + 30n;
      const staleToken = (await preview(pad7(staleTarget)).expect(200)).body.previewToken;
      const moverToken = (await preview(pad7(next + 60n)).expect(200)).body.previewToken;
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next + 60n), previewToken: moverToken, reason: 'move past stale target', confirm: true })
        .expect(201);
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(staleTarget), previewToken: staleToken, reason: 'stale preview attempt', confirm: true })
        .expect(409);
    });

    it('rejects a preview token after the counter moved, even when the target is still ahead and unused', async () => {
      const next = await currentNextNumber();
      const target = next + 200n;
      const auditsBefore = await counterSetAuditCount();
      const token = await previewTokenFor(pad7(target));

      // An invoice created after the preview advances the sequence, but the
      // target remains forward and unused — only the state check can reject.
      await createInvoiceThroughService();
      expect(await currentNextNumber()).toBe(next + 1n);

      const response = await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(target), previewToken: token, reason: 'stale but still valid target', confirm: true })
        .expect(409);
      expect(response.body.message).toMatch(/changed since the preview/i);

      // The counter did not move and no successful set was logged.
      expect(await currentNextNumber()).toBe(next + 1n);
      expect(await counterSetAuditCount()).toBe(auditsBefore);
    });

    it('rejects saving with a different target than the previewed one', async () => {
      const next = await currentNextNumber();
      const token = await previewTokenFor(pad7(next + 210n));

      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next + 220n), previewToken: token, reason: 'target swapped after preview', confirm: true })
        .expect(409);

      expect(await currentNextNumber()).toBe(next);
    });

    it('lets only one of two concurrent saves built on the same preview succeed', async () => {
      const next = await currentNextNumber();
      const target = next + 300n;
      const token = await previewTokenFor(pad7(target));
      const body = {
        targetNumber: pad7(target),
        previewToken: token,
        reason: 'concurrent save race',
        confirm: true,
      };

      const [first, second] = await Promise.all([
        request(app.getHttpServer())
          .post('/api/it/invoice-counter')
          .set('Authorization', `Bearer ${itToken}`)
          .send(body),
        request(app.getHttpServer())
          .post('/api/it/invoice-counter')
          .set('Authorization', `Bearer ${itToken}`)
          .send(body),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(await currentNextNumber()).toBe(target);
    });

    it('rejects a replayed preview after allocate-then-delete restores identical sequence state', async () => {
      // Reach is_called=false (a released number staged for reuse) so that
      // create-then-delete returns last_value/is_called to the same values.
      const setup = await createInvoiceThroughService();
      await invoicesService.hardDelete(setup.id, itUserId, UserRole.ADMIN, '127.0.0.1', 'it-spec');

      const stateBefore = await sequenceState();
      expect(stateBefore.is_called).toBe(false);

      const next = await currentNextNumber();
      const target = next + 200n;
      const auditsBefore = await counterSetAuditCount();
      const staleToken = await previewTokenFor(pad7(target));

      // Allocate the pending number, then delete it permanently: the
      // sequence returns to exactly the state captured by the preview.
      const invoice = await createInvoiceThroughService();
      await invoicesService.hardDelete(invoice.id, itUserId, UserRole.ADMIN, '127.0.0.1', 'it-spec');

      const stateAfter = await sequenceState();
      expect(stateAfter.last_value).toBe(stateBefore.last_value);
      expect(stateAfter.is_called).toBe(stateBefore.is_called);
      expect(await currentNextNumber()).toBe(next);

      // last_value/is_called alone cannot detect this drift — the epoch
      // marker advanced twice (allocation + release) and must reject it.
      const response = await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(target), previewToken: staleToken, reason: 'replayed preview', confirm: true })
        .expect(409);
      expect(response.body.message).toMatch(/changed since the preview/i);

      expect(await currentNextNumber()).toBe(next);
      expect(await counterSetAuditCount()).toBe(auditsBefore);

      // A fresh preview against the restored state succeeds.
      const freshToken = await previewTokenFor(pad7(target));
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(target), previewToken: freshToken, reason: 'fresh preview after replay rejection', confirm: true })
        .expect(201);
      expect(await currentNextNumber()).toBe(target);
    });

    it('rejects out-of-range targets on save without touching the counter', async () => {
      const next = await currentNextNumber();

      for (const target of ['10000000', '99999999999999999999999']) {
        await request(app.getHttpServer())
          .post('/api/it/invoice-counter')
          .set('Authorization', `Bearer ${itToken}`)
          .send({ targetNumber: target, previewToken: 'irrelevant', reason: 'out of range', confirm: true })
          .expect(400);
      }

      expect(await currentNextNumber()).toBe(next);
    });
  });

  describe('IT operations log', () => {
    it('records who changed the counter, when, and before/after values with the reason', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/it/operations')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);

      const entries = response.body.filter(
        (entry: { action?: string }) => entry.action === 'IT_INVOICE_COUNTER_SET',
      );
      expect(entries.length).toBeGreaterThanOrEqual(2);

      const latest = entries[0];
      expect(latest.user.email).toContain('@test.com');
      expect(latest.beforeState.nextNumber).toBeDefined();
      expect(latest.afterState.nextNumber).toBeDefined();
      expect(latest.afterState.reason).toBeDefined();
    });

    it('is not visible to an admin without IT access', async () => {
      await request(app.getHttpServer())
        .get('/api/it/operations')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
    });
  });
});
