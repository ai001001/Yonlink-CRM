-- 退订时间由数据库维护（#83）：标记变为退订时记录时间，取消退订时清空；所有写入路径一致
-- opt-out time kept by the database (#83): set when the flag turns on, cleared when it turns off, on every write path
CREATE FUNCTION email_opt_out_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email_opt_out THEN
    IF TG_OP = 'INSERT' OR NOT OLD.email_opt_out THEN
      NEW.email_opt_out_at := now();
    ELSE
      NEW.email_opt_out_at := OLD.email_opt_out_at;
    END IF;
  ELSE
    NEW.email_opt_out_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER email_opt_out_time BEFORE INSERT OR UPDATE ON "leads" FOR EACH ROW EXECUTE FUNCTION email_opt_out_time();
CREATE TRIGGER email_opt_out_time BEFORE INSERT OR UPDATE ON "contacts" FOR EACH ROW EXECUTE FUNCTION email_opt_out_time();
