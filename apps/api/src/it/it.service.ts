import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { bumpInvoiceCounterEpoch, readInvoiceCounterEpoch } from '../common/invoice-counter-epoch';

const SEQUENCE_NAME = 'invoice_number_count_seq';
const ENTITY_TYPE = 'InvoiceNumberSequence';
const MAX_AVAILABLE_SCAN = 10000;
// Manual counter moves may only target serials inside the 7-digit range.
// The natural sequence is free to continue past this cap; only the IT
// console's manual set is bounded so a typo cannot push nextval toward
// the BIGINT limit.
const MAX_MANUAL_TARGET = 9_999_999n;
const MIN_MANUAL_TARGET = 1n;
const PREVIEW_TOKEN_TTL = '5m';
const PREVIEW_PURPOSE = 'it-invoice-counter-preview';

interface SequenceState {
  last_value: bigint;
  is_called: boolean;
}

interface PreviewTokenPayload {
  purpose?: string;
  sub?: string;
  target?: string;
  lastValue?: string;
  isCalled?: boolean;
  epoch?: string;
}

@Injectable()
export class ItService {
  // Preview tokens are signed with a key derived from JWT_SECRET via HMAC, so
  // they can never be confused with access/refresh tokens: the auth guards
  // verify against JWT_SECRET itself and will reject these, and the IT set
  // endpoint verifies against this derived key only.
  private readonly previewSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
  ) {
    const jwtSecret = configService.getOrThrow<string>('JWT_SECRET');
    this.previewSecret = createHmac('sha256', jwtSecret)
      .update('scc:it-invoice-counter-preview:v1')
      .digest('hex');
  }

  private format(value: bigint): string {
    return value.toString().padStart(7, '0');
  }

  private nextToAllocate(state: SequenceState): bigint {
    // is_called=false means last_value is the next value nextval will return
    // (freshly seeded, manually restarted, or released by a delete).
    return state.is_called ? state.last_value + 1n : state.last_value;
  }

  private async readSequenceState(client: PrismaService | Prisma.TransactionClient): Promise<SequenceState> {
    const [sequence] = await client.$queryRaw<SequenceState[]>`
      SELECT last_value, is_called FROM invoice_number_count_seq
    `;
    return sequence;
  }

  /**
   * Validates a manually entered target before any SQL runs. Manual moves
   * are bounded to the 7-digit serial range; the natural counter may still
   * allocate beyond it.
   */
  private parseManualTarget(targetNumber: string): { target: bigint; formatted: string } {
    if (!/^\d{7,}$/.test(targetNumber ?? '')) {
      throw new BadRequestException(
        'targetNumber must be a numeric invoice serial of at least 7 digits',
      );
    }
    const target = BigInt(targetNumber);
    if (target < MIN_MANUAL_TARGET || target > MAX_MANUAL_TARGET) {
      throw new BadRequestException(
        `targetNumber must be between ${this.format(MIN_MANUAL_TARGET)} and ${this.format(MAX_MANUAL_TARGET)}`,
      );
    }
    return { target, formatted: this.format(target) };
  }

  private async firstAvailableNumber(from: bigint) {
    let candidate = from;
    for (let i = 0; i < MAX_AVAILABLE_SCAN; i++) {
      const invoiceNumber = this.format(candidate);
      const existing = await this.prisma.invoice.findUnique({
        where: { invoiceNumber },
        select: { id: true },
      });
      if (!existing) return candidate;
      candidate += 1n;
    }
    throw new ConflictException('Could not find an available invoice number within the scan limit');
  }

  /**
   * When is_called=false the sequence is staged on last_value: the next
   * nextval returns it. That alone does not prove the value was released by
   * a delete — it also happens after seeding or a manual restart. Only an
   * audit record of a permanent delete releasing this exact number upgrades
   * the state to "reserved for reuse".
   */
  private async describePendingAllocation(sequence: SequenceState) {
    if (sequence.is_called) return null;
    const number = this.format(sequence.last_value);
    const releaseAudit = await this.prisma.auditLog.findFirst({
      where: {
        entityType: 'Invoice',
        action: 'DELETE_PERMANENT',
        afterState: { path: ['invoiceNumberReleasedForReuse'], equals: number },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, entityId: true, createdAt: true },
    });
    return {
      number,
      kind: releaseAudit ? ('reserved-for-reuse' as const) : ('ready-to-allocate' as const),
      ...(releaseAudit
        ? { releasedAt: releaseAudit.createdAt.toISOString(), deletedInvoiceId: releaseAudit.entityId }
        : {}),
    };
  }

  /** Read-only snapshot. Takes no sequence lock and consumes no numbers. */
  async getInvoiceCounterDiagnostics() {
    const sequence = await this.readSequenceState(this.prisma);
    const nextRaw = this.nextToAllocate(sequence);
    const nextAvailable = await this.firstAvailableNumber(nextRaw);

    return {
      readAt: new Date().toISOString(),
      sequenceName: SEQUENCE_NAME,
      lastValue: sequence.last_value.toString(),
      isCalled: sequence.is_called,
      nextNumber: this.format(nextRaw),
      nextAvailableNumber: this.format(nextAvailable),
      pendingAllocation: await this.describePendingAllocation(sequence),
    };
  }

  /**
   * Read-only preview. Returns the comparison the operator must confirm plus
   * a short-lived signed token binding this user, the target, and the exact
   * sequence state that was displayed. The token is required by the set
   * endpoint and is re-validated under the sequence lock.
   */
  async previewInvoiceCounter(targetNumber: string, userId: string) {
    const { target, formatted } = this.parseManualTarget(targetNumber);

    const epoch = await readInvoiceCounterEpoch(this.prisma);
    const sequence = await this.readSequenceState(this.prisma);
    const currentNext = this.nextToAllocate(sequence);
    const existing = await this.prisma.invoice.findUnique({
      where: { invoiceNumber: formatted },
      select: { id: true },
    });

    const direction =
      target > currentNext ? 'forward' : target === currentNext ? 'unchanged' : 'backward';
    const allowed = direction === 'forward' && !existing;
    if (epoch !== await readInvoiceCounterEpoch(this.prisma)) {
      throw new ConflictException('Invoice counter changed during the preview; run a new preview before saving');
    }

    const previewToken = await this.jwtService.signAsync(
      {
        purpose: PREVIEW_PURPOSE,
        sub: userId,
        target: target.toString(),
        lastValue: sequence.last_value.toString(),
        isCalled: sequence.is_called,
        epoch: epoch.toString(),
      },
      { secret: this.previewSecret, expiresIn: PREVIEW_TOKEN_TTL },
    );

    return {
      currentNextNumber: this.format(currentNext),
      targetNumber: formatted,
      direction,
      targetAlreadyUsed: Boolean(existing),
      allowed,
      previewToken,
      previewExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };
  }

  /**
   * Move the counter forward. Requires a valid preview token matching this
   * user, target, and the sequence state shown at preview time. Runs inside
   * one transaction with the sequence locked (ALTER SEQUENCE ... CACHE 1
   * blocks nextval until commit) and writes the AuditLog row in the same
   * transaction, so the change and its record commit or roll back together.
   */
  async setInvoiceCounter(
    targetNumber: string,
    previewToken: string,
    reason: string,
    confirm: boolean,
    userId: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    if (!confirm) {
      throw new BadRequestException('Confirmation is required to change the invoice counter');
    }
    if (!reason?.trim()) {
      throw new BadRequestException('A reason is required to change the invoice counter');
    }
    const { target, formatted } = this.parseManualTarget(targetNumber);

    let payload: PreviewTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<PreviewTokenPayload>(previewToken ?? '', {
        secret: this.previewSecret,
      });
    } catch {
      throw new UnauthorizedException(
        'Preview token is invalid or expired; run a new preview before saving',
      );
    }
    if (
      payload.purpose !== PREVIEW_PURPOSE ||
      payload.sub !== userId ||
      payload.target !== target.toString()
    ) {
      throw new ConflictException(
        'Preview does not match this request; run a new preview before saving',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`ALTER SEQUENCE invoice_number_count_seq CACHE 1`;
      const sequence = await this.readSequenceState(tx);
      const currentNext = this.nextToAllocate(sequence);
      const epoch = await readInvoiceCounterEpoch(tx);

      // The epoch marker catches drift that last_value/is_called cannot see:
      // e.g. allocate-then-delete returns the sequence to the exact state the
      // preview captured, but the counter observably changed twice.
      if (
        payload.epoch !== epoch.toString() ||
        payload.lastValue !== sequence.last_value.toString() ||
        payload.isCalled !== sequence.is_called
      ) {
        throw new ConflictException(
          'Invoice counter changed since the preview; run a new preview before saving',
        );
      }

      if (target <= currentNext) {
        throw new BadRequestException(
          `Target ${formatted} must be greater than the current next number ${this.format(currentNext)}`,
        );
      }

      const existing = await tx.invoice.findUnique({
        where: { invoiceNumber: formatted },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException(`Invoice number ${formatted} is already in use`);
      }

      // RESTART WITH target makes the next nextval return target itself.
      await tx.$executeRawUnsafe(`ALTER SEQUENCE invoice_number_count_seq RESTART WITH ${target.toString()}`);
      await bumpInvoiceCounterEpoch(tx);

      await tx.auditLog.create({
        data: {
          userId,
          action: 'IT_INVOICE_COUNTER_SET',
          entityType: ENTITY_TYPE,
          entityId: SEQUENCE_NAME,
          beforeState: {
            lastValue: sequence.last_value.toString(),
            isCalled: sequence.is_called,
            nextNumber: this.format(currentNext),
          },
          afterState: {
            nextNumber: formatted,
            reason: reason.trim(),
          },
          ipAddress,
          userAgent,
        },
      });

      return {
        previousNextNumber: this.format(currentNext),
        nextNumber: formatted,
      };
    });
  }

  async listOperations() {
    const logs = await this.prisma.auditLog.findMany({
      where: { entityType: ENTITY_TYPE },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    return logs.map((log) => ({
      id: log.id,
      action: log.action,
      createdAt: log.createdAt,
      user: log.user ? { id: log.user.id, name: log.user.name, email: log.user.email } : null,
      beforeState: log.beforeState,
      afterState: log.afterState,
      ipAddress: log.ipAddress,
    }));
  }
}
