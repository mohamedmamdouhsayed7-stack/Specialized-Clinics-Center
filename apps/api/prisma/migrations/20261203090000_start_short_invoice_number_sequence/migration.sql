CREATE SEQUENCE IF NOT EXISTS invoice_number_short_seq START 1;

DO $$
DECLARE
  max_num BIGINT;
BEGIN
  SELECT COALESCE(MAX(CAST("invoiceNumber" AS BIGINT)), 0)
    INTO max_num
  FROM "Invoice"
  WHERE "invoiceNumber" ~ '^[0-9]+$';

  PERFORM setval('invoice_number_short_seq', max_num + 1, false);
END $$;
