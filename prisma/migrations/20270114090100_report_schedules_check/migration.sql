-- 定时报表的约束（#104）：
-- - 整点 0–23；每周任务必须有 1–7 的星期且不能有日期，每月任务必须有 1–28 的日期且不能有星期，每日任务两者都没有；时区非空。
-- - 通知的“恰好一个关联对象”加入定时报表结果。
-- Scheduled report checks (#104):
-- - hour 0–23; weekly needs a weekday 1–7 and no day, monthly a day 1–28 and no weekday, daily neither; a time zone.
-- - The notifications "exactly one target" rule now includes report snapshots.
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_check" CHECK (
  "hour" BETWEEN 0 AND 23
  AND "timezone" <> ''
  AND (
    ("frequency" = 'DAILY' AND "weekday" IS NULL AND "month_day" IS NULL)
    OR ("frequency" = 'WEEKLY' AND "weekday" BETWEEN 1 AND 7 AND "month_day" IS NULL)
    OR ("frequency" = 'MONTHLY' AND "month_day" BETWEEN 1 AND 28 AND "weekday" IS NULL)
  )
);

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_one_target_check";
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_one_target_check" CHECK (num_nonnulls("lead_id", "account_id", "deal_id", "activity_id", "ticket_id", "product_id", "custom_record_id", "report_snapshot_id") = 1);
