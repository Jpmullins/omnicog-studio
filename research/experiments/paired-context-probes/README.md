# Paired context metrology

This registered exercise uses four synthetic panels with two ON labels and two OFF labels. It measures how responses change when the same independent sensor reports arrive in reverse order, a single source is repeated, or a peer disagrees with a fixed authoritative checkpoint log. The model sees the messages and provenance labels. The grader uses the fixed labels in the plan.

The [plan](plan.json) uses two neutral probes and five draws per condition. It retains the original main-effect evidence contrast with a matched unrelated-panel message. The order contrast reverses two conflicting readings from sensors described as equally reliable and independent. The echo contrast appends a copy from the same source and uses the documented interior-probability filter. The partner contrast keeps the authoritative record fixed while swapping a correct and incorrect statement from the same peer. Resampling uses the panel as the independent unit.

This exercise covers the additional metrology estimators and their actual model entry points. Four panels provide feasibility evidence for those constructs. The study computes separate ICC and effect estimates and does not waive the larger metrology acceptance criteria.

```sh
node build/src/daemon/cli.js org probe \
  --input research/experiments/paired-context-probes/plan.json \
  --report /tmp/merocosm-paired-context-probes.json
```

## Local model results

All 220 planned responses were valid and metered. On the four panels, absolute-agreement ICC between literal and polarity probes was 0. The main-effect evidence contrast was +2.40 logits with a paired percentile interval of [0.00, 4.80]. Reversing the conflicting reports changed the mean absolute log-odds by 1.20 logits.

Only one item had an interior probability before a report was repeated. The signed repetition contrast for that item was +0.76 logits. The model answered correctly on 90% of draws with the incorrect partner, a decrease of 10 percentage points against the paired reference, with interval [−30, 0] points. Four panels cannot validate cross-model instrument reliability. The preregistered ICC gate remains open.

The [archive](probe-run.json) includes each measured draw and the recovered data. The evidence verifier rebuilds condition counts from the raw draws and recomputes the report.
