# 修复：报价单多级审批并发返回 403（上线前已知问题）— 三轮测试记录

日期：2026-12-20　依赖：[多级审批](multi-level-approval.md)

## 问题
两名经理同时批准同一报价单的第一级（经理级）时，正确结果应为一人成功、另一人得到 409（审批已被他人更改），但偶尔会是 403（当前级别需要其他角色审批）。#104、安全修复的第三轮回归中各出现过一次；#104 时单独运行 5 次，失败 1 次。

## 原因
`decideApproval`（`src/server/modules/approvals.ts`）先在事务外读取报价单，判断审批人的角色是否属于当前级别，再在事务内做条件更新。
- 后一个请求在前一个提交之前读取：级别相同，进入条件更新，因级别已变化而得到 409。
- 后一个请求在前一个提交之后读取：级别已推进到第二级（管理员级），角色检查直接返回 403“当前级别需要其他角色审批”。

两种结果取决于时序。后者让较晚的审批人以为自己没有权限，实际上是这一级刚被别人批准了。

## 修复
角色不属于当前级别时，如果该角色属于这次提交中已经通过的某一级，就返回 409（`approvalStatus: ['changed']`，界面提示“审批状态已被他人更改，请刷新后重试”）；只有角色不属于任何已通过的级别时，才返回 403（`not_your_level`）。条件更新仍保证并发时只有一人成功。

## 第一轮：功能测试
命令：`npx vitest run tests/multi-level-approval/multi-level-approval.r1-functional.test.ts`
结果：**5/5 通过**。原始输出：[results/approval-race-r1-functional.txt](results/approval-race-r1-functional.txt)

已有用例的调整（含义不变，只是返回码从 403 改为 409）：
- 经理级批准后，另一位经理再批第二级：原断言为 403 `not_your_level`，现为 409 `changed`。
- 修改级别设置后，已提交的报价单仍按快照审批：经理再批第二级，原断言为 403，现为 409 `changed`。

## 第二轮：集成测试
命令：`npx vitest run tests/multi-level-approval/multi-level-approval.r2-integration.test.ts tests/approvals tests/quotes tests/record-approvals tests/approval-processes tests/sales-orders tests/invoices tests/audit`，再把并发用例连续运行 20 次。
结果：**13 个文件 134/134 通过；并发用例 20/20 通过**。原始输出：[results/approval-race-r2-integration.txt](results/approval-race-r2-integration.txt)

新增用例：级别顺序反过来（管理员在前、经理在后）时，经理在第一级审批仍得到 403 `not_your_level`，确认真正没有权限的情况不受影响。

## 第三轮：回归测试
命令：`bash scripts/regression.sh approval-race`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；241 个测试文件 1576/1576；两种构建成功；端到端 195/195。原始输出：[results/approval-race-r3-regression.txt](results/approval-race-r3-regression.txt)

## 线上检查（2026-12-20）
部署 `e99c612`：Pages 流水线成功。这是部署脚本第一次用 `migrate.env` 中的表属主连接执行迁移，迁移状态为最新。

只读检查：用演示经理郑经理登录，待审批列表中有 1 张报价单（QT-2026-0019，第一级，可审批），线索接口正常；之后退出（204，再请求 401）。本修复针对并发审批，线上不做实际审批操作，修复效果以三轮测试为准。
