BEGIN;

-- Block allocations while checking whether the new sequence has been used.
ALTER SEQUENCE invoice_number_count_seq CACHE 1;

DO $$
DECLARE
  new_sequence_used BOOLEAN;
  previous_serial BIGINT;
BEGIN
  SELECT is_called INTO new_sequence_used FROM invoice_number_count_seq;

  IF new_sequence_used OR EXISTS (
    SELECT 1 FROM "AuditLog"
    WHERE "entityType" = 'Invoice' AND action = 'CREATE'
      AND "afterState"->>'invoiceNumber' ~ '^[0-9]{7,}$'
  ) THEN
    -- The audit check also covers a new draft whose number has been reclaimed.
    RETURN;
  END IF;

  SELECT COALESCE(MAX("invoiceNumber"::BIGINT), 0) INTO previous_serial
  FROM "Invoice"
  WHERE "invoiceNumber" ~ '^[0-9]{6}$';

  IF previous_serial > 0 THEN
    EXECUTE format('ALTER SEQUENCE invoice_number_count_seq RESTART WITH %s', previous_serial + 1);
  END IF;
END $$;

COMMIT;
