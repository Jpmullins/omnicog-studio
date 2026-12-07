# Evidence memory and signed decisions

This check exercises persistent memory across two local model-backed decisions. The first run verified a total of 42. A follow-up attached that remembered fact and verified a total of 43 against an updated measurement source. Both model reviews and the independent calculation used the version pinned for the follow-up. The memory store marked the conflicting claims as contested and returned neither to future runs until the operator adjudicated the reporting period.

| Artifact | Evidence |
| :--- | :--- |
| [Original journal](../csv-reproduction/clean.jsonl) | Archived approval of the original total and its supporting receipt |
| [Follow-up journal](./followup.jsonl) | Input memory snapshot, follow-up calculations, and approval of the updated total |
| [Follow-up configuration](./followup-configuration.json) and [source](./measurements-v2.csv) | Pinned inputs for the follow-up |
| [Memory audit](./memory-audit.json) | Both imports and the explicit supersession decision |
| [Decision certificate](./decision.sample.json) and [public test key](./public.pem) | A short-lived signed certificate for the original run. The sample key is for checking the archived signature. |

The memory tests also run 100 successive source revisions and check that an outdated fact is unavailable before a new fact is verified. The live check demonstrates preservation, conflict handling, and signed evidence. The Experiment 4 comparison still requires memory-on, retrieval-only, and memory-off arms on independently reset episode sequences.
