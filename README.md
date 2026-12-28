# tangli-ticket-serverless

一道完整的「Serverless 函数 · 部署排障」工程师题包：虚构演出票务平台「棠梨剧场」的电子票交付栈
（AWS Lambda / SQS / DynamoDB / KMS / API Gateway 风格的 SAM 模板）在 staging 发布后表现为
「部署成功但不出票、旧查票接口对新票 404」，解题者需要从模板、打包产物、版本别名、事件源角色权限、
队列可见性超时、消费幂等与毒消息处理几个层面定位并修复。全部业务数据、日志与凭据均为合成虚构。

## 包内容

| 路径 | 内容 |
| --- | --- |
| `brief/task.md` | 任务说明、本地运行方式、部署语义、验收目标与约束 |
| `brief/feedback-r1.md`、`feedback-r2.md` | 两轮模拟需求方验收反馈（功能 -> 可靠性） |
| `workspace/` | 初始故障 workspace（TypeScript 源码+dist、模板、本地模拟器、seed、合成故障日志） |
| `solution/workspace/` | 完整参考解 workspace；`solution/NOTES.md` 根因与修复表；`solution/reference.patch` |
| `alternatives/alt_b/workspace/` | 第二套正确实现（GetItem 预检+条件写、不同的 ticketId 格式、旧表优先读、不同超时参数） |
| `verifier/` | 独立 Python verifier、冻结的模拟器/旧版本夹具、可见+隐藏夹具生成器、变异体测试、独立复核记录 |
| `tools/` | 合成夹具生成器、MANIFEST/PROVENANCE 生成与检查脚本 |
| `verification/` | 真实命令日志与 JSON 结果（复现、干净克隆、verifier、初始失败态、变异体） |
| `PROVENANCE.md`、`LICENSE`、`MANIFEST.md` | 来源/许可/哈希清单 |

## 环境

- Node.js **>= 22.13**（构建脚本使用内置 `node:module.stripTypeScriptTypes`；实测 Node 22.22.2）。运行时产物是纯 ESM JS。
- Python 3.8+（实测 3.11.9）用于 verifier 与检查脚本；不需要 pip install：PyYAML 已纯 Python vendored 在 `verifier/vendor/yaml/`。
- 无需联网、无需 AWS 账号、无需 Docker、无 npm install；唯一 JS 依赖 js-yaml 4.1.0 已 vendored。
- 仓库根 `.gitattributes` 固定 `* text=auto eol=lf`：默认 Windows（`core.autocrlf=true`）全新 clone 仍检出 LF，`PROVENANCE.md` 的逐文件字节哈希可直接复核。

## 快速开始

```
cd workspace
node scripts/build.mjs        # 构建 src/*.ts -> dist/*.js
node scripts/reproduce.mjs    # 重置本地栈 -> 部署 -> 写入旧票 -> 回放 240 事件 -> 抽样查票 API
```

初始状态预期（真实输出见 `verification/initial-repro.log`）：`handlerResolved=1`、`API live=1 latest=2`、
`allPermissions=false`、`responseType=none`、`process rounds=0`、`tickets=0`、`api new=none`。部署本身返回成功。

## 验收与证据

```
python verifier/run_verifier.py --workspace solution/workspace --label reference --json out.json
python verifier/run_verifier.py --workspace workspace --label initial                 # 预期 FAIL
python verifier/run_verifier.py --workspace alternatives/alt_b/workspace --label alt_b
python verifier/run_mutants.py                                                       # 8 变异体 + 2 对照
python tools/check_package.py
python tools/check_provenance.py
```

实测结果（对应 `verification/` 下的日志/JSON）：

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 参考解 verifier | `VERIFIER_OK checks=77 fixtures=visible,hidden`，exit 0 | `verification/verifier.log`、`verifier.json` |
| 初始 workspace verifier | `VERIFIER_FAIL failed=32 checks=77`，exit 1 | `verification/verifier-initial.log`、`verifier-initial.json` |
| alt_b 等价实现 | `VERIFIER_OK checks=77`，exit 0 | `verification/verifier-alt-b.log`、`verifier-alt-b.json` |
| 变异体 | 8/8 全部 FAIL（`MUTANTS_KILLED 8/8`），reference/alt_b 对照 PASS | `verification/mutation.log`、`mutation.json` |
| 干净克隆复跑 | build exit 0、reproduce exit 0、verifier exit 0 | `verification/clean-run.log`、`verifier-clean.json` |
| 两次复现一致性 | `repro-1.log` 与 `repro-2.log` SHA-256 相同（`b2de67c3…4fc0`），`REPRODUCIBLE identical=true` | `verification/repro-1.log`、`repro-2.log`、`repro-hash.txt` |
| 参考解摘要 | tickets=210、legacy=12、dlq=10、api new=200×3 / legacy=200×2 / unknown=404、rounds=26、processed=230 | `verification/repro-1.log`、`clean-run.log` |
| 包完整性 / 来源许可 | `PACKAGE_OK` / `PROVENANCE_OK ... secret_hits=0` | `verification/package.log`、`provenance.log` |

参考解实际修复内容：issuer 的 `Handler` 改为 `dist/handler.handler` 并重建；API 增加 `AutoPublishAlias: live`；
issuer 角色补 `TicketsQueue` 的四个 SQS 动作与 `TicketDataKey` 的 `kms:Decrypt`；`VisibilityTimeout` 6 → 180；
SQS 事件增加 `FunctionResponseType: ReportBatchItemFailures`；issuer 逐条校验字段/HMAC/过期，按消息返回失败项，
`PutItem` 加 `attribute_not_exists(orderId)` 条件并使用确定性 `TKT-<orderId>` 票号；API 保持「新表→旧表」兼容查询。

## 题目与隐藏夹具

公开 seed 13167（时钟 2026-12-01T12:00:00Z）：240 事件 = 210 有效唯一订单 + 20 重复 + 6 缺字段/坏 JSON + 4 过期签名；
另有 12 条旧票。隐藏验收 seed 90210、时钟 2027-03-15T09:30:00Z：124 事件 = 100 有效 + 10 重复 + 6 缺字段 + 4 过期 +
4 签名错误；verifier 还执行「对已处理批次直接重复调用」的至少一次投递检查。

## 与投标提案的差异（如实说明）

1. 提案提到 AWS SAM CLI + LocalStack + 固定镜像摘要。实际执行环境没有 `sam`、`localstack`、`aws` CLI，也没有
   LocalStack 镜像（拉取需要联网、体积较大），因此本题包改用**零依赖的本地 AWS 兼容模拟器**：
   `workspace/sim/stack.mjs` 与独立 verifier 自己的 `verifier/harness/stack.mjs` 覆盖 Lambda 版本/别名、API 路由、
   SQS 事件源/可见性/重投/DLQ/部分批失败、DynamoDB 条件写、KMS 与 IAM 策略校验。**没有执行真实 AWS 或 LocalStack 部署**，
   也不声称执行过。这样做的收益是干净环境可断网、确定性复现。
2. 提案写 Node 20。实际构建脚本依赖 Node >= 22.13 的 `stripTypeScriptTypes` 做零依赖 TS→JS 构建；只在已有 dist 的
   情况下运行时不需要 22.13。实测环境为 Node 22.22.2。
3. 没有 OCI 镜像归档/`compose`：本包不依赖容器。
4. `incident/` 下是**合成故障日志摘录**（由初始故障行为整理，不是真实 AWS 日志）。`verifier` 的变异体数量、等价实现、
   240 事件与 210 有效订单等承诺均已兑现，见上表。

## 许可

代码 MIT；文档/任务文本/合成数据 CC BY 4.0；明确授权用于 AI 模型训练、评测、改写与再分发。逐文件来源与 SHA-256 见 `PROVENANCE.md`。
