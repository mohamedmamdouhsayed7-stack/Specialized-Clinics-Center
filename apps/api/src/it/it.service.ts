import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

const SEQUENCE_NAME = 'invoice_number_count_seq';
const ENTITY_TYPE = 'InvoiceNumberSequence';
const MAX_AVAILABLE_SCAN = 10000;

interface SequenceState {
  last_value: bigint;
  is_called: boolean;
}

@Injectable()
export class ItService {
  constructor(private readonly prisma: PrismaService) {}

  private format(value: bigint): string {
    return value.toString().padStart(7, '0');
  }

  private nextToAllocate(state: SequenceState): bigint {
    // is_called=false means last_value is reserved for reuse (or never used);
    // the next nextval returns last_value itself.
    return state.is_called ? state.last_value + 1n : state.last_value;
  }

  private async readSequenceState(client: PrismaService | Prisma.TransactionClient): Promise<SequenceState> {
    const [sequence] = await client.$queryRaw<SequenceState[]>`
      SELECT last_value, is_called FROM invoice_number_count_seq
    `;
    return sequence;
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
      // After a delete-triggered RESTART the sequence sits on the freed number
      // with is_called=false until the next invoice claims it.
      reservedForReuseNumber: sequence.is_called ? null : this.format(sequence.last_value),
    };
  }

  /** Read-only preview. Returns the comparison the operator must confirm. */
  async previewInvoiceCounter(targetNumber: string) {
    if (!/^\d{7,}$/.test(targetNumber)) {
      throw new BadRequestException('targetNumber must be a numeric invoice serial of at least 7 digits');
    }
    const target = BigInt(targetNumber);
    const formatted = this.format(target);

    const sequence = await this.readSequenceState(this.prisma);
    const currentNext = this.nextToAllocate(sequence);
    const existing = await this.prisma.invoice.findUnique({
      where: { invoiceNumber: formatted },
      select: { id: true },
    });

    return {
      currentNextNumber: this.format(currentNext),
      targetNumber: formatted,
      direction: target > currentNext ? 'forward' : target === currentNext ? 'unchanged' : 'backward',
      targetAlreadyUsed: Boolean(existing),
      allowed: target > currentNext && !existing,
    };
  }

  /**
   * Move the counter forward. Runs inside one transaction with the sequence
   * locked (ALTER SEQUENCE ... CACHE 1 blocks nextval until commit) and writes
   * the AuditLog row in the same transaction, so the change and its record
   * commit or roll back together.
   */
  async setInvoiceCounter(
    targetNumber: string,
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
    if (!/^\d{7,}$/.test(targetNumber)) {
      throw new BadRequestException('targetNumber must be a numeric invoice serial of at least 7 digits');
    }
    const target = BigInt(targetNumber);
    const formatted = this.format(target);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`ALTER SEQUENCE invoice_number_count_seq CACHE 1`;
      const sequence = await this.readSequenceState(tx);
      const currentNext = this.nextToAllocate(sequence);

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
