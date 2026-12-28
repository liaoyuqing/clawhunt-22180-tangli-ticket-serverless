# 独立复核记录

## 复核者身份与日期

- 复核者：`delivery-22180/verifier-reviewer`（独立复核 subagent）。未参与 `brief/`、`solution/`、`workspace/` 及 `verifier/`（含 run_verifier.py、fixtures.py、harness）的编写。
- 复核日期：2026-12-29。
- 复核后修订：verifier 加深 API 完整返回体校验后复跑通过。
- 工作目录：`<package root>`。
- 写入声明：本轮仅新增本文件。三条验收命令运行期间设置 `PYTHONDONTWRITEBYTECODE=1` 以避免写入 `__pycache__`；未改动 workspace、solution、alternatives、verifier 源码或 verification 产物。verifier 自身会复制候选 workspace 到系统临时目录执行并在结束时清理。

## 复核范围

指定阅读并实际检查的文件：

- `brief/task.md`、`brief/feedback-r1.md`、`brief/feedback-r2.md`
- `workspace/README.md`、`workspace/infra/template.yaml`、`workspace/package.json`、`workspace/seed/manifest.json`
- `solution/NOTES.md`、`solution/workspace/infra/template.yaml`、`solution/workspace/ticket-issuer/src/handler.ts`、`solution/workspace/ticket-api/src/handler.ts`、`solution/workspace/ticket-core/index.js`
- `alternatives/alt_b/workspace/infra/template.yaml`、`alternatives/alt_b/workspace/ticket-issuer/src/handler.ts`、`alternatives/alt_b/workspace/ticket-api/src/handler.ts`
- `verifier/README.md`、`verifier/run_verifier.py`、`verifier/fixtures.py`、`verifier/harness/run.mjs`、`verifier/harness/runner.mjs`、`verifier/harness/stack.mjs`
- `verifier/harness/frozen/TicketApiFunction/handler.js`、`verifier/harness/frozen/TicketIssuerFunction/handler.js`、`verifier/harness/frozen/ticket-core/aws-lite.js`、`verifier/harness/frozen/package.json`
- 辅助核对：`verifier/run_mutants.py`、`verification/mutation.json`、`tools/check_package.py`；并对 `workspace/` 与 `solution/workspace/` 搜索隐藏夹具特征（`90210`、`2027-03-15`）。

## 三条真实命令与结果

均在包根目录执行。命令、退出码与原始关键输出如下：

| 命令 | 退出码 | 关键输出 | 实测耗时 |
| --- | ---: | --- | ---: |
| `python verifier/run_verifier.py --workspace solution/workspace --label review-reference` | 0 | `VERIFIER_OK checks=77 fixtures=visible,hidden` | 26409 ms |
| `python verifier/run_verifier.py --workspace workspace --label review-initial` | 1 | `VERIFIER_FAIL failed=32 checks=77` | 12985 ms |
| `python verifier/run_verifier.py --workspace alternatives/alt_b/workspace --label review-alt-b` | 0 | `VERIFIER_OK checks=77 fixtures=visible,hidden` | 24672 ms |

`review-initial` 的前若干条失败（原样摘录，后续输出被 verifier 截断到前 25 条）：

```text
VERIFIER_FAIL failed=32 checks=77
  FAIL visible:live_alias_TicketApiFunction :: live=1 latest=2
  FAIL visible:handler_resolved_TicketIssuerFunction :: Runtime.HandlerNotFound: src/handler.handler (no JS artifact under <tmp>\workspace\ticket-issuer; looked for src/handler.js, src/handler.mjs, src/handler.cjs)
  FAIL visible:batch_item_failures :: None
  FAIL visible:event_source_permissions :: {'sqsActions': {'sqs:ReceiveMessage': False, 'sqs:DeleteMessage': False, 'sqs:GetQueueAttributes': False, 'sqs:ChangeMessageVisibility': False}, 'kms': False}
  FAIL visible:visibility_ratio :: visibility=6 timeout=30
  FAIL visible:phase_valid_processed :: {'ok': False, 'reason': 'event_source_disabled', ...}
```

复核后修订：verifier 加深 API 完整返回体校验后复跑通过。上表为对当前版本（`verifier/run_verifier.py` SHA256 `548687D49CE2A9A3D84AF0B38DF365516BF00A2ABE17F2448B5CC108E14506B6`，19171 字节）重新执行的结果，运行前后哈希一致；三条退出码仍为 0、1、0。

三条结果与任务说明的期望（0、1、0）一致。未运行 `run_mutants.py`：它会写回 `verification/mutation.json`，超出本轮“只写一个文件”的约束；AC4 的变异体结论引用既有 `verification/mutation.json`，同时本轮独立重跑了 reference 与 alt_b 两个对照。

## AC3 复核：verifier 独立设计复核；功能 + 回归 + 正确性

### 1. 独立性与防篡改

- `run_verifier.py` 将候选 workspace 复制到临时目录（忽略 `.stack`、`.git`、`node_modules`、`__pycache__`、`*.tmp`），用 `verifier/harness/frozen/ticket-core/aws-lite.js` 覆盖候选的 `ticket-core/aws-lite.js`；部署使用 verifier 自己的 `harness/stack.mjs`，version 1 使用 `harness/frozen/<Function>/`，不读取候选 `baseline/`。
- 夹具由 verifier 的 `fixtures.py` 在运行期生成，期望值（tickets、legacy、DLQ messageId 集合、API 检查项）在 Python 侧计算；候选的 `scripts/`、`sim/`、`seed/` 均不参与部署、回放或断言。`run.mjs` 不 import 候选的自测或模拟器。
- 预期字段、订单集合与毒消息集合来自 verifier 生成的数据，不来自候选脚本输出；因此候选篡改自测脚本、日志或本地 seed 不会改变判定。既有 `weakened_local_tests` 变异体（业务代码不写票 + 篡改恒通过的 `reproduce.mjs`）被 verifier 判为失败。
- 在候选可见的 `workspace/` 内搜索 `90210`、`2027-03-15` 均无命中；隐藏夹具不在 workspace 的 seed 中。

### 2. 功能、回归与正确性覆盖

逐项对照任务第 4 节：

- 部署/IaC：模板可解析、部署无错误；`TicketApiFunction`/`TicketIssuerFunction` 存在且 handler 可解析；两函数 `live` 指向最新版本；API 路由为 `GET /v1/orders/{orderId}/ticket`；SQS 映射存在、启用、批次 1–10、`ReportBatchItemFailures`；issuer `Timeout >= 10`、队列 `VisibilityTimeout >= 6 × Timeout`；队列 DLQ 名称与 `maxReceiveCount 2–10`、队列 CMK 非空；issuer 具备四条 SQS 动作与 CMK `kms:Decrypt`；API 可读新表/旧表；issuer 可写新表。
- 队列与毒消息：visible 夹具 210 个有效订单 + 20 个重复 + 6 个缺字段/坏 JSON + 4 个过期；hidden 夹具 100 个有效订单 + 10 个重复 + 6 个缺字段/坏 JSON + 4 个过期 + 4 个错签名。混合阶段把毒消息排在有效消息之前；最终源队列 `remaining=0`/`parked=0`，DLQ messageId 集合与毒消息集合完全相等，且不含有效/重复消息。
- 幂等与至少一次：有效阶段后与重复投递阶段后逐条比较 `tickets` 快照，重复订单的记录需完全相等，且不新增订单；随后直接重投前五个有效事件两次，要求两次调用均成功、不返回 `batchItemFailures`，且前后三份快照完全不变。
- 正确性字段：最终每个有效订单恰有一条票；`eventId`、`eventName`、`seat`、`priceCents` 逐字段等于事件；`schemaVersion == "2"`；`ticketId` 非空字符串且跨订单唯一（不限定格式）；`issuedAt` 可解析为 ISO-8601；毒消息订单不得出现票。
- 旧票/旧 API 回归：最终 `tangli-legacy-tickets` 与夹具旧票逐条相等；旧票查询返回 200 且响应体与夹具旧票整行字典相等；新票查询返回 200 且响应体与 `Tickets` 表中该订单完整记录字典相等；未知订单返回 404。
- 结果：AC3 总体满足。断言覆盖了部署配置、队列/权限、正常处理、重复与重投幂等、毒消息隔离、正确性字段和旧接口/旧票回归。

## AC4 复核：不完整实现与规避测试不通过；不同正确实现通过

### 1. 变异体与对照

- 既有 `verification/mutation.json` 记录：8 个变异体全部 `rc=1`，`killed=8`、`total=8`；两个对照 reference、alt_b 均 `rc=0`、`failed_checks=[]`、`checks_total=77`。
- 8 个变异体覆盖：API 不切 `live`、issuer 缺 KMS 解密、handler 指向 src、无去重/无条件覆写、不报部分批失败、API 丢旧表回退、只打成功日志不写票、业务损坏并伪造恒通过的本地自测。每个变异体均至少有 1 条检查失败。
- 本轮独立重跑 reference 与 alt_b：两者均为 `VERIFIER_OK checks=77 fixtures=visible,hidden`、退出码 0，佐证两个对照当前可复现。`run_mutants.py` 未重跑（见上）。

### 2. 等价正确实现

`alternatives/alt_b` 与参考解在实现层面不同：issuer 先 `GetItem` 预检再做条件 `PutItem`；`ticketId` 格式为 `ALT-<orderId>-<eventId>`；issuer `Timeout: 20`、队列 `VisibilityTimeout: 240`；API 先查旧表再查新表。两者使用同一组外部行为断言，均通过，说明 verifier 没有把 `ticketId` 具体格式、`Timeout` 具体值、写入前是否预读、API 两表查询顺序等实现细节硬编码进断言。

### 3. 结论

AC4 满足：提供的两个不同正确实现均通过；8 个不完整/规避变异体均失败；篡改候选脚本、日志或本地自测不能改变 verifier 结论。

## 发现的问题与风险

以下均不阻塞本轮 AC3/AC4 结论（未发现会令 reference/alt_b 误判或令已列变异体漏判的阻塞问题），属于边界覆盖与加固建议：

1. **未执行构建步骤（非阻塞）**：verifier 只使用候选已有的 `dist/*.js` 与模板，不运行 `scripts/build.mjs`，也不校验 `src` 与 `dist` 一致。若候选只修 `dist` 而 `src` 未修复/已损坏，或删除了构建脚本，行为断言仍可能通过；与 task 第 4 节“`node scripts/build.mjs` 后部署成功”的验收表述存在缺口。`verifier/README.md` 已将其列为已知限制。建议由 verifier 自带构建逻辑在隔离副本中重建，或至少校验必要的构建产物。
2. **部分 IAM 断言绑定具体 DynamoDB API（非阻塞，潜在假阴性）**：`issuer_write_perm` 只检查 `dynamodb:PutItem`，`api_perms` 只检查 `dynamodb:GetItem`。若一个正确实现改用本地客户端支持的 `UpdateItem`（条件写）或 `Query`/`Scan` 读取，并按下用的动作收窄 IAM 策略，运行时行为正确但会被上述静态检查误判为失败。现有参考解与 alt_b 都使用 `PutItem`/`GetItem`。建议允许等价的写动作集合/读动作集合，或根据 handler 实际调用判定。
3. **API 响应体校验（复核后已加固；残留风险：返回字段完全一致要求）**：复核后 `verifier/run_verifier.py` 已改为新票查询 `body` 必须等于最终 `Tickets` 表中该 `orderId` 的完整记录字典，旧票查询 `body` 必须等于 legacy 夹具整行字典；原先“只比 `orderId`/`ticketId` 即可通过”的假阳性窗口已关闭，reference 与 alt_b 仍为 77/77 通过。残留风险：断言要求返回字段完全一致，若实现完整返回原记录但额外附加派生字段，或做字段投影/重命名，会被判失败；这是与 task“返回 200 与原记录”一致的严格要求，但收窄了 API 响应形状的实现自由度。
4. **若干静态契约未完全收紧（非阻塞）**：本地模拟器对任意 `AutoPublishAlias` 都会把内部 `live` 指针推进到新版本，而 `run_verifier.py` 只比较 `liveAliasTarget == latestVersion`，未检查模板中的别名值是否为 `live`（写 `prod` 也会显示 `live=latest`）；`queue_cmk` 只要求 KMS ARN 非空，未校验使用 `TicketDataKey`；`maxReceiveCount` 允许 2–10，未按初始模板“保留 3”严格断言；IAM 允许 `sqs:*`、`dynamodb:*` 或 `Resource: "*"` 这类宽授权，只要所需动作命中；除函数外，队列/表/DLQ/key 的固定逻辑 ID 主要按物理名称间接约束。建议在后续版本按 task 第 5 节的固定契约收紧。
5. **运行期隔离与隐藏夹具（非阻塞，取决于威胁模型）**：隐藏 seed/时钟确实不在 `workspace/`，但 `verifier/README.md` 和 `fixtures.py` 本身写有 `90210`/`2027-03-15`；且 `run_verifier.py` 把含 `expected` 的完整 fixture 写入 `<tmp>/harness-config.json`，`run.mjs` 实际并不需要 `expected`。候选 handler 作为任意 Node 代码与 harness 同机执行，可读取 `LSTACK_STATE_PATH`、`process.argv` 中泄露的 verifier 路径以及上述配置，从而在刻意针对 verifier 时读取隐藏预期或直接改状态文件。若交付时只向解题者暴露 `workspace/`，且威胁模型不包含“候选代码主动攻击 verifier 内部文件”，则不影响本次验收；现有变异体只覆盖脚本/日志篡改。建议：(a) harness 配置剔除 `expected`，只传运行所需事件/时钟/legacy；(b) 分发时不要将 `verifier/`、`solution/` 一并交给解题者。
6. **时钟与夹具建模（非阻塞）**：visible/hidden 均通过 `TICKET_CLOCK` 驱动，有效票到期时间为基准时钟 +24h；duplicates 用 +1h，redelivery 用 +2h，混合阶段则回到基准时钟（相对重复阶段回拨 1h）。这不会阻断使用 `nowMs()` 的常规正确实现，但夹具时钟非单调；且每次调用都启动新的 Node 子进程，不覆盖真实 Lambda 热容器中“模块级缓存时钟/issuedAt”的缺陷。`issuedAt` 只校验 ISO-8601 格式，未与模拟时钟比对（brief 也仅要求 ISO）。此外 `read_secret` 只接受模板中字面量字符串的 `TICKET_SIGNING_SECRET`，若用 `Fn::Sub` 等内联函数赋密钥会回退到默认密钥并可能误判。均为边界建模限制。

## 最终结论

**PASS。** AC3、AC4 均满足：verifier 使用独立 harness、冻结 v1 基线、冻结 DynamoDB 客户端并现场生成夹具，不依赖候选 `scripts/`、`sim/`、`seed/`；断言覆盖部署 IaC/别名/IAM、队列配置、幂等/重投、毒消息 DLQ、旧票/旧 API 回归与主要正确性字段。三条复核命令实测结果依次为 0、1、0（77、77、77 项检查，初始态失败 32 项）；两个不同正确实现均 77/77 通过，既有 8/8 变异体均被杀死。

上述 6 项为不阻塞的边界覆盖/加固建议，未发现阻塞性假阳性或假阴性；本轮不重复评判 AC1、AC2、AC5 的其余交付件。
