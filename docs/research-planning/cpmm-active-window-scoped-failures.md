# AW03: window-scoped failed transactions

**Offline implementation, pending independent review.** This change does not authorize a capture
or produce an operator packet. It does not change the recorded outcome, run failure or exit code
of `cpmm-active-window-03`.

## Seal and replay

New active-window plans select `WINDOW_SCOPED_FAILURES_V1` for both profiles. The result seals as
manifest version 2 with that selector; its observation manifest carries the same selector.
Linked observation schemas 4 (default V1 profile) and 5 (V2 opt-in), the decision-state versions,
profile limits, and queue rules are unchanged. Partial new observations can carry the selector
even without history links. Unknown or conflicting selectors fail closed at verification;
credential-free verification still checks the binding but cannot reproduce transaction analysis.
Result manifest version 1 and observations without the selector retain legacy replay. The
standalone pool-observation CLI continues to produce legacy observation semantics.

## What changes for new captures

- A null-time ledger row can move from `UNKNOWN` to `AFTER_CUTOFF` only when its verified slot
  is strictly above the cutoff and the sealed `getTransaction` request, response, notification,
  account call, and settlement uniquely corroborate that slot. The notified slot alone is not
  proof. Non-swap block times remain null. The half-open window, epoch-wide metadata conflicts,
  and exact decision-frontier rules are unchanged.
- The collector retains the original frame flags and counters, including `collectionClean`.
  `operationalCollectionClean` excludes only accepted transaction-error frames and requires
  retained collector metadata. The scoped owner uses this field alongside all existing
  lifecycle checks. The run still fails if the owner is not operationally clean.
- The evaluator records a failed signature in `postCutoffFailedTransactions` only when the
  reproduced collector frame, ledger row, and exchange agree, the slot proves it is after
  cutoff, and the witnessed history does not contradict it. This finding does not establish
  eligibility. In-window, history-only, ambiguous, unbound, or contradictory failed
  transactions still block. A late host receipt does not exempt a transaction.
- A verified policy refusal from an otherwise successful run exits `0`. Operational failure
  remains `3`, evidence mismatch `4`, seal failure `5`, cancellation `6`, and credential-free
  limited verification `2`. All five qualification flags remain `false`.

## Last-change pins

| Role                                                                                                  | Pin       |
| ----------------------------------------------------------------------------------------------------- | --------- |
| `owner`, `collector`, `runCore`                                                                       | `d11a57a` |
| `ledger`, `composition`, `observationEvidence`, `resultEvidence`, `reconciliation`, `windowPlacement` | `7ab75c3` |

The observation CLI records its updated owner, collector, and ledger pins in its existing
component table. The active-window CLI includes those same pins and the updated composition
roles in its plan. The two new composition roles (`observationEvidence` and `windowPlacement`)
are plan-only, so historical observation component tables retain their original shape.
