import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../database/prisma.service';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import { UserRole } from '@prisma/client';

jest.setTimeout(120000);

const pad7 = (value: bigint) => value.toString().padStart(7, '0');

describe('IT console access and invoice counter tools (disposable PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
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
        .send({ targetNumber: '9999999', reason: 'x', confirm: true })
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
    it('returns a read-only snapshot with time, next number, and reuse state', async () => {
      const before = await currentNextNumber();
      const response = await request(app.getHttpServer())
        .get('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);

      expect(response.body.sequenceName).toBe('invoice_number_count_seq');
      expect(response.body.readAt).toBeDefined();
      expect(response.body.nextNumber).toBe(pad7(before));
      expect(response.body.nextAvailableNumber).toMatch(/^\d{7,}$/);
      // The read consumed nothing.
      expect(await currentNextNumber()).toBe(before);
    });
  });

  describe('invoice counter preview', () => {
    it('reports forward, unchanged, backward, and used targets without writing', async () => {
      const next = await currentNextNumber();

      const forward = await request(app.getHttpServer())
        .get(`/api/it/invoice-counter/preview?target=${pad7(next + 5n)}`)
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);
      expect(forward.body).toMatchObject({ direction: 'forward', allowed: true });

      const unchanged = await request(app.getHttpServer())
        .get(`/api/it/invoice-counter/preview?target=${pad7(next)}`)
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);
      expect(unchanged.body).toMatchObject({ direction: 'unchanged', allowed: false });

      const backward = await request(app.getHttpServer())
        .get(`/api/it/invoice-counter/preview?target=${pad7(next - 5n)}`)
        .set('Authorization', `Bearer ${itToken}`)
        .expect(200);
      expect(backward.body).toMatchObject({ direction: 'backward', allowed: false });

      // A number already held by an existing invoice is never allowed.
      const [existing] = await prisma.$queryRaw<Array<{ invoiceNumber: string }>>`
        SELECT "invoiceNumber" FROM "Invoice" WHERE "invoiceNumber" ~ '^[0-9]{7,}$' LIMIT 1
      `;
      if (existing) {
        const used = await request(app.getHttpServer())
          .get(`/api/it/invoice-counter/preview?target=${existing.invoiceNumber}`)
          .set('Authorization', `Bearer ${itToken}`)
          .expect(200);
        expect(used.body.targetAlreadyUsed).toBe(true);
        expect(used.body.allowed).toBe(false);
      }

      expect(await currentNextNumber()).toBe(next);
    });

    it('rejects malformed targets', async () => {
      await request(app.getHttpServer())
        .get('/api/it/invoice-counter/preview?target=123')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(400);
      await request(app.getHttpServer())
        .get('/api/it/invoice-counter/preview?target=abc')
        .set('Authorization', `Bearer ${itToken}`)
        .expect(400);
    });
  });

  describe('invoice counter set', () => {
    it('requires reason and confirmation', async () => {
      const next = await currentNextNumber();
      const target = pad7(next + 50n);

      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, reason: 'test', confirm: false })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: target, reason: '   ', confirm: true })
        .expect(400);

      expect(await currentNextNumber()).toBe(next);
    });

    it('moves the counter forward and the next allocation uses the new number', async () => {
      const next = await currentNextNumber();
      const target = next + 20n;

      const response = await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(target), reason: 'IT spec forward move', confirm: true })
        .expect(201);

      expect(response.body).toEqual({ previousNextNumber: pad7(next), nextNumber: pad7(target) });
      expect(await currentNextNumber()).toBe(target);

      const [{ nextval }] = await prisma.$queryRaw<Array<{ nextval: bigint }>>`
        SELECT nextval('invoice_number_count_seq') as nextval
      `;
      expect(nextval).toBe(target);
    });

    it('rejects backward, unchanged, duplicate, and stale-preview targets server-side', async () => {
      const next = await currentNextNumber();

      // Backward / unchanged.
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next - 1n), reason: 'backward attempt', confirm: true })
        .expect(400);
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next), reason: 'unchanged attempt', confirm: true })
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
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(duplicateTarget), reason: 'duplicate attempt', confirm: true })
        .expect(409);

      // Stale preview: move the counter past a previously previewed target,
      // then the old target must be rejected on execution.
      const staleTarget = next + 30n;
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(next + 60n), reason: 'move past stale target', confirm: true })
        .expect(201);
      await request(app.getHttpServer())
        .post('/api/it/invoice-counter')
        .set('Authorization', `Bearer ${itToken}`)
        .send({ targetNumber: pad7(staleTarget), reason: 'stale preview attempt', confirm: true })
        .expect(400);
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
      expect(latest.afterState.reason).toBe('move past stale target');
    });

    it('is not visible to an admin without IT access', async () => {
      await request(app.getHttpServer())
        .get('/api/it/operations')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
    });
  });
});
