-- 工单分配规则（#94）的约束：分配方式取值；“未解决最少”只用于工单 / checks for ticket assignment rules (#94)
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_strategy_check" CHECK ("strategy" IN ('ROUND_ROBIN', 'LEAST_OPEN') AND ("strategy" = 'ROUND_ROBIN' OR "entity" = 'TICKET'));
