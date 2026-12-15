ALTER TABLE "Invoice"
  ADD COLUMN "patientPhoneSnapshot" TEXT;

DO $$
DECLARE
  max_num BIGINT;
  next_sequence_value BIGINT;
BEGIN
  SELECT COALESCE(MAX(CAST(SUBSTRING("invoiceNumber" FROM '^(?:INV-)?([0-9]+)$') AS BIGINT)), 0)
    INTO max_num
  FROM "Invoice"
  WHERE "invoiceNumber" ~ '^(INV-)?[0-9]+$';

  SELECT CASE WHEN "is_called" THEN "last_value" + 1 ELSE "last_value" END
    INTO next_sequence_value
  FROM "invoice_number_seq";

  PERFORM setval(
    'invoice_number_seq',
    GREATEST(max_num + 1, COALESCE(next_sequence_value, 1)),
    false
  );
END $$;
