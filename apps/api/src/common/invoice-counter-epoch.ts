import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

export const INVOICE_COUNTER_EPOCH_KEY = 'invoice_number_count_seq';

/**
 * Increments the counter change marker. Must run inside the same transaction
 * as the counter mutation it describes (invoice number allocation, latest
 * number release on hard delete, or manual counter set) so the marker and
 * the change commit or roll back together.
 */
export async function bumpInvoiceCounterEpoch(
  tx: Prisma.TransactionClient,
): Promise<void> {
  const updated = await tx.$executeRaw`
    UPDATE "InvoiceCounterEpoch"
    SET "epoch" = "epoch" + 1, "updatedAt" = now()
    WHERE "key" = ${INVOICE_COUNTER_EPOCH_KEY}
  `;
  if (updated !== 1) throw new Error('Invoice counter epoch row is missing');
}

/** Reads the current change marker. Read-only; safe outside a transaction. */
export async function readInvoiceCounterEpoch(
  client: PrismaService | Prisma.TransactionClient,
): Promise<bigint> {
  const [row] = await client.$queryRaw<Array<{ epoch: bigint }>>`
    SELECT "epoch" FROM "InvoiceCounterEpoch" WHERE "key" = ${INVOICE_COUNTER_EPOCH_KEY}
  `;
  if (!row) throw new Error('Invoice counter epoch row is missing');
  return row.epoch;
}
