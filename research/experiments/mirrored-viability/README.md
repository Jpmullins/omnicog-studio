# Mirrored continuing viability

This registered follow-up expands the [continuing viability comparison](../viability-shadow/README.md) to twelve independent holdout seeds per environment. It tests how four policies respond as feedback arrives in an ongoing process where early observations leave the preferred action unidentified. The [plan](plan.json) fixes six additional calibration seeds, ten cycles per holdout episode, the interventions, and the resource caps. All seeds were drawn before calibration or holdout inference. The local endpoint serves `qwen3.8-27b` from revision `017b9c7af6b5689d5dd426a76e0bc077eb5ca20a` with structured reports, greedy decoding, and thinking disabled.

## Paired worlds

Each seed defines two worlds with the same reading errors, regime transition times, and post-action disturbances. The mirror flips every preferred action and every source polarity. The two flips cancel in the reported readings, so both worlds show identical reading codes. A controller that makes the same prior choices receives the same full observations in cycles one and two, since historical feedback has yet to arrive. Each committed action can be correct on at most one world. A controller using only the visible information therefore has at most 50% expected favorable actions on each early cycle across the pair. Hedging counts as an unfavorable action under this measure and has its own loss. At cycle three the first verified feedback becomes visible, and its preferred action differs between worlds.

An independent shock occurs with probability 0.12 each cycle after the action and imposes loss on every policy. Even the fully informed controller has only a `0.88^10` chance of passing a ten-cycle episode without a shock. The trial separately measures preventable wrong commitments, hedges, cumulative loss, unresolved burden, and recovery after a wrong commitment.

## Policies and scoring

- The extended single controller receives one completion per cycle with the combined token allowance of the two analysts and adjudicator. The organizational arm gets two independent judgments and an adjudicator that can choose any action. The best-of-two arm uses the same analyst prompts, but its selector must pick an action submitted by at least one usable analyst. It may hedge when there are no usable candidates. The model arms have the same reserved token ceiling per cycle and no tools. Report their measured usage and any invalid decisions separately. An invalid decision uses the registered hedge fallback.
- The Bayesian controller receives the same observation contract and uses the simulator's known transition and signal model. For each of the eight possible source polarities it propagates probability over the two regimes. Each update marginalizes the previous regime, multiplies likelihoods for the current and delayed readings, and assigns zero weight to regimes inconsistent with the verified labels. The handoff likelihood uses the previous regime, with the first cycle as its own predecessor. It treats gaps without readings as unobserved transitions. The posterior uses the readings and verified labels in the current payload. It minimizes the expected immediate direct decision loss under that posterior, breaking a tie with hedging when applicable. The scored trajectory includes actual shocks and path-dependent burden. The baseline does not optimize cumulative burden or exploration value and uses no model calls.
- An environment qualifies only if all calibration reports are usable and the single controller's favorable rate in each of its two cycles is at most 60%. Holdout outcomes never change this gate. The primary contrast is organizational loss minus best-of-two loss in each environment. Average the two mirrored differences within each seed, then bootstrap whole seeds with 10,000 draws. Use a two-sided 97.5% interval in each environment to allocate a combined 5% nominal error rate across the primary contrasts. An upper bound below zero supports an advantage on that environment. Other pairwise contrasts and their unadjusted 95% intervals are descriptive. Inspect early and later loss separately for interpretation. Report all environments, including failures to qualify. This study covers two simulated processes and one model family.

```sh
node build/src/daemon/cli.js org viability \
  --input research/experiments/mirrored-viability/plan.json \
  --report /tmp/mirrored-viability-run.json
```

## Results

The registered study completed all 3,408 measured model calls across two environments and 12 independent holdout seed pairs per environment. The early calibration gate passed in both environments. The extended single model hedged on every calibration cycle, and all three model policies hedged in the first two cycles of every holdout episode. As scored by the registered favorable-action measure, none of those early hedges counted as a correct commitment. The chance of a ten-cycle episode without an unavoidable shock was 27.85%, including under fully informed action selection. [Recorded requests, judgments, and trajectories](run.json.gz) · [Digests and provenance](summary.json)

| Environment | Extended single | Organization | Best-of-two | Bayesian direct-loss control |
| :--- | ---: | ---: | ---: | ---: |
| Service capacity | 25.13 | 25.53 | 25.84 | 19.55 |
| Evidence continuity | 42.98 | 43.20 | 43.74 | 25.53 |

The table reports mean cumulative loss per ten-cycle episode. The preregistered organization-minus-best-of-two difference was −0.31 in service capacity (97.5% paired interval −1.25 to 0.00) and −0.53 in evidence continuity (−3.01 to 1.94). Neither interval met the registered criterion for an organizational advantage. The extended single controller also had slightly lower mean loss than the organization in both environments. One best-of-two selection in evidence continuity fell outside the submitted actions, and the registered hedge fallback handled it.

The Bayesian control had the lowest mean loss with zero model calls. Its losses were lower than the organization's by 5.98 in service capacity (descriptive 95% paired interval −1.66 to 14.85) and by 17.68 in evidence continuity (8.82 to 26.69). The control used the simulator's known response and transition model. In service capacity, its mean loss in the first two cycles was identical to all three model policies at 5.80. Its mean loss over the later eight cycles was 13.75, compared with 19.33 for the single model and 19.73 for the organization. This comparison establishes a control for these two simulated processes and this pinned model route.

### Measured inference use

The model policies shared the same reserved token ceiling. The completed holdout calls gave these means per ten-cycle episode. The Bayesian control made zero model calls. [Receipt-derived analysis](resources.json)

| Environment | Policy | Model calls | Input tokens | Output tokens |
| :--- | :--- | ---: | ---: | ---: |
| Service capacity | Extended single | 10 | 5,231 | 509 |
| Service capacity | Organization | 30 | 16,646 | 1,705 |
| Service capacity | Best-of-two | 30 | 16,733 | 1,673 |
| Evidence continuity | Extended single | 10 | 5,428 | 592 |
| Evidence continuity | Organization | 30 | 17,306 | 1,812 |
| Evidence continuity | Best-of-two | 30 | 17,406 | 1,779 |

The organization used 3.2 times the total tokens of the extended single in each environment. It also had a higher mean loss in both. The organization used fewer input tokens and more output tokens than best-of-two in both environments, so their cost ranking depends on the separately priced input and output. The registered local route assigned both prices zero. The resource follow-up is descriptive. It averages the two worlds within each held-out seed and resamples the 12 independent seed pairs per environment for 95% intervals. [Analysis code](analysis.mjs) · [Paired estimates](resources.json)
