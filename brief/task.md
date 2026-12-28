# 棠梨剧场 · 电子票交付 Serverless 部署排障

## 1. 场景

虚构演出票务平台「棠梨剧场」的 staging 栈刚刚完成一次发布：CloudFormation 显示更新成功，
新版本代码也已构建，但上线后出现三类症状：

1. 新订单已付款并写入 SQS 队列，却不出票；SQS 控制台显示消费事件源处于 disabled/权限错误状态。
2. 旧 GET /v1/orders/{orderId}/ticket 对新订单返回 404，而发布会前入库的旧订单仍能查到票。
3. 发布窗口内监控显示：重投、函数超时重试和脏消息混合时，队列会反复重试同一批消息，
   既可能重复出票，也可能让整批有效消息被毒消息拖住，最终一起进入死信。

你要在这个 workspace 里定位并修复「打包/版本别名切换/事件源权限/队列配置/消费幂等与毒消息处理」
这组相互叠加的部署故障，使 staging 栈重新具备正确、可重复的出票能力，同时不破坏旧查票接口和历史票。

## 2. 交付的 workspace

- `ticket-issuer/`：TypeScript 源码（`src/handler.ts`）与构建产物（`dist/`），SQS → DynamoDB `tangli-tickets`。
- `ticket-api/`：TypeScript 源码与产物，提供旧的 `GET /v1/orders/{orderId}/ticket`。
- `ticket-core/`：共享校验/时钟/HMAC 辅助与本地 AWS-SDK 兼容客户端。
- `infra/template.yaml`：SAM 风格模板（函数、队列、DLQ、KMS key、DynamoDB 表、IAM、事件源）。
- `baseline/`：发布前冻结的 version 1 产物（只读参考，不要改它来绕过问题）。
- `sim/`、`scripts/`：本地模拟器与部署/种子/冒烟/复现脚本。
- `seed/`：固定 seed 13167 生成的 240 条 SQS 事件、12 条历史票与 manifest（全部合成虚构）。
- `incident/`：本次发布的合成故障日志摘录。

## 3. 本地运行（不需要 AWS 账号、不需要联网、不需要 npm install）

```
cd workspace
node scripts/build.mjs          # 把 src/*.ts 构建为 dist/*.js（Node 内置类型擦除）
node scripts/reproduce.mjs      # 重置本地栈 -> 部署 -> 写入历史票 -> 回放 240 条事件 -> 调用查票 API
```

当前初始状态应先复现症状：部署虽然返回成功，但 issuer 处理器无法解析、事件源因 IAM 缺权限不消费，
API 的 `live` 别名仍指向旧版本；`reproduce.mjs` 的 SUMMARY 会给出 `tickets=0` 与 `api new=none` 等真实状态。

环境：Node >= 22.13（构建使用 `node:module` 的 `stripTypeScriptTypes`；运行时产物为纯 ESM JS）。
Python 仅用于题目包的独立 verifier，解题不需要 Python。

### 本地部署语义（由 `sim/stack.mjs` 实现，必须理解）

- 每次 `deploy` 为每个函数发布一个新的 Lambda 版本；首次部署时 version 1 来自 `baseline/`，新版本为 version 2。
- API Gateway 路由与 SQS 事件源调用函数别名 `live`；只有模板函数声明 `AutoPublishAlias: live` 时，
  部署才会把 `live` 指向新版本，否则它继续停在 version 1（这正是新 API 代码不生效的原因）。
- SQS 事件源只有消费角色同时具备 `sqs:ReceiveMessage`、`sqs:DeleteMessage`、`sqs:GetQueueAttributes`、`sqs:ChangeMessageVisibility`
  以及队列 CMK 的 `kms:Decrypt` 时才会启用；缺失时映射 disabled，消息不被消费。
- 队列 `VisibilityTimeout` 应至少为消费函数 `Timeout` 的 6 倍；函数 Timeout 不得低于 10 秒。
- SQS 事件需声明 `FunctionResponseType: ReportBatchItemFailures`，处理器返回 `{ batchItemFailures: [{ itemIdentifier: messageId }] }`；
  未声明时任何正常返回都会被当作整批成功并删除消息。
- 重试到 `maxReceiveCount` 仍失败的消息进入 `TicketsDLQ`（现有模板已配置 maxReceiveCount=3）。
- DynamoDB 本地客户端在每次调用时按函数角色的 Policies 校验 IAM；条件写支持 `attribute_not_exists(<attr>)` 与 `attribute_exists(<attr>)`。
- 模板内联函数请使用长格式 `Ref` / `Fn::GetAtt` / `Fn::Sub` / `Fn::Join`（模拟器不支持 `!Ref` 等短标签）。

### 现有事件与票据字段

每条 SQS 消息的 `body` 是 JSON：`orderId, eventId, eventName, seat, priceCents, expiresAt, signature`。
`signature` = `HMAC-SHA256(secret, "orderId|eventId|eventName|seat|priceCents|expiresAt")` 的小写 hex；
secret 来自函数环境变量 `TICKET_SIGNING_SECRET`（本地测试值，非真实凭据）。
`expiresAt` 早于当前模拟时钟 `TICKET_CLOCK` 的签名视为过期。
`ticket-core/index.js` 已提供 `missingFields`、`verifyTicketSignature`、`isExpired`、`nowMs` 等辅助函数。

出票记录（`tangli-tickets` 表，主键 `orderId`）字段：`orderId, ticketId, eventId, eventName, seat, priceCents, issuedAt, schemaVersion`；
新票 `schemaVersion="2"`、`issuedAt` 为 ISO-8601、`ticketId` 非空且跨订单唯一。旧票表 `tangli-legacy-tickets` 保留原样（`schemaVersion="1"`）。

## 4. 验收目标

修复后的 workspace 交给 `verifier/run_verifier.py`（独立断言，不复用 workspace 的自测脚本）验收：

1. `node scripts/build.mjs` 后部署成功：两个函数处理器都能解析；两函数 `live` 别名均指向最新版本；API 路由不变。
2. 队列/事件源配置正确：issuer 角色权限完整；可见性超时 ≥ 6 × 函数超时且函数超时 ≥ 10；DLQ 配置保留；事件源报告部分批失败。
3. 事件处理：所有有效订单恰好一张票且字段正确；重复事件不改变已有票（`ticketId`、`issuedAt` 保持首次值）也不新增票；
   缺字段/非法 JSON/过期/签名错误事件最终进入 DLQ，同批有效消息正常出票；最终源队列清空、DLQ 只含毒消息。
4. 至少一次语义：对已处理批次直接重投（模拟函数超时重试）后 DynamoDB 状态完全不变，且有效批次不返回失败项。
5. API 回归：新票与旧票查询都返回 200 与原记录，未知订单 404；旧票表一行不丢。

公开验收夹具为 seed 13167（240 条事件）；隐藏验收集合使用不同 seed/时钟/签名，硬编码订单号或票号无法通过。

## 5. 约束

- 只改 `workspace/` 内的模板、源码、构建产物与脚本；不要改 `baseline/` 的旧版本语义，不要依赖修改模拟器（verifier 使用自己的冻结副本）来通过。
- 保持逻辑 ID 与对外契约：`TicketApiFunction`、`TicketIssuerFunction`、`TicketsQueue`、`TicketsDLQ`、`TicketsTable`、`LegacyTicketsTable`、`LegacyQueue`、`LegacyKey`、`TicketDataKey`；API 路径 `GET /v1/orders/{orderId}/ticket`；
  环境变量 `TICKETS_TABLE`、`LEGACY_TICKETS_TABLE`、`TICKET_SIGNING_SECRET`；队列名 `tangli-tickets-queue` / `tangli-tickets-dlq`；表名 `tangli-tickets` / `tangli-legacy-tickets`。
- 不引入公网资源、真实凭据或真实客户数据；全部数据为合成虚构。
