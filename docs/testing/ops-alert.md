# 故障提醒邮件（2026-12-31）

负责人 2026-12-31 决定：提醒发到负责人邮箱（服务器 `app.env` 的 `ALERT_EMAIL_TO`，地址不写入仓库）。

## 范围
- 新增 `src/server/ops-alert.ts`（判断逻辑）、`scripts/ops-alert.ts`（检查与发送）、`deploy/systemd/yonlink-alert.{service,timer}`（每 5 分钟）。
- 检查项与规则见《运维手册》第 4.5 节。
- 不做：短信、微信等其他渠道；不改应用代码与数据库，无迁移。

## 设计说明（与 CLAUDE.md 邮件规则的关系）
CLAUDE.md 要求邮件经 `email_outbox` 投递。故障提醒是例外：数据库或应用故障时发件队列本身不可用，提醒必须绕过它。为降低风险：
- 只发给运营方自己，收件人只来自服务器环境变量；
- 内容只有检查项与状态，不含业务数据、收件人以外的地址和密钥；
- 每天最多 10 封，连续 2 次失败才提醒、故障期间不重复发。

## 测试
- 第一轮（功能）：判断逻辑 8/8 通过（阈值、偶发抖动不提醒、不重复提醒、恢复通知、24 小时再提醒、多项合并、每日上限与次日补发、状态解析）。[原始输出](results/ops-alert-r1-functional.txt)
- 第二轮（集成）：以只打印模式运行真实脚本，本地 HTTP 服务模拟 502 与恢复、过期与缺失备份、状态文件权限 600、未设收件人拒绝运行，3/3 通过。[原始输出](results/ops-alert-r2-integration.txt)
- 第三轮：`bash scripts/regression.sh ops-alert` → PASS（lint、typecheck、单元/集成 1617/1617、两种构建、端到端 198/198），见 [results/ops-alert-r3-regression.txt](results/ops-alert-r3-regression.txt)

## 验收标准
- 三轮测试通过；
- 线上安装定时器后，只打印模式检查全部正常；发一封测试提醒，负责人确认收到。

## 上线（2026-12-31）
- 部署 `29fa01f`，部署前备份 `20261231-110917Z`；`app.env` 加入 `ALERT_EMAIL_TO`（改前备份 `app.env.bak-20261231`）。
- 安装并启用 `yonlink-alert.timer`；只打印模式 12 项检查全部正常，正式运行一次成功。
- 发送测试提醒，负责人 2027-01-01 确认收到。验收完成。
