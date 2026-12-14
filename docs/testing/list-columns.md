# 列表列自定义（#97）— 三轮测试记录

日期：2026-12-14　环境：同 [leads.md](leads.md)　参考：Zoho CRM Customize List View　依赖：[字段级权限](field-permissions.md)

数据库迁移 `20270108090000_list_columns`：
- 新增 `list_column_prefs` 表，每人每个列表一行。
- CHECK 约束：列表只能是线索、客户、商机；列设置为数组，1–30 列。

## 功能
- **入口**：线索、客户、商机列表新增“列设置”：勾选要显示的列，用上移、下移调整顺序；可以“恢复默认”。
- **保存**：设置按人保存在服务端，换电脑同样生效，只对自己有效。
- **固定列**：名称列始终在最前，操作列始终在最后，都不能隐藏。
- **新增的列**：之后新增、设置中没有记录的列追加在后面并显示，不会因为旧设置而被隐藏。
- **字段权限**：被字段权限隐藏的列（如对某角色隐藏的电话）不出现在设置中，也不能通过设置显示出来。
- **只影响显示**：列表接口返回的数据与字段不变。属于个人设置，不写审计。
- **接口**：`GET/PUT/DELETE /api/list-columns?list=`。
- **实现**：三个列表的每一列都按其标题的翻译键加了固定标识（如 `leads.company`），设置按这些标识保存。
- **不做**：
  - 列宽调整。
  - 自定义字段作为列表列。
  - 联系人、工单等其他列表的列设置。
  - 管理员为全员设置默认列。

## 第一轮：功能测试
命令：`npx vitest run tests/list-columns/list-columns.r1-functional.test.ts`
结果：**2/2 通过**（第一次运行即通过）。原始输出：[results/list-columns-r1-functional.txt](results/list-columns-r1-functional.txt)

覆盖：
- **接口**：
  - 默认为空；保存后覆盖保存；恢复默认返回 204。
  - 按人、按列表、按组织隔离。
  - 校验：列表不支持、空数组、重复列、标识格式错误、标识过长、超过 30 列、多余字段，都返回 400；未登录返回 401。
- **应用规则**：
  - 没有设置时原样显示。
  - 按设置排序与隐藏；名称列在前、操作列在后且始终显示。
  - 设置中没有的列追加在后并显示；被字段权限隐藏的列仍然隐藏。

## 第二轮：集成测试
命令：`npx vitest run tests/list-columns tests/leads tests/accounts tests/deals tests/views tests/field-permissions tests/advanced-filters tests/demo tests/i18n`
结果：**22 个文件 249/249 通过**。原始输出：[results/list-columns-r2-integration.txt](results/list-columns-r2-integration.txt)

覆盖：
- **只影响显示**：保存列设置前后，线索列表接口返回的数据完全相同。
- **列表独立**：三个列表的设置互不影响。
- **停用与启用**：用户停用后无法访问（返回 401）；重新启用后，原来的设置仍在。

## 第三轮：回归测试
命令：`bash scripts/regression.sh list-columns`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；224 个测试文件 1519/1519；两种构建成功；端到端 186/186（含本功能新增的 1 个用例）。原始输出：[results/list-columns-r3-regression.txt](results/list-columns-r3-regression.txt)

端到端新增 `e2e/list-columns.spec.ts`：
- 线索列表打开“列设置”，取消勾选“公司”并保存：表头不再显示“公司”，刷新后保持。
- 点“恢复默认”后，“公司”重新显示。

### 失败与修复
- **类型问题**：
  - 列设置函数起初使用通用的列类型，导致表格列失去 antd 的类型推断，类型检查报错。
  - 改为接收 `TableColumnsType<记录类型>`，页面中显式传入 `Lead`、`Account`、`Deal`。
- **代码规范**：设置对话框起初在渲染时读取保存的列（违反 React 规则），被 lint 发现；改为打开对话框时把列名放入状态。
- **自查**：插入按钮时生成了错误的 JSX 写法，类型检查发现后已改正。
