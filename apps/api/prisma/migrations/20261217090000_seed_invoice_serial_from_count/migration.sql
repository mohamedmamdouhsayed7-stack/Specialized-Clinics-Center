BEGIN;

LOCK TABLE "Invoice" IN SHARE ROW EXCLUSIVE MODE;

CREATE SEQUENCE invoice_number_count_seq AS BIGINT START WITH 1 CACHE 1;

DO $$
DECLARE
  first_number BIGINT;
BEGIN
  SELECT COUNT(*) + 1 INTO first_number FROM "Invoice";
  EXECUTE format('ALTER SEQUENCE invoice_number_count_seq RESTART WITH %s', first_number);
END $$;

COMMIT;
