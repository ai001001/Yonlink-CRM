-- 自定义商机阶段（#84）：预留 6 个进行中阶段，排在赢单、输单之前（按阶段排序时结束阶段仍在最后）
-- custom deal stages (#84): six reserved open stages placed before won and lost (closed stages still sort last)
ALTER TYPE "deal_stage" ADD VALUE 'CUSTOM_1' BEFORE 'CLOSED_WON';
ALTER TYPE "deal_stage" ADD VALUE 'CUSTOM_2' BEFORE 'CLOSED_WON';
ALTER TYPE "deal_stage" ADD VALUE 'CUSTOM_3' BEFORE 'CLOSED_WON';
ALTER TYPE "deal_stage" ADD VALUE 'CUSTOM_4' BEFORE 'CLOSED_WON';
ALTER TYPE "deal_stage" ADD VALUE 'CUSTOM_5' BEFORE 'CLOSED_WON';
ALTER TYPE "deal_stage" ADD VALUE 'CUSTOM_6' BEFORE 'CLOSED_WON';
