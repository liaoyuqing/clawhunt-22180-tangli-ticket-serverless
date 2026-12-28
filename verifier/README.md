# Independent verifier

`run_verifier.py` grades a candidate workspace WITHOUT running or trusting its `scripts/`, `sim/` or tests.
It copies the candidate workspace to a temp directory, replaces `ticket-core/aws-lite.js` with the frozen
client, deploys using its own copy of the simulator (`harness/stack.mjs`) and frozen version-1 baseline
(`harness/frozen/`), generates its own fixtures (`fixtures.py`), invokes handlers in child processes and
asserts an oracle computed in Python. Exit 0 prints `VERIFIER_OK checks=...`; exit 1 prints `VERIFIER_FAIL`
with the first failing checks.

## Run

```
python verifier/run_verifier.py --workspace solution/workspace --label reference --json out.json
python verifier/run_verifier.py --workspace workspace            # initial state: expected FAIL
python verifier/run_mutants.py                                   # 8 mutants FAIL + 2 controls PASS
```

`bash verifier/run.sh` and `bash verifier/run_mutants.sh` are thin wrappers (on Windows use Git Bash).

## Fixtures

- visible: seed 13167, clock 2026-12-01T12:00:00Z — 240 events: 210 valid unique orders, 20 duplicate deliveries,
  6 missing-field/invalid-JSON, 4 expired signatures; 12 legacy tickets.
- hidden: seed 90210, clock 2027-03-15T09:30:00Z — 124 events: 100 valid unique, 10 duplicates, 6 malformed,
  4 expired, 4 bad-signature poison; 12 legacy tickets.
- Both are processed in phases: first valid orders, then duplicates (clock advanced +1h to expose overwrites),
  then a mixed batch where poison messages are placed before remaining valid orders. Finally the first five
  valid events are re-invoked directly twice (timeout/at-least-once redelivery) and state must not change.

## What is asserted (77 checks per run with both fixtures)

Deployment: template parses, both handlers resolve, both `live` aliases target the latest published version,
API route exists, SQS mapping enabled, `FunctionResponseType: ReportBatchItemFailures`, batch size 1..10,
issuer timeout ≥ 10, visibility ≥ 6 × timeout, CMK on queue, DLQ + maxReceiveCount 2..10, issuer role has four
SQS actions + `kms:Decrypt`, API role can read both tables, issuer can write tickets.
Behaviour: every phase drains with no parked/stuck messages; final ticket set == valid unique orders with
matching fields (`eventId/eventName/seat/priceCents`), `schemaVersion="2"`, unique non-empty ticketIds, valid ISO
`issuedAt`; duplicates leave existing items byte-for-byte equal with no new orders; DLQ contains exactly the poison
message ids and no valid/duplicate ids; legacy table unchanged; API returns 200 for new and legacy orders (same
legacy ticketId) and 404 for unknown orders; direct redelivery succeeds without returning failures and leaves state unchanged.

## Mutation controls

`run_mutants.py` builds 8 broken variants from the reference and requires each to FAIL: stale handler path,
no live alias cutover, no KMS decrypt, no dedupe/condition, no partial-batch failure reporting, broken legacy
route, fake health logs (no writes), and tampered always-pass local self-check with broken business code.
Reference and alt_b must PASS. Result is written to `verification/mutation.json`.

## Known limits of this verifier

- It simulates the AWS subset used by this exercise; it is not a real AWS deployment test.
- It does not execute TypeScript builds; it grades the built `dist` artifacts and the template. Candidates
  must run `node scripts/build.mjs` after editing `src/`.
- IAM evaluation covers the actions/resources required by this task only, using wildcard matching on the
  resolved ARNs; managed policies AWSLambdaBasicExecutionRole / AWSLambdaSQSQueueExecutionPolicy /
  AWSLambdaDynamoDBExecutionRole are pre-defined.
- Resource logical IDs and the API path are fixed by the task contract; the verifier addresses them by name.
