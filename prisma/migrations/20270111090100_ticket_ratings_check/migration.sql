-- 工单满意度评价的约束（#101）：1–5 分；留言去空白且非空；客户评价必须记录门户用户，员工录入必须记录录入人
-- （门户用户或录入人被删除置空后仍允许保留历史评价）。
-- Ticket rating checks (#101): scores 1–5; trimmed non-empty comments; customer ratings name the portal user and staff
-- entries the recorder (history stays when either is later cleared by deletion).
ALTER TABLE "ticket_ratings" ADD CONSTRAINT "ticket_ratings_check" CHECK (
  "score" BETWEEN 1 AND 5
  AND ("comment" IS NULL OR ("comment" = btrim("comment") AND "comment" <> ''))
  AND NOT ("source" = 'PORTAL' AND "recorded_by_id" IS NOT NULL)
  AND NOT ("source" = 'STAFF' AND "portal_user_id" IS NOT NULL)
);
