# 首次登录强制改密码

负责人 2026-12-23 批准（功能冻结期间的例外）。

## 范围
- 用户新增“须修改密码”标记（迁移 `20261223100000_user_must_change_password`，默认 false，已有账号不受影响）。
- 置位：管理员**新建用户**、管理员**重置密码**、组织开通脚本 `scripts/org-setup.ts` 建立的首位管理员。
- 清除：本人在改密页或个人设置中成功修改密码。
- 服务端：标记为 true 时，除“个人信息、修改密码、退出”外的所有接口返回 403 `{ password: ['change_required'] }`；与“组织要求两步验证”同时存在时先改密码、再设置两步验证。演示账号与 API 密钥不受影响。
- 界面：登录后只显示改密页（可退出），改完立即进入系统；用户管理列表显示“待改密码”标签。
- 已有账号：`scripts/org-require-password-change.ts` 为指定组织中从未自行改过密码的启用账号补上标记（写审计，可重复执行）。
- 不做：密码有效期、密码复杂度规则调整（仍为至少 10 位）。

## 验收标准
| # | 标准 | 结果 |
|---|---|---|
| 1 | 新建用户须改密码；只放行个人信息、改密码、退出，其他接口 403；改错或新旧相同仍须改；改成功后当前会话立即恢复，写审计 | ✅ R1 |
| 2 | 管理员重置后须再次修改，旧会话失效；用户列表显示状态；演示账号与已有账号不受影响 | ✅ R1 |
| 3 | 与“要求两步验证”同时生效时先改密码、再要求两步验证；API 密钥照常可用 | ✅ R2 |
| 4 | 补标记脚本只标记从未改过密码的启用、非演示账号，写审计，再次执行不重复；被标记后已有会话也须先改密码 | ✅ R2 |
| 5 | 界面：首次登录只显示改密页，访问其他页面也一样；改完进入系统 | ✅ E2E |

## 三轮测试
- R1 功能：[results/password-change-r1-functional.txt](results/password-change-r1-functional.txt)（本功能、两步验证、权限、自定义角色、共享、登录、个人设置，7 文件 36/36）
- R2 集成：[results/password-change-r2-integration.txt](results/password-change-r2-integration.txt)（同上范围，7 文件 56/56）
- R3 回归：`scripts/regression.sh password-change` → **PASS**（lint、typecheck、243 文件 1584/1584、静态导出、生产构建、E2E 196/196）[results/password-change-r3-regression.txt](results/password-change-r3-regression.txt)

## 对现有用例的调整
个人设置、两步验证、自定义角色三个端到端用例会用管理员新建的账号登录，现在先完成首次改密（`e2e/helpers.ts` 的 `changeInitialPassword`），其余断言不变。

## 上线记录（2026-12-23）
- 部署前备份 `20261223-012704Z`；数据库迁移随部署完成。
- 以郑十身份执行 `ORG_NAME=永联集团 ACTOR_EMAIL=Zhengshi@ixai.online npx tsx scripts/org-require-password-change.ts`：10 个账号全部标记（均未自行改过初始密码），审计 10 条。
- 只读核对：永联集团 10 人“须改密码”；演示账号 0 个受影响；两个地址访问正常。未用真实账号登录验证。
