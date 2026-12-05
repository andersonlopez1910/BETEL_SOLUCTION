ALTER TABLE "Organization" ADD COLUMN "voucherSequences" JSONB;
ALTER TABLE "Invoice" ADD COLUMN "voucherSnapshot" JSONB;
CREATE UNIQUE INDEX "invoice_organization_voucher_sequence_key" ON "Invoice" ("organizationId", ("voucherSnapshot"->>'id'), ("voucherSnapshot"->>'number')) WHERE "voucherSnapshot" IS NOT NULL;
