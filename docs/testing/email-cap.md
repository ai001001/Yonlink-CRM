# 全系统发信上限（每天 50 封）— 三轮测试记录

日期：2026-12-22　依赖：[邮件](email.md)

## 背景
2026-12-22 接入发信服务：Resend 免费额度，经 SMTP，发件地址 `Yonlink-CRM@ixai.online`，测试邮件已送达负责人的 Cloud Mail 收件箱。免费额度每天最多 100 封，负责人要求系统最多每天发 50 封。

## 功能
- 新增服务器环境变量 `EMAIL_GLOBAL_DAILY_LIMIT`：所有组织、所有用户合计，最近 24 小时的发信上限。默认 50，非法值按 50。
- **提交发信时**：最近 24 小时“已发出 + 排队中”（不含失败与取消）达到上限，返回 429 `global_daily_limit`，界面提示“系统今天的发信总量已达上限，请明天再发”。判断在全局事务锁内进行，并发提交不会超出。
- **实际投递时**（双重保险）：定时任务发信前，统计最近 24 小时已发送的数量；达到上限时，剩余任务推迟 30 分钟，不计重试次数，也不算失败。
- 原有的每人每日上限（200）保留；邮件状态接口新增 `globalLimit`。
- 按“最近 24 小时”而不是日历天计算，比服务商按天重置更保守。

## 第一轮：功能测试
命令：`npx vitest run tests/email/email.r1-functional.test.ts`
结果：**10/10 通过**。原始输出：[results/email-cap-r1-functional.txt](results/email-cap-r1-functional.txt)

新增用例“全系统每日上限”：
- **上限取值**：默认 50；设为 20 时为 20；0 和非数字按 50。
- **提交时的上限**：上限设为 3 时，两个组织共发 3 封后，第 4 封返回 429 `global_daily_limit`，没有写入投递表。
- **失败与取消不计入**：把其他组织的一封标为失败后，可以再发一封。
- **投递时的上限**：上限改为 2 后，投递只发出 2 封；第 3 封推迟约 30 分钟、状态为“待重试”、重试次数为 0，模拟 SMTP 只收到 2 封。

已有用例的调整：
- 每人每日上限（200）的用例：预先写入 199 封记录后，会同时超过全系统上限，因此在该用例中临时放宽全系统上限，只验证每人上限。
- 状态接口的返回中新增了 `globalLimit: 50`。

## 第二轮：集成测试
命令：`npx vitest run tests/email tests/privacy tests/audit tests/i18n tests/leads tests/accounts`
结果：**14 个文件 169/169 通过**。原始输出：[results/email-cap-r2-integration.txt](results/email-cap-r2-integration.txt)

## 第三轮：回归测试
命令：`bash scripts/regression.sh email-cap`
结果：**第 1 次通过**：lint、typecheck 通过；241 个测试文件 1578/1578；两种构建成功；端到端 195/195。原始输出：[results/email-cap-r3-regression.txt](results/email-cap-r3-regression.txt)

### 失败与修复
- **测试写法**：新用例起初直接把投递记录改为“失败”，违反投递表的一致性约束（失败必须有失败时间，并已清除密文）。改为按系统实际的失败写法设置后通过。

## 线上检查（2026-12-22）
部署 `9f8326a`。用演示经理只读访问邮件状态接口，返回：已配置；发件地址 `Yonlink-CRM@ixai.online`；`globalLimit: 50`（服务器已显式设置 `EMAIL_GLOBAL_DAILY_LIMIT=50`）；今日已发 0 封。之后退出（204）。线上没有发信。
