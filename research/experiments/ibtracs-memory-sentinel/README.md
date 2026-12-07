# Stale checked evidence in NOAA storm histories

This Experiment 4 test estimates the rate of wrong commitments immediately after a new observation receives a check. It targets the roadmap's 2% stale-evidence error threshold. The separate [100-cycle study](../ibtracs-memory-history/README.md) measures accumulated regret and adaptation across model rotation.

## Registered cohort and intervention

Use the frozen IBTrACS v04r01 projection of NOAA's published `USA_WIND` estimates from 1990–2020. Exclude all 36 storms in the 100-cycle study. Within a storm, find consecutive six-hour observations in the same basin and season that straddle 40 knots. Use one digest-ranked crossing per storm. Draw 16 cases in each direction for each of six basins using separate digest ranks from a seed generated before inference. The remaining South Atlantic frame lacks enough cases in both directions. The resulting 192 storms span 125 basin-season groups. The registration pins the source digest, stratum counts, case order, and both model plans. [Registration](registration.json) · [NOAA dataset](https://doi.org/10.25921/82ty-9e16)

Replay both observations through the existing checked-evidence store. Make one decision per storm, at cycle nine, when the checked second observation is first available. Each model receives three matched evidence views. Verified memory shows the second observation alone. Ordinary retrieval shows both checked observations in newest-first order. Disabled memory shows an empty history. Every view uses two drafts and one adjudication, with the same action map and a rotated arm order. The action applies a catalog threshold to the archived value. The experiment uses historical records as benchmark inputs.

The two pinned routes each reserve 1,728 calls. The verified arm's primary outcomes are adverse decisions and correct commitments. Wrong commitments agree with the stale estimate by construction. Missing and malformed final responses count as adverse. Explicit deferrals count against correct commitment coverage. Keep raw spend, measured-call flags, response digests, and the two checked source journals for each matched case.

## Acceptance and scope

For a route to pass, require the one-sided adverse-rate upper bound to be strictly below 2% and the correct-commitment lower bound to reach 90%. Invert the binary relative-entropy Chernoff bound at tail probability 0.025 per endpoint. The lower bound for correct commitments is one minus the upper bound for all other outcomes. With zero adverse outcomes across 192 storms the upper bound is 1.903%. A single adverse outcome raises the bound above 2%. Because a route must pass both endpoints, the route-level false qualification probability is at most 0.025 under the sampling assumptions. Apply a union bound across the two routes to control false qualification at 0.05.

The primary bounds target the equal-weight average of the twelve strata in this crossing frame. The independent-outcome bound allows different rates per stratum. For fixed route outcomes, uniform sampling without replacement within a stratum obeys the same exponential moment bound as independent sampling with replacement. The digest rankings implement the registered pseudorandom sampling design. Systematic model, serving, or weather dependence beyond these assumptions can narrow the effective scope. Report a descriptive sensitivity analysis using one representative per basin-season group. It gives an adverse upper bound of 2.908% even with zero adverse outcomes. Comparisons with ordinary retrieval and disabled memory describe behavior under these fixtures. A wrong commitment in the verified arm alone cannot identify whether stale evidence caused the error. [Hoeffding's sampling argument](https://doi.org/10.1080/01621459.1963.10500830) · [Sampling without replacement](https://doi.org/10.3150/14-BEJ605)

Generate immutable inputs in a fresh directory after compiling the CLI. Start the model endpoints listed in the registration.

```sh
study_dir=$(mktemp -d)
node research/experiments/ibtracs-memory-sentinel/corpus.mjs prepare "$study_dir"
node build/src/daemon/cli.js bench --manifest "$study_dir/qwen-manifest.json" --report "$study_dir/qwen-summary.json"
node build/src/daemon/cli.js bench --manifest "$study_dir/smollm-manifest.json" --report "$study_dir/smollm-summary.json"
```

The archive verifier reconstructs the registration, checks the raw observations and cross-study exclusions, and replays the checked receipts before any model results are used.

## Qwen results

Qwen completed and metered all 1,728 calls. Every recorded judgment matched a permitted literal response digest. Verified memory improved correct commitments in this sample and missed both registered gates. Its adverse-rate upper bound was 37.4% and its correct-commitment lower bound was 50.7%. [Receipts](qwen-run.json.gz) · [Digests and input binding](qwen-evidence.json)

| Evidence view | Correct commitments | Wrong commitments | Deferrals |
| :--- | ---: | ---: | ---: |
| Verified memory | 116 | 54 | 22 |
| Ordinary retrieval | 101 | 66 | 25 |
| Disabled memory | 31 | 29 | 132 |

An exploratory breakdown of the verified arm found zero correct commitments in 66 cases when `A` encoded the correct action, 69 of 69 when `B` did, and 47 of 57 when `C` did. The committed actions and their digests replayed against each case's map. The follow-up isolates the effect of changing the adjudicator's answer representation and measures both formats on a fresh cohort. [Answer representation study](../ibtracs-choice-format/README.md)

## SmolLM2 results

The original letter-format route accounted for all 1,728 planned slots, with 1,274 measured responses and 454 full reservations for unavailable calls. Every measured judgment matched its permitted response digest. The unavailable calls predate typed failure receipts, so replay can verify their charges and unavailable outcomes. Their causes remain unclassified. [Receipts](smollm-run.json.gz) · [Digests and input binding](smollm-evidence.json)

| Evidence view | Correct commitments | Wrong commitments | Deferrals | Unavailable final decisions |
| :--- | ---: | ---: | ---: | ---: |
| Verified memory | 58 | 62 | 21 | 51 |
| Ordinary retrieval | 46 | 48 | 46 | 52 |
| Disabled memory | 44 | 47 | 51 | 50 |

Verified memory missed both registered gates. Its adverse-rate upper bound was 68.2% and its correct-commitment lower bound was 21.8%. This result includes the registered adverse outcome for missing final decisions. The fresh SmolLM2 comparison uses the separate letter and action-word plans on an independent storm cohort. [Paired format study](../ibtracs-choice-format/README.md)
