# Tangli ticket serverless workspace (initial state)

这是「棠梨剧场」电子票交付栈的初始 workspace。完整任务说明、部署语义与验收目标见包根目录 `../brief/task.md`；
本文件只说明如何运行本地模拟器与各目录职责。

## 快速复现

```
cd workspace
node scripts/build.mjs
node scripts/reproduce.mjs
```

`reproduce.mjs` 每次都会清空 `.stack/`，执行：部署模板 → 写入 12 条历史票 → 回放 `seed/events.json` 的 240 条事件
（210 有效订单 + 20 重复 + 6 缺字段/坏 JSON + 4 过期）→ 抽样调用查票 API，并打印确定性 SUMMARY（末行 `REPRO_DONE`）。
重复运行同一修复版本的输出应逐字一致；可用 `Get-FileHash` / `sha256sum` 比较。

其他命令：`node scripts/deploy.mjs`（在现有状态上再部署一版）、`node scripts/seed.mjs`、`node scripts/smoke.mjs`。

## 环境与限制

- Node.js >= 22.13。构建脚本使用 Node 内置的 `stripTypeScriptTypes`；运行时为纯 ESM JS，无 npm 依赖、无网络、无 AWS 账号。
- 本地栈是题目自带的确定性 AWS 兼容模拟器（`sim/stack.mjs`），模拟 Lambda 版本/别名、API 路由、SQS 事件源/可见性/DLQ/部分批失败、
  DynamoDB 条件写、KMS 与 IAM 策略校验。它不是真实 AWS，也不连接 LocalStack；本地测试凭据全部为合成测试值。
- 本地 DynamoDB 客户端（`ticket-core/aws-lite.js`）支持 `PutItem`/`GetItem`/`DeleteItem`/`UpdateItem(SET …)`/`Query`/`Scan`，
  条件表达式支持 `attribute_not_exists(attr)` / `attribute_exists(attr)`；每次调用按当前部署的函数角色 Policies 鉴权。
- 模板请使用长格式 `Ref`、`Fn::GetAtt`、`Fn::Sub`、`Fn::Join`；不支持 YAML 短标签（`!Ref` 等）。
- 事件源角色需要的 SQS 动作：`sqs:ReceiveMessage`、`sqs:DeleteMessage`、`sqs:GetQueueAttributes`、`sqs:ChangeMessageVisibility`；
  队列使用 CMK（`KmsMasterKeyId`）时还需要该 key 上的 `kms:Decrypt`。事件源权限不足会在模拟器里直接 disabled。
- 出票 SQS 事件需设置 `FunctionResponseType: ReportBatchItemFailures`；处理器返回 `{ batchItemFailures: [{ itemIdentifier }] }`。
  未声明时正常返回会被视为整批成功，消息直接删除（毒消息不会进 DLQ）。
- 别名 `live` 只在函数声明 `AutoPublishAlias: live` 的部署后指向新版本；version 1 冻结在 `baseline/`（请勿修改 baseline 绕过切换）。
- 模拟时钟：`TICKET_CLOCK` 环境变量（`reproduce.mjs` 使用 `seed/manifest.json` 的固定时钟）；真实运行时缺省为 `Date.now()`。

## 目录

| 路径 | 说明 |
| --- | --- |
| `infra/template.yaml` | SAM 风格栈模板（函数、表、队列、DLQ、KMS、IAM、事件） |
| `ticket-api/` | 查票 API（`src/handler.ts` → `dist/handler.js`） |
| `ticket-issuer/` | SQS 消费出票（`src/handler.ts` → `dist/handler.js`） |
| `ticket-core/` | 共享领域辅助（签名/过期/时钟）与本地 DynamoDB 客户端 |
| `baseline/` | 发布前 version 1 冻结产物（模拟器只读使用） |
| `seed/` | 固定 seed 合成事件、历史票与 manifest |
| `incident/` | 合成故障日志摘录，用于定位线索 |
| `sim/stack.mjs` | 本地模拟器实现 |
| `scripts/` | `build` / `deploy` / `seed` / `smoke` / `reproduce` / `runner` |
| `vendor/js-yaml.mjs` | 唯一 vendored 依赖（js-yaml 4.1.0，MIT） |
