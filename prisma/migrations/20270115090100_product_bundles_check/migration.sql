-- 产品组合包的约束（#105）：组件数量大于 0；不能包含自身；不允许嵌套（组合包不能作组件，组件不能是组合包）；
-- 每个组合包最多 20 个组件。检查前按组织加事务级咨询锁，防止并发写入造成嵌套。
-- Product bundle checks (#105): component quantity above 0; no self reference; no nesting (a bundle cannot be a
-- component and a component cannot be a bundle); at most 20 components per bundle. Checked under a per-organization
-- transaction advisory lock so concurrent writes cannot create nesting.
ALTER TABLE "product_bundle_items" ADD CONSTRAINT "product_bundle_items_check" CHECK ("quantity" > 0 AND "bundle_id" <> "component_id");

CREATE FUNCTION product_bundle_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('product_bundles:' || NEW.organization_id::text));
  IF EXISTS (SELECT 1 FROM product_bundle_items WHERE organization_id = NEW.organization_id AND bundle_id = NEW.component_id) THEN
    RAISE EXCEPTION 'a bundle cannot be a component' USING ERRCODE = 'check_violation', CONSTRAINT = 'product_bundle_items_no_nested_component';
  END IF;
  IF EXISTS (SELECT 1 FROM product_bundle_items WHERE organization_id = NEW.organization_id AND component_id = NEW.bundle_id) THEN
    RAISE EXCEPTION 'a component cannot be a bundle' USING ERRCODE = 'check_violation', CONSTRAINT = 'product_bundle_items_no_nested_bundle';
  END IF;
  IF (SELECT count(*) FROM product_bundle_items WHERE organization_id = NEW.organization_id AND bundle_id = NEW.bundle_id AND id <> NEW.id) >= 20 THEN
    RAISE EXCEPTION 'too many bundle components' USING ERRCODE = 'check_violation', CONSTRAINT = 'product_bundle_items_max';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_bundle_items_check
  BEFORE INSERT OR UPDATE ON product_bundle_items
  FOR EACH ROW EXECUTE FUNCTION product_bundle_check();
