# 自定义按钮与链接（#103）— 三轮测试记录

日期：2026-12-17　环境：同 [leads.md](leads.md)　参考：Zoho CRM Custom Buttons / Custom Links　依赖：[自定义字段](custom-fields.md)、[字段级权限](field-permissions.md)

数据库迁移：
- `20270113090000_custom_buttons`：新增 `custom_buttons` 表；创建人被删除时只把 `created_by_id` 置空。
- `20270113090100_custom_buttons_check`：
  - CHECK 约束：名称去空白且非空；只用于线索、客户、商机；URL 模板以 `http://` 或 `https://` 开头。
  - 唯一索引：名称在同一对象内不区分大小写唯一。

## 功能
- **设置 › 自定义按钮**（需 `customfield.manage`，即管理员）：为线索、客户、商机分别维护按钮。
  - 可设置名称、URL 模板、可见角色（不选为全部）、启用和顺序；每个对象最多 10 个。
  - 编辑时可点击标签插入合并字段：标准字段，以及启用的自定义字段（写作 `custom.键`）。
- **模板校验**（服务端）：
  - 只允许 http 和 https。
  - 网站地址部分不能为空，也不能包含合并字段，防止用记录数据拼出其他网站地址。
  - 只能使用目录中的字段。
  - 花括号必须成对。
- **详情中的按钮**：线索、客户、商机详情的操作栏显示可用按钮，在新窗口打开（`noopener noreferrer`）。
  - 链接由服务端生成，只对当前用户可见的记录生成，并按当前角色和启用状态过滤。
  - 字段权限隐藏的字段、停用的自定义字段按空值处理，每个值单独做 URL 编码。
  - 生成结果不是 http/https 地址时，该按钮不显示。
- **审计**：增删改写 `custombutton.*` 审计。
- **接口**：
  - `GET/POST /api/custom-buttons`（列表带合并字段目录）。
  - `PATCH/DELETE /api/custom-buttons/:id`。
  - `GET /api/custom-buttons/render?entity=&recordId=`。
- **演示数据**：客户上的【演示】外部资料查询，打开保留域名 `example.com` 上的示例地址，带客户名称和 ID。
- **不做**：
  - 在系统内执行动作的按钮（如调用工作流、函数、Webhook）。
  - 列表页的批量按钮。
  - 按钮点击统计。
  - 联系人、工单等其他对象。

## 第一轮：功能测试
命令：`npx vitest run tests/custom-buttons/custom-buttons.r1-functional.test.ts`
结果：**3/3 通过**。原始输出：[results/custom-buttons-r1-functional.txt](results/custom-buttons-r1-functional.txt)

覆盖：
- **增删改与审计**：列表带合并字段目录；不能修改对象；增删改各有审计。
- **模板校验**：
  - `javascript:`、`ftp:` 返回 `scheme`。
  - 主机部分含合并字段、主机为空返回 `host_placeholder`。
  - 未知标准字段、未知自定义字段返回 `unknown_field`。
  - 花括号不成对返回 `syntax`。
  - 以下都返回 400：名称为空、名称过长、不支持的对象、未知角色、重复角色、负数顺序、多余字段。
- **唯一、上限与权限**：
  - 同一对象内不区分大小写重名返回 409；不同对象可以同名。
  - 第 11 个按钮返回上限错误。
  - 经理不能维护按钮（403）。
- **生成链接**：
  - 中文、空格、`&` 和 `@` 都正确编码，空字段生成空值。
  - 只给经理的按钮和停用的按钮不显示。
  - 商机的 ID、金额、日期、自定义字段都正确生成。
  - 看不到的记录、其他组织都返回 404；不支持的对象返回 400；未登录返回 401。

## 第二轮：集成测试
命令：`npx vitest run tests/custom-buttons/custom-buttons.r2-integration.test.ts tests/custom-fields tests/field-permissions tests/custom-roles tests/deal-teams tests/leads tests/accounts tests/deals tests/audit tests/i18n tests/demo`
结果：**25 个文件 271/271 通过**。原始输出：[results/custom-buttons-r2-integration.txt](results/custom-buttons-r2-integration.txt)

覆盖：
- **字段权限**：
  - 邮箱和自定义字段对销售隐藏后，销售得到的链接中这两个值为空，管理员不受影响。
  - 停用的自定义字段按空值生成，也不能再用于新模板。
- **自定义角色与商机团队**：
  - 基础角色为销售的自定义角色看到“销售可见”的按钮，看不到“经理可见”的按钮。
  - 看不到商机时返回 404；加入商机团队（只读）后可以得到按钮。
- **数据库兜底**：直接写库时，联系人对象、`javascript:` 地址、首尾空白的名称、大小写不同的重名都被拒绝。
- **演示数据**：只有 1 个客户按钮，名称带【演示】，域名是 `example.com`；重建演示数据后仍是 1 个。

## 第三轮：回归测试
命令：`bash scripts/regression.sh custom-buttons`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；236 个测试文件 1561/1561；两种构建成功；端到端 192/192（含本功能新增的 1 个用例；之前在 main 上也会失败的 `workflows.spec` 经理用例这次也通过）。原始输出：[results/custom-buttons-r3-regression.txt](results/custom-buttons-r3-regression.txt)

端到端新增 `e2e/custom-buttons.spec.ts`：
- 管理员新建线索按钮，点击 `{{name}}` 标签插入合并字段，保存后列表显示“全部角色”。
- 打开线索详情，按钮链接按线索名称编码，在新窗口打开，并带 `noopener noreferrer`。
- 结束时删除按钮。

`e2e/navigation.spec.ts`：管理员的设置菜单加入“自定义按钮”。

### 失败与修复
- **测试环境冲突**：第一次运行第一轮时，另一个会话（排查 workflows 用例）正在用同一个测试库跑测试，两边互相清空数据，导致 `TRUNCATE` 死锁、用户丢失，3 个用例全部失败。确认没有其他测试进程后重新运行，以重新运行的结果为准。
- **测试写法**：第一轮的“生成链接”用例期望列表里有“查询”按钮，但该用例并没有创建它，已改为只期望“搜索”。
- **功能调整（第二轮发现）**：停用的自定义字段起初仍会把原值放进链接，与“只能使用启用字段”的规则不一致。已改为按空值生成，第二轮断言也随之收紧；改动后重新运行并保存了第一轮的输出。
- **翻译文案**：URL 模板提示中起初用花括号示范合并字段写法，被翻译函数当成占位符，`i18n` 一致性测试因此失败。已改为用文字说明写法。

## 线上检查（2026-12-17）
部署 `8fddbd8`：服务器迁移状态为最新，Pages 流水线成功；重建演示数据后有 1 个自定义按钮。

用演示销售王芳做只读检查，没有修改任何数据。登录用演示登录接口，检查后退出：退出返回 204，之后再请求返回 401。
- **客户详情的按钮**：为她的第一个客户生成 1 个按钮“【演示】外部资料查询”，链接指向 `https://example.com/company-lookup?name=…`，客户名称已编码。
- **按钮设置**：读取按钮设置接口返回 403，销售不能维护按钮。
