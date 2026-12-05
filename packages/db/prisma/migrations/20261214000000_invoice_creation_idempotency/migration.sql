ALTER TABLE "Invoice" ADD COLUMN "creationRequestId" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "creationRequestHash" TEXT;
CREATE UNIQUE INDEX "Invoice_organizationId_creationRequestId_key" ON "Invoice" ("organizationId", "creationRequestId");
