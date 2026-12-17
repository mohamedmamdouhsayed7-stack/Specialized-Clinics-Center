-- Add an independent IT-access flag on User. It is additive to UserRole:
-- an ADMIN keeps ADMIN rights, and IT access is granted per account.
-- The UPDATE below is the documented provisioning step that binds IT access
-- to the designated account; it is a no-op wherever that account does not exist.
ALTER TABLE "User" ADD COLUMN "itAccess" BOOLEAN NOT NULL DEFAULT false;

UPDATE "User" SET "itAccess" = true WHERE email = 'mohamedmamdouhsayed7@gmail.com';
