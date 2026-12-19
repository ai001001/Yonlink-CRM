-- 产品组合包（#105）/ product bundles (#105)
-- CreateTable
CREATE TABLE "product_bundle_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "bundle_id" UUID NOT NULL,
    "component_id" UUID NOT NULL,
    "quantity" DECIMAL(18,2) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_bundle_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_bundle_items_organization_id_component_id_idx" ON "product_bundle_items"("organization_id", "component_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_bundle_items_organization_id_bundle_id_component_id_key" ON "product_bundle_items"("organization_id", "bundle_id", "component_id");

-- AddForeignKey
ALTER TABLE "product_bundle_items" ADD CONSTRAINT "product_bundle_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_bundle_items" ADD CONSTRAINT "product_bundle_items_organization_id_bundle_id_fkey" FOREIGN KEY ("organization_id", "bundle_id") REFERENCES "products"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "product_bundle_items" ADD CONSTRAINT "product_bundle_items_organization_id_component_id_fkey" FOREIGN KEY ("organization_id", "component_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
