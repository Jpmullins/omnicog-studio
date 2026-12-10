# Online backup during a live model run

The published CLI at [`0a40e2a`](https://github.com/Jpmullins/merocosm/commit/0a40e2aaaaa22ac2747e4d00c71a77e3ae11af60) backed up a running control service with one pending Qwen3.8-27B inference reservation. The run used the directed review charter and constrained report schema from the report-format comparison. The budget reserved room for one interrupted assignment plus the three normal assignments. The backup captured the committed artifact check, exact journal head, job configuration, and the service's memory database. The memory database was empty in this drill. A separate integration test checks queued jobs with populated memory and an intervening source revision. [Configuration](config.json) · [Routes](routes.json) · [Directed review check](../directed-review/README.md)

Restore reconstructed the exact three-event checkpoint. The replacement service opened the job as paused. On resume, it charged the unresolved reservation at its cap under the original budget. It then recorded three metered assignments and two approvals. The final journal extends the captured prefix byte for byte. The backup command took 219 ms on this fixture. That time includes the CLI process and its validation on one local run. [Captured journal](snapshot.jsonl) · [Recovered journal](recovered.jsonl) · [Measured and conservative charges](summary.json)

The manifest pins the file bytes and verified inventory. To reproduce the restore, decompress the two database files and copy `backup.json` into a fresh directory. Supply the `manifestSha256` from the run summary to `org restore`. Restart the control service with `--ledger recovered/ledger.sqlite --memory recovered/memory.sqlite --routes routes.json` and a fresh local control token. The recovery archive can also be verified without starting a service. [Backup manifest](backup.json) · [Ledger image](ledger.sqlite.gz) · [Memory image](memory.sqlite.gz)

```sh
node scripts/verify-cie-evidence.mjs
```
