# 审计字段名称（退订邮件）— 三轮测试记录

日期：2026-12-28　环境：同 [leads.md](leads.md)　相关：[audit.md](audit.md)

## 问题
记录抽屉“操作记录”（`audit-trail`）与 设置 › 审计日志 中，线索（及联系人）的新建、删除快照把退订邮件字段显示为原始字段名 `emailOptOut：否`。

## 修复
`src/components/AuditChanges.tsx` 的通用字段名称表 `FIELD_LABELS` 增加 `emailOptOut → massUpdate.field.emailOptOut`（中文“退订邮件”，英文“Email opt-out”，两种语言的文案已存在，无新增 i18n key）；线索、联系人共用。`fieldLabel` 导出供测试。无数据库、接口、权限变更。

## 第一轮：功能测试
命令：`npx vitest run tests/audit/audit-field-labels.r1-functional.test.ts`
结果：**1/1 通过**。原始输出：[results/audit-field-labels-r1-functional.txt](results/audit-field-labels-r1-functional.txt)
覆盖：线索、联系人的 `emailOptOut` 名称为“退订邮件”；英文为“Email opt-out”。

## 第二轮：集成测试
命令：`npx vitest run tests/audit/audit-field-labels.r2-integration.test.ts`
结果：**1/1 通过**。原始输出：[results/audit-field-labels-r2-integration.txt](results/audit-field-labels-r2-integration.txt)
覆盖：经接口新建、删除线索（`emailOptOut: true`）与联系人，读取审计日志接口，渲染 `AuditChanges`：4 条快照均不出现 `emailOptOut`，线索快照显示“退订邮件”。去掉修复后该用例失败（已验证）。

## 第三轮：回归测试
命令：`bash scripts/regression.sh audit-field-labels`
结果：**PASS**。原始输出：[results/audit-field-labels-r3-regression.txt](results/audit-field-labels-r3-regression.txt)
- lint 通过；typecheck 通过；单元与集成测试 1606/1606 通过；静态预览构建、正式构建通过；E2E 198/198 通过。

第一次执行（留档：[results/audit-field-labels-r3-regression-run1.txt](results/audit-field-labels-r3-regression-run1.txt)）为 FAIL：只有 typecheck 失败，原因是 `scripts/manual-steps.ts:786` 已有的类型错误（`current` 在闭包内赋值被收窄为 `never`，提交 a5800c6 起即存在，与本修复无关），其余各项通过。已在该处加显式类型标注（不改变行为）后完整重跑，即上面的结果。
