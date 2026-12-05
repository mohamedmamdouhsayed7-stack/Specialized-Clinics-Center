# Schema rollout and recovery notes

The quick appointment and telephone consultation migrations are expand-only for
existing rows: they relax `NOT NULL`, add nullable snapshot fields, add a
`BOOLEAN NOT NULL DEFAULT false`, and add the `TELEPHONE_CONSULTATION` enum
value. They do not delete or rewrite existing business rows. PostgreSQL cannot
drop an enum value with a simple down migration, and nullable feature rows are
not compatible with the previous application's assumptions.

The invoice enhancement migration is additive. It adds the nullable
`Invoice.patientPhoneSnapshot` field and preserves `invoice_number_seq` for
compatibility with older application instances. A follow-up migration creates
`invoice_number_short_seq`, seeded above the greatest existing unprefixed
numeric invoice number. Legacy `INV-<number>` values do not advance the new
sequence and remain unchanged. The database unique constraint protects the
shared invoice-number namespace.

Verification evidence must be read with its date and scope. On 2026-12-04, a
clean `npm ci --include=dev` on Node 22.23.4 / npm 10.9.9 was followed by the
complete root build, workspace lint, and all 28 API suites / 517 tests. The
three previously failing suites (invoice E2E, PDF template, and backup
integration) passed, as did 11 web sharing/browser tests. API migrations were
applied only to newly created, internal-network PostgreSQL 16.16 databases
using synthetic data; no persistent database was used. The invoice sequence
was verified to preserve `000123` and `INV-1788803016897` and to assign
`000124` next; the latter was visible in the browser and extracted from a
generated PDF. Browser tests validate the SMS URL and recipient selection but
do not verify handoff to a Windows messaging application or send messages.

The latest production dependency audit after compatible lockfile updates
reported 0 critical, 16 high, and 8 moderate findings; the full audit reported
0 critical, 23 high, 23 moderate, and 3 low findings. No candidate production
advisory was absent from `origin/main`. Remediation of the remaining high
findings requires major NestJS, Puppeteer, or React Router upgrades and is
outside this feature release. A previous run on a predecessor candidate
reported 25 passed and 3 failed API suites (436 passed and 81 failed tests)
because invoice E2E setup hit a refresh-token foreign-key error, PDF tests
could not find Chrome, and backup integration used a mismatched PostgreSQL
client. That historical result is superseded by the verification above.

## Deployment order

1. Take a pre-migration backup and verify it is readable. Rehearse the migration
   against an isolated copy containing synthetic data before production rollout.
   This legacy-schema backup is for isolated forward recovery; the new
   application's in-place restore guard will reject it.
2. Run the Prisma migration step separately from the new API rollout, while the
   old API still serves legacy-shaped data. The production API image also runs
   `prisma migrate deploy` before starting NestJS, so its startup migration is a
   no-op after this step and the API will not start if migration deployment
   fails.
3. Validate the migrated schema and existing records, then take and verify a
   post-migration backup containing completed records for every migration in
   the release. Keep this as the first backup accepted by the new application's
   in-place restore guard, and complete this step before allowing feature rows.
4. Start the new API and verify its health and existing patient-linked
   appointment, visit, invoice, payment, and report workflows.
5. Drain all old API instances before making the new appointment and telephone
   consultation flows available in the frontend. Do not let an old API instance
   continue serving after the new API has created rows with nullable patient or
   visit relations, or the new visit enum value.
6. Deploy the frontend only after the new API is healthy, smoke-test the
   appointment and telephone consultation flows, then monitor errors and
   database health during rollout.

## Application and schema compatibility

| Application | Schema | Compatibility |
| --- | --- | --- |
| Old application | Old schema | Supported legacy combination. |
| New application | New schema | Supported target combination. Migrations must be applied before the new API starts. |
| Old application | Expanded schema before feature records exist | Temporarily compatible only while all data remains legacy-shaped; this is a recovery window, not the normal rollout target. Rehearse it against an isolated copy before relying on it. |
| Old application | Expanded schema after quick appointments, telephone consultation visits, or invoices with nullable patient/visit relations exist | Unsafe. The old application assumes required relations and does not understand the new visit enum value. Roll forward with a compatible application instead. |
| New application | Old schema | Unsafe and unsupported. Required nullable columns and the telephone consultation enum value are missing; apply migrations before starting the new API. |

The new migrations are additive for legacy records, but that does not make a
new-schema/old-application rollback safe after feature-specific records have
been written. The deployment process must ensure migrations finish before the
new API starts, and the frontend must not expose the new flows while old API
instances remain active.

The new migrations can be applied before the new API while only legacy-shaped
rows exist. If rollout fails before any new feature rows are written, the old
application can be restored while retaining the expanded schema, subject to a
successful isolated compatibility rehearsal. Once a patient-less appointment,
telephone consultation enum value, or invoice with a nullable patient/visit has
been written, do not roll back to the old application. Recover by rolling
forward with a compatible application release or by using the controlled
recovery procedure below.

## Backup restore and disaster recovery

The in-place restore endpoint accepts backups only when their compressed SQL
contains completed records for every migration in the running application's
Prisma migration directory. It takes the pre-restore safety backup only after
this compatibility check, and keeps the `psql` restore atomic with
`ON_ERROR_STOP` and `--single-transaction`.

A backup from before the feature migrations is intentionally rejected by the
new application: its `--clean` SQL would replace the current schema with the
older schema. Do not bypass the guard or restore that backup directly into the
live database. Restore it into an isolated database, apply and validate the
current forward migrations there, verify records, reports, exports, and
invoices, and only then use the organization's approved database recovery and
traffic-switch procedure. The application does not automatically migrate a
database after restore.

A current backup containing all required migration records can be restored by
the current application. If application rollback is required after new feature
data exists, use a forward-compatible release; restoring an old application
binary is not a safe rollback strategy.

## Invoice serial and consultation phone compatibility

Historical invoice numbers, including `INV-000001` values, remain unchanged
and searchable. The new API uses a separate PostgreSQL sequence for unprefixed
numeric invoice numbers. It starts above any existing unprefixed numeric value
but ignores `INV-<number>` history. The API formats the serial with a minimum
width of six digits and preserves it when a draft is issued. If an existing
unprefixed numeric value is already larger than `999999`, the next value stays
higher and will also be longer than six digits; historical invoice numbers are
never rewritten.

Telephone consultation phone values are optional. A caller-supplied phone
must be an explicit international number, is validated with the numbering
plan, normalized to E.164, and persisted in
`Invoice.patientPhoneSnapshot`. National-format values must be converted by
the client after an explicit country selection; the API does not infer a
country. If no phone is supplied, the consultation snapshot remains `NULL`;
the service does not silently copy or validate the patient's current master
phone, and it never updates that master value.

Phone behavior is channel-specific:

| Invoice/channel | With a consultation or invoice snapshot | Without a snapshot |
| --- | --- | --- |
| Telephone consultation form | The operator explicitly enters the consultation number; selecting a patient does not prefill it from the master record. | The API omits `patientPhone`, and the consultation snapshot remains `NULL`. |
| Invoice details display | Telephone consultations display `patientPhoneSnapshot`. | Telephone consultations display no phone; `patient.phone` is not used as a fallback. |
| PDF rendering | Telephone consultations render `patientPhoneSnapshot`. | Telephone consultations render no phone; `patient.phone` is not used as a fallback. |
| SMS sharing | The recipient field opens with the consultation snapshot and can be edited. | The recipient field opens empty; the operator may enter a recipient. It does not automatically use `patient.phone`. |
| WhatsApp sharing | The consultation snapshot is the recipient; it is normalized and validated before a URL is built. | Sharing is blocked with an unavailable-number message. `patient.phone` is never used as a fallback. |
| Ordinary/legacy invoice details and PDF | The current `patient.phone` is shown first; `patientPhoneSnapshot` is used if there is no master phone. | The current `patient.phone` is shown when present. |
| Ordinary/legacy SMS and WhatsApp | `patientPhoneSnapshot` is preferred; `patient.phone` is the fallback. WhatsApp still requires a valid normalized number. | `patient.phone` is the fallback when present; otherwise the recipient remains unavailable. |

Telephone consultation snapshots are independent of the patient's master
phone and are never copied back to or used to update that record. Older
telephone invoices without a snapshot also display no phone in invoice details
or PDFs; SMS allows manual recipient entry, while WhatsApp is blocked as
described in the table.

## Date-time API compatibility

Appointment and visit write APIs require an explicit timezone (`Z` or a numeric
offset). The existing web client sends an ISO UTC timestamp ending in `Z`, and
the updated client may send an explicit Kuwait offset; both preserve the same
instant. A timezone-less timestamp remains rejected because its intended zone
cannot be inferred safely. External API clients must send an explicit offset
before upgrading.
