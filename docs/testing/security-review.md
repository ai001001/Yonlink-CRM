# 上线前安全复查（2026-12-30）

## 目标与范围
- 依赖漏洞复查，能在不升大版本的前提下修复的直接修复。
- 重新运行权限、公司隔离、登录与会话、文件鉴权相关测试。
- 只读核对线上数据库角色、配置文件权限与 Cloudflare 网段。
- 不做：不加新功能；不升级 Prisma 大版本（功能冻结期内风险过高）；不改线上配置。

## 依赖检查（`npm audit --omit=dev`）
| 包 | 级别 | 来源 | 处理 |
|---|---|---|---|
| `cross-spawn` 7.0.6 | 严重 | eslint、prisma 开发工具 | 已升级到 7.1.2（同一大版本，只改 `package-lock.json`）；且只影响 Windows |
| `effect` | 高 | `prisma` CLI → `@prisma/config` | 只在部署时运行迁移命令，输入来自本仓库；修复须升 Prisma 8（大版本），冻结期不做 |
| `mysql2` | 高 | `prisma` CLI 自带 | 本项目只用 PostgreSQL，不加载 mysql2；同上 |
| `@prisma/config`、`prisma` | 高 | 同上 | 同上 |

## 测试
- 第一轮（功能）：认证、RBAC、字段权限、附件、门户、公司到期、运行时角色守卫、两步验证、改密码、平台管理共 20 个文件 129/129 通过。原始输出：[security-review-r1-functional.txt](results/security-review-r1-functional.txt)
- 第二轮（集成）：其余所有含“其他组织返回 404 / 跨组织引用被拒绝”用例的测试 101 个文件 794/794 通过。原始输出：[security-review-r2-integration.txt](results/security-review-r2-integration.txt)
- 第三轮：`bash scripts/regression.sh security-review` → PASS（lint、typecheck、单元/集成 1606/1606、两种构建、端到端 198/198）。原始输出：[security-review-r3-regression.txt](results/security-review-r3-regression.txt)。第一次运行因本机执行 `npm audit fix --omit=dev` 误删开发依赖（dotenv）导致生产构建失败，`npm ci` 恢复后重跑；第一次输出：[security-review-r3-regression-run1.txt](results/security-review-r3-regression-run1.txt)

## 线上只读核对
- 运行时连接用户 `yonlink_app`：非超级用户、无 BYPASSRLS、不能建库建角色、拥有 0 张表。
- `shared/*.env` 权限均为 600。
- Cloudflare 官方网段（IPv4 + IPv6 共 22 段）与线上 `shared/Caddyfile`、仓库 `deploy/Caddyfile` 完全一致。
- 公网访问：两个地址登录页 200，证书有效。

## 仍未处理（与 2026-12-20 检查一致）
- H2：数据库行级安全（RLS）尚未实施，隔离依靠服务层过滤与同组织复合外键；按负责人决定放在正式上线后做。
- L2：登录限流在进程内存中，单进程部署可接受。
- Prisma 8 升级：冻结期结束后单独评估。

## 验收标准
三轮测试全部通过；依赖告警逐项有结论；线上核对只读、不输出密钥。
