ALTER TABLE "Product"
  ADD COLUMN "inheritInventoryPolicy" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "PurchaseLine"
  ADD COLUMN "inventoryPosting" JSONB;

ALTER TABLE "InvoiceLine"
  ADD COLUMN "inventoryPosting" JSONB;
