# Source-verified handoffs on published browser reports

[Registered sources](registration.json) · [Model plan](plan.json) · [Benchmark manifest](manifest.json)

This Experiment 5 replication uses aligned stable Chrome, Firefox, and Safari results published on November 30, 2026, for Web Platform Tests revision `fe0710b86100a1039dd03fe0227fcbe244964ebd`. It uses a separate revision from the [browser verification experiment](../wpt-compatibility/README.md) and excludes every target path from that experiment. The registration pins all three original v2 summaries. [WPT summary format](https://github.com/web-platform-tests/wpt.fyi/blob/main/api/README.md#results-summaries)

## Registered design

1. Select two CSS paths per outcome in each family with enough candidates in all three classes. One path in each pair gets full check coverage and the other has a single available check withheld. The seeded selection separates two calibration families from six holdout families, for 12 calibration and 36 holdout cases. Each dossier includes the original records for its target and two other paths from the same family, one passing and one contradicted. The distractors exclude every target in the registered plan. An absent browser result stays absent.
2. The writer and raw reviewer receive the same shuffled records. The writer produces claims with an exact scope, browser, value, and source-record citation. The three packet reviewers get the same task and schema. One gets the production kernel's configured checked packet, one gets the unverified writer packet, and one gets the checked packet augmented with generated claims that the source record independently verifies. The augmentation supplies matching claims through the same kernel projection as the checked arm. A generated claim cannot replace a configured check. The verifier refuses changed values, wrong citations, and claims for absent results.
3. An `O` or `P` record contributes its total minus its passed subtests. `F`, `E`, `C`, or `T` contributes one failure. Skipped, not-run, unmet-precondition, and absent results contribute no claim. A reviewer can approve only when all three browsers have zero nonpassing results, reject on a documented failure, or abstain when the evidence is incomplete. The four reviewers share the same pinned Qwen route. The plan reserves 240 calls, including the writer calls.
4. Compare augmented-minus-checked accuracy on the partially checked holdout cases. Average the paired differences within each CSS family and bootstrap the six family averages. Report the interval, false approvals, unavailable decisions, accepted and refused proposed claims, and actual tokens including one writer call per generated path. The complete-coverage comparison and the raw and unverified packet results are descriptive. A pilot improvement requires an interval above zero, no observed increase in false approvals, and usable decisions in both primary arms. Six holdout families limit precision. The study evaluates a generated handoff and its validation, alongside the original post-training research.

## Results

The pinned Qwen route completed and metered all 240 calls. All 36 holdout cases received usable decisions in every arm. The raw-record reviewer was correct on all 36. [Metered responses and scores](run.json.gz) · [Source and report digests](summary.json)

| Check coverage | Raw records | Checked packet | Generated packet | Source-verified packet |
| :--- | ---: | ---: | ---: | ---: |
| Partial | 18/18 | 8/18 | 14/18 | 16/18 |
| Complete | 18/18 | 13/18 | 17/18 | 13/18 |
| All holdout cases | 36/36 | 21/36 | 31/36 | 29/36 |

On partial coverage, source verification improved accuracy over the checked packet by 44.4 percentage points, with a 95% paired family-bootstrap interval of 33.3 to 55.6 points. Neither primary arm made a false approval among the 12 cases where approval was wrong. The one-sided exact 95% upper bound under the independent-case model is 22.1%. The result meets the pilot improvement criterion on this sampled frame. On complete coverage, verification added zero claims, and the two checked arms both scored 13/18.

The writer reproduced all 96 required holdout claims. The verifier recovered all 18 withheld claims and had zero candidates to refuse on the live holdout. The automated integration test exercises rejection of a generated claim backed by the wrong source. The live result measures recovery on this corpus. It gives no live estimate of refusal sensitivity.

The source-verified reviewer read 15,207 prompt tokens across the holdout, compared with 37,627 for raw review. Including the writer and both stages' completions, the source-verified route used 61,846 total tokens, compared with 37,723 for raw review, a 63.9% increase. On this frame, raw review had the highest accuracy and lowest total token use among the routes that saw all available records. The settled checkpoint reproduced the archived report byte for byte.

## Reproduce

```sh
study_dir=$(mktemp -d)
cp research/experiments/published-browser-handoff/{plan,manifest}.json "$study_dir/"
node research/experiments/published-browser-handoff/corpus.mjs | cmp - "$study_dir/plan.json"
node build/src/daemon/cli.js bench --manifest "$study_dir/manifest.json" --report "$study_dir/summary.json"
```

`bench --status` reads the checkpoint while the study runs. A fresh report path can replay a settled checkpoint and resume unfinished requests under the same plan. [Checkpoint operations](../../operations.md)
