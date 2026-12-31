# 测试记录（三轮测试制度）

| 轮次 | 目的 | 实现 |
|---|---|---|
| 第一轮 功能测试 | 新增、编辑、删除、搜索、详情、数据保存 | `tests/<模块>/*.r1-functional.test.ts`（Vitest，调用真实路由处理器 + 独立测试库） |
| 第二轮 集成测试 | 数据库关系、关联数据、异常输入、边界、组织隔离 | `tests/<模块>/*.r2-integration.test.ts` |
| 第三轮 回归测试 | 全量测试、前后端交互（Playwright E2E）、生产构建、静态导出、lint、typecheck | `scripts/regression.sh <模块>` |

- 测试库：`yonlink_mvp_test`（名称必须以 `_test` 结尾，否则测试拒绝运行）。
- 原始输出保存在 `results/`；每个模块的结论记录在 `<模块>.md`。

| 模块 | R1 | R2 | R3 | 记录 |
|---|---|---|---|---|
| 基础（认证/组织） | ✅ | ✅ | ✅ | 随 Leads 一起执行，见 [leads.md](leads.md) |
| Leads 线索 | ✅ | ✅ | ✅ | [leads.md](leads.md) |
| Accounts 客户（含联系人） | ✅ | ✅ | ✅ | [accounts.md](accounts.md) |
| Deals 商机 | ✅ | ✅ | ✅ | [deals.md](deals.md) |
| Activities 跟进 | ✅ | ✅ | ✅ | [activities.md](activities.md) |
| Dashboard 工作台（含全局搜索） | ✅ | ✅ | ✅ | [dashboard.md](dashboard.md) |
| 线索转化 | ✅ | ✅ | ✅ | [lead-conversion.md](lead-conversion.md) |
| 审计日志 | ✅ | ✅ | ✅ | [audit.md](audit.md) |
| 角色权限 + 演示账号一键登录 | ✅ | ✅ | ✅ | [rbac.md](rbac.md) |
| 修复：销售代表客户商机数 | ✅ | ✅ | ✅ | [account-deal-count.md](account-deal-count.md) |
| 商机销售漏斗看板 | ✅ | ✅ | ✅ | [deal-board.md](deal-board.md) |
| 演示数据：虚构涡轮增压器企业 | ✅ | ✅ | ✅ | [demo-data.md](demo-data.md) |
| CI 失败产物上传 + 登录页文字 | ✅ | ✅ | ✅ | [ci-artifacts.md](ci-artifacts.md) |
| 批量操作 | ✅ | ✅ | ✅ | [bulk.md](bulk.md) |
| 数据导入导出（CSV） | ✅ | ✅ | ✅ | [import-export.md](import-export.md) |
| 备注 | ✅ | ✅ | ✅ | [notes.md](notes.md) |
| 产品目录与商机产品明细 | ✅ | ✅ | ✅ | [products.md](products.md) |
| 报价单 | ✅ | ✅ | ✅ | [quotes.md](quotes.md) |
| 报表与图表 | ✅ | ✅ | ✅ | [reports.md](reports.md) |
| 跟进日历视图 | ✅ | ✅ | ✅ | [calendar.md](calendar.md) |
| 标签 | ✅ | ✅ | ✅ | [tags.md](tags.md) |
| 回收站 | ✅ | ✅ | ✅ | [recycle.md](recycle.md) |
| 保存自定义视图 | ✅ | ✅ | ✅ | [views.md](views.md) |
| 附件 | ✅ | ✅ | ✅ | [attachments.md](attachments.md) |
| 备份与恢复 | ✅ | ✅ | ✅ | [backup.md](backup.md) |
| 已知问题修复（标签与视图、E2E 下拉选择） | ✅ | ✅ | ✅ | [cleanup.md](cleanup.md) |
| 英文界面（中英文切换） | ✅ | ✅ | ✅ | [i18n.md](i18n.md) |
| 销售目标与预测 | ✅ | ✅ | ✅ | [forecasts.md](forecasts.md) |
| 重复记录检测与合并 | ✅ | ✅ | ✅ | [duplicates.md](duplicates.md) |
| 站内通知与提醒 | ✅ | ✅ | ✅ | [notifications.md](notifications.md) |
| 销售订单 | ✅ | ✅ | ✅ | [sales-orders.md](sales-orders.md) |
| 发票 | ✅ | ✅ | ✅ | [invoices.md](invoices.md) |
| 应收账款报表 | ✅ | ✅ | ✅ | [receivables.md](receivables.md) |
| 应收账款导出 CSV | ✅ | ✅ | ✅ | [receivables-export.md](receivables-export.md) |
| 销售报表与预测导出 CSV | ✅ | ✅ | ✅ | [report-exports.md](report-exports.md) |
| 联系人列表 | ✅ | ✅ | ✅ | [contacts-list.md](contacts-list.md) |
| 个人设置与修改密码 | ✅ | ✅ | ✅ | [profile.md](profile.md) |
| 汇率与本币汇总 | ✅ | ✅ | ✅ | [exchange-rates.md](exchange-rates.md) |
| 市场活动 | ✅ | ✅ | ✅ | [campaigns.md](campaigns.md) |
| 商机竞争对手与联系人角色 | ✅ | ✅ | ✅ | [deal-competitors.md](deal-competitors.md) |
| 工作台自定义 | ✅ | ✅ | ✅ | [dashboard-layout.md](dashboard-layout.md) |
| 服务工单 | ✅ | ✅ | ✅ | [tickets.md](tickets.md) |
| 工作台待处理工单卡片 | ✅ | ✅ | ✅ | [dashboard-tickets.md](dashboard-tickets.md) |
| 工单评论往来 | ✅ | ✅ | ✅ | [ticket-comments.md](ticket-comments.md) |
| 工单导出 CSV | ✅ | ✅ | ✅ | [ticket-export.md](ticket-export.md) |
| 工单 SLA 超时升级 | ✅ | ✅ | ✅ | [ticket-sla.md](ticket-sla.md) |
| SLA 定时任务 | ✅ | ✅ | ✅ | [sla-scheduler.md](sla-scheduler.md) |
| 知识库 | ✅ | ✅ | ✅ | [kb.md](kb.md) |
| 导航结构（Zoho 分组） | ✅ | ✅ | ✅ | [navigation.md](navigation.md) |
| 侧栏折叠与咨询方式 | ✅ | ✅ | ✅ | [sidebar-contact.md](sidebar-contact.md) |
| 供应商与采购单 | ✅ | ✅ | ✅ | [purchase-orders.md](purchase-orders.md) |
| 价格表 | ✅ | ✅ | ✅ | [price-books.md](price-books.md) |
| 网页表单收集线索 | ✅ | ✅ | ✅ | [web-forms.md](web-forms.md) |
| 线索评分 | ✅ | ✅ | ✅ | [lead-scoring.md](lead-scoring.md) |
| 客户与联系人评分 | ✅ | ✅ | ✅ | [account-contact-scoring.md](account-contact-scoring.md) |
| 报表导出 Excel | ✅ | ✅ | ✅ | [report-excel.md](report-excel.md) |
| 列表导出 Excel | ✅ | ✅ | ✅ | [list-excel.md](list-excel.md) |
| 商机评分 | ✅ | ✅ | ✅ | [deal-scoring.md](deal-scoring.md) |
| 线索分配规则 | ✅ | ✅ | ✅ | [assignment-rules.md](assignment-rules.md) |
| 商机阶段历史 | ✅ | ✅ | ✅ | [stage-history.md](stage-history.md) |
| 工作流规则 | ✅ | ✅ | ✅ | [workflows.md](workflows.md) |
| 报价单审批 | ✅ | ✅ | ✅ | [approvals.md](approvals.md) |
| 产品库存 | ✅ | ✅ | ✅ | [stock.md](stock.md) |
| Webhook 与 API 密钥 | ✅ | ✅ | ✅ | [integrations.md](integrations.md) |
| 字段验证规则 | ✅ | ✅ | ✅ | [validation-rules.md](validation-rules.md) |
| 定时工作流 | ✅ | ✅ | ✅ | [scheduled-workflows.md](scheduled-workflows.md) |
| 多级审批 | ✅ | ✅ | ✅ | [multi-level-approval.md](multi-level-approval.md) |
| 自定义字段 | ✅ | ✅ | ✅ | [custom-fields.md](custom-fields.md) |
| 区域管理 | ✅ | ✅ | ✅ | [territories.md](territories.md) |
| 宏 | ✅ | ✅ | ✅ | [macros.md](macros.md) |
| 流程蓝图 | ✅ | ✅ | ✅ | [blueprints.md](blueprints.md) |
| 销售节奏 | ✅ | ✅ | ✅ | [cadences.md](cadences.md) |
| 客户门户 | ✅ | ✅ | ✅ | [portal.md](portal.md) |
| 低库存提醒（#60a） | ✅ | ✅ | ✅ | [low-stock.md](low-stock.md) |
| 多仓库（#60b） | ✅ | ✅ | ✅ | [warehouses.md](warehouses.md) |
| 客户与工单的工作流（#60c） | ✅ | ✅ | ✅ | [workflow-entities.md](workflow-entities.md) |
| 按区域扩大记录可见范围（#60d） | ✅ | ✅ | ✅ | [territory-visibility.md](territory-visibility.md) |
| 自定义模块（#61） | ✅ | ✅ | ✅ | [custom-modules.md](custom-modules.md) |
| 移动端（#62） | ✅ | ✅ | ✅ | [mobile.md](mobile.md) |
| 标准字段可配置（#65） | ✅ | ✅ | ✅ | [picklists.md](picklists.md) |
| 自定义报表（#66） | ✅ | ✅ | ✅ | [custom-reports.md](custom-reports.md) |
| 整页详情（#67） | ✅ | ✅ | ⚠️ 端到端偶发超时（见记录） | [record-page.md](record-page.md) |
| 自定义角色与权限集（#68） | ✅ | ✅ | ✅ | [custom-roles.md](custom-roles.md) |
| 字段级权限（#69） | ✅ | ✅ | ✅ | [field-permissions.md](field-permissions.md) |
| 角色层级与记录共享（#70） | ✅ | ✅ | ✅ | [sharing.md](sharing.md) |
| 两步验证与登录安全（#71） | ✅ | ✅ | ✅ | [mfa.md](mfa.md) |
| 多条销售管道（#72） | ✅ | ✅ | ✅ | [pipelines.md](pipelines.md) |
| 自定义仪表盘（#73） | ✅ | ✅ | ✅ | [dashboards.md](dashboards.md) |
| 导入向导（#74） | ✅ | ✅ | ✅ | [import-wizard.md](import-wizard.md) |
| 联系人整页 + 自定义模块报表（#75a） | ✅ | ✅ | ✅ | [contact-page-modules.md](contact-page-modules.md) |
| 自定义模块接入工作流（#75b） | ✅ | ✅ | ✅ | [module-workflows.md](module-workflows.md) |
| AI 智能摘要（#63 第一部分，只接自托管模型） | ✅ | ✅ | ⚠️ 两次整轮各 1 个负载偶发失败，已单独验证、负责人批准上线 | [ai-summary.md](ai-summary.md) |
| 邮件框架（#64 第一部分：模板、加密 Outbox、投递） | ✅ | ✅ | ✅ | [email.md](email.md) |
| 商机赢单预测（#76，统计） | ✅ | ✅ | ✅ | [deal-prediction.md](deal-prediction.md) |
| 重复跟进（#77） | ✅ | ✅ | ✅ | [recurring-activities.md](recurring-activities.md) |
| 布局规则（#78） | ✅ | ✅ | ✅ | [layout-rules.md](layout-rules.md) |
| 字段依赖（#79） | ✅ | ✅ | ✅ | [field-dependencies.md](field-dependencies.md) |
| 联系人与商机导入（#80） | ✅ | ✅ | ✅ | [contact-deal-import.md](contact-deal-import.md) |
| 公式字段（#81） | ✅ | ✅ | ✅ | [formula-fields.md](formula-fields.md) |
| 单条记录共享（#82） | ✅ | ✅ | ✅ | [record-shares.md](record-shares.md) |
| 隐私与合规（#83） | ✅ | ✅ | ✅ | [privacy.md](privacy.md) |
| 销售管道自定义阶段（#84） | ✅ | ✅ | ✅ | [custom-stages.md](custom-stages.md) |
| 查找字段（#85） | ✅ | ✅ | ✅ | [lookup-fields.md](lookup-fields.md) |
| 复制记录（#86） | ✅ | ✅ | ✅ | [record-clone.md](record-clone.md) |
| 查找字段的相关列表（#87） | ✅ | ✅ | ✅ | [lookup-related.md](lookup-related.md) |
| 更多字段类型（#88） | ✅ | ✅ | ✅ | [more-field-types.md](more-field-types.md) |
| @提及与关注记录（#89） | ✅ | ✅ | ✅ | [mentions-follows.md](mentions-follows.md) |
| 记录锁定规则（#90） | ✅ | ✅ | ✅ | [record-locks.md](record-locks.md) |
| 通用审批流程（#91） | ✅ | ✅ | ✅ | [approval-processes.md](approval-processes.md) |
| 线索与工单看板（#92） | ✅ | ✅ | ✅ | [status-boards.md](status-boards.md) |
| 工作时间与节假日（#93） | ✅ | ✅ | ✅ | [business-hours.md](business-hours.md) |
| 工单分配规则（#94） | ✅ | ✅ | ✅ | [ticket-assignment.md](ticket-assignment.md) |
| 最近访问与收藏（#95） | ✅ | ✅ | ✅ | [quick-access.md](quick-access.md) |
| 高级筛选（#96） | ✅ | ✅ | ✅ | [advanced-filters.md](advanced-filters.md) |
| 列表列自定义（#97） | ✅ | ✅ | ✅ | [list-columns.md](list-columns.md) |
| 批量修改任意字段（#98） | ✅ | ✅ | ✅ | [mass-update.md](mass-update.md) |
| 客户层级（#99） | ✅ | ✅ | ✅ | [parent-accounts.md](parent-accounts.md) |
| 报价单与发票打印模板（#100） | ✅ | ✅ | ✅ | [print-templates.md](print-templates.md) |
| 工单满意度评价（#101） | ✅ | ✅ | ✅ | [ticket-csat.md](ticket-csat.md) |
| 商机销售团队与业绩拆分（#102） | ✅ | ✅ | ⚠️ 190/191（唯一失败为既有问题，负责人确认上线） | [deal-teams.md](deal-teams.md) |
| 自定义按钮与链接（#103） | ✅ | ✅ | ✅ | [custom-buttons.md](custom-buttons.md) |
| 定时报表（#104） | ✅ | ✅ | ✅ | [report-schedules.md](report-schedules.md) |
| 产品组合包（#105） | ✅ | ✅ | ✅ | [product-bundles.md](product-bundles.md) |
| 上线前安全修复（CSP、运行时数据库角色、上传限制） | ✅ | ✅ | ⚠️ 单元/集成 1574/1575（唯一失败为已知审批竞态，负责人确认上线） | [安全检查](../deploy/安全检查.md) |
| 修复：多级审批并发返回 403 | ✅ | ✅ | ✅ | [approval-race.md](approval-race.md) |
| 全系统发信上限（每天 50 封） | ✅ | ✅ | ✅ | [email-cap.md](email-cap.md) |
| 商机金额与负责人只读（字段权限） | ✅ | ✅ | ✅ | [field-perm-deal-amount.md](field-perm-deal-amount.md) |
| 首次登录强制改密码 | ✅ | ✅ | ✅ | [password-change.md](password-change.md) |
| 试用期与到期停用 | ✅ | ✅ | ✅ | [org-expiry.md](org-expiry.md) |
| 注册邮箱验证 | ✅ | ✅ | ✅ | [email-verify.md](email-verify.md) |
| 平台管理后台 | ✅ | ✅ | ✅ | [platform.md](platform.md) |
| 公司注册（邀请码） | ✅ | ✅ | ⚠️ 负责人批准上线（E2E 2 个负载超时，与本功能无关） | [registration.md](registration.md) |
| 上线前安全复查（依赖、权限与隔离、线上只读核对） | ✅ | ✅ | ✅（第二次运行；第一次为本机依赖被误删） | [security-review.md](security-review.md) |
| 线上恢复演练（2026-12-31） | — | — | ✅ 114/114 表行数一致 | [restore-drill-20261231.md](restore-drill-20261231.md) |
| 故障提醒邮件 | ✅ | ✅ | 见结果文件 | [ops-alert.md](ops-alert.md) |

## 整体回归（全部模块完成后）
命令：`scripts/regression.sh final-mvp` → **PASS**（lint、typecheck、11 文件 181/181、静态导出、生产构建、E2E 6/6）。原始输出：[results/final-mvp-r3-regression.txt](results/final-mvp-r3-regression.txt)
GitHub Pages 实际访问：https://ai001001.github.io/Yonlink-CRM/ 跳转至登录页，显示“静态前端预览，尚未接入真实后端”，直接访问业务页同样跳转登录，控制台无错误。
