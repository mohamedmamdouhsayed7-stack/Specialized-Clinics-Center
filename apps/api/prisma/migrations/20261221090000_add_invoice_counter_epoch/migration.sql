-- Monotonic change marker for the invoice number counter state. It is
-- incremented inside the same transaction that allocates an invoice number,
-- releases the latest number on hard delete, or moves the counter manually,
-- so the IT console can detect counter drift even when last_value/is_called
-- return to a previously seen combination.
CREATE TABLE "InvoiceCounterEpoch" (
    "key" TEXT NOT NULL,
    "epoch" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceCounterEpoch_pkey" PRIMARY KEY ("key")
);

INSERT INTO "InvoiceCounterEpoch" ("key", "epoch") VALUES ('invoice_number_count_seq', 0);
