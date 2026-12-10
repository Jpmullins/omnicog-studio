# Merocosm Studio

Merocosm Studio is the desktop workbench for designing, running, and exploring AI collectives. It hosts the Assistant, browser and model connections, saved sessions, and local workbench service. The app uses Merocosm Core for institutional execution and Merocosm Worlds for 3D rendering and scene editing.

The [system map](docs/system-map.md) describes the evolving-world runtime, its ground rules, and the components available today. Open **Worlds → New world → Live resource world** for a configured example. To add the same resource coordination to any saved world, open **Ground rules**, enable coordination, and configure resource demand on its places or agents. Select **Use in conversation** to inspect or change a world entity from the assistant.

The desktop app includes a sessioned assistant, named agents, swarm execution, governed decision runs, and worlds with isolated project spaces. The two-project game commission is an end-to-end example of the world runtime. It ties a real request and Git-backed work to browser evidence and a release decision.

From the assistant, ask a connected OpenAI-compatible model to create a world with two projects and have the first request a playable browser game from the second. The projects appear as the assistant creates them. In the world, the commission shows the requester and studio, their messages, Git history, the playtest report, and the release decision. **Play game** opens the approved build in an isolated window.

## Run from source

Check out `merocosm` and `merocosm-worlds` beside `merocosm-studio`. Use `MEROCOSM_CORE_DIR` and `MEROCOSM_WORLDS_DIR` to select different local checkouts. The bootstrap command builds and installs both libraries and links the Worlds asset tree and the Core research fixtures. Run `npm run bootstrap -- --refresh-lock` when deliberately updating those dependencies.

Studio uses the existing Merocosm profile under Application Support on macOS or the XDG configuration directory on Linux. `MEROCOSM_DATA_DIR` selects a different directory. Keep the former app closed when opening the same profile in Studio. The source CLI is `node build/src/daemon/cli.js`. The installed Studio CLI is `merocosm-studio`.


Requires Node.js 24.12 or newer and a desktop session. Git is required for repository operations and OpenSSH is required for SSH forwarding.

```sh
npm run bootstrap
npm run dev
```

Run `npm run package` on Linux to build the AppImage for the host architecture. Pass `-- --linux --arm64` or `-- --linux --x64` to pick an architecture. To build a Debian package, use `npm run package -- --linux deb --config.linux.maintainer="$MEROCOSM_PACKAGE_MAINTAINER"` with the release maintainer's name and contact address in `Name <email>` format.

On Ubuntu or Debian, use the Debian package. The installer adds Merocosm’s AppArmor profile on systems that support it. The AppImage uses FUSE 3 and requires a desktop session that supports the Chromium sandbox. If it reports a FUSE error, prefix its launch command with `APPIMAGE_EXTRACT_AND_RUN=1` to use the built-in extract-and-run mode. [AppImage FUSE documentation](https://docs.appimage.org/user-guide/troubleshooting/fuse.html#extract-and-run-type-2-appimages)

**Assistant** is the conversational entry point. Keep separate conversations in projects, switch between connected models, attach Google files or a repository, and ask the assistant to prepare a swarm plan. Conversations and unsent drafts are saved locally. Useful preferences and project facts are remembered automatically; **Memory** shows the stored facts and lets you edit or forget them. Replies use a bounded recent conversation window plus relevant saved memories, while the full transcript stays in history. Project memories are scoped to their project. A swarm’s internal coordinator remains separate from this personal assistant.

Use **Create** in the Assistant to start an empty world, choose a LUMA starter, or add a project. **New project** defaults to the open world and opens the new project in the right panel. Team work approved in a linked conversation appears in that world’s activity and keeps the project association. Open **Worlds** to browse and use **Asset library** to preview and place LUMA assets.

The coordinator recruits agents and starts them. Click an agent's name to read its session and send guidance directly. During a run you can recruit an agent with another provider. Pauses and failed verification appear in the same conversation.

In the OpenAI, Anthropic, Gemini, or compatible connection form, enter the endpoint and key as needed. Use **Load models** to preview the provider's catalog, or leave **Model ID** blank and select **Connect** to look it up. Merocosm connects a single available model or asks you to choose when the catalog has several. You can also enter a model ID directly. Catalog lookup uses the configured route, including an SSH tunnel when selected, and inference starts when you test the connection or start a run. [OpenAI model catalog](https://developers.openai.com/api/reference/resources/models/methods/list) · [Anthropic model catalog](https://platform.claude.com/docs/en/api/models/list) · [Gemini model catalog](https://aistudio.google.com/api-reference/models/list-models)

Choose **Add model** on a connected provider to reuse its endpoint, SSH settings, and API key. The new model gets a separate connection, so you can assign the two models to different swarm roles and disconnect either independently. If a session-only key is lost after restart, **Reconnect** restores the original connection and its model assignments.

Use **Tools → Follow up** on a finished swarm to open an editable draft with its coordinator connection, team size, topology, and swarm-wide model settings. CSV swarms reuse the rows saved with the original run. Coding swarms keep the original Git revision and let you change the coding assistant. For signed-in research, share the page again from Browser. Starting the new draft creates its own run and plans the work from the objective you edited. Named lane layouts and their model routes carry into the new plan review.

Use **Tools → Save team setup** on a swarm to reuse its team with a fresh objective. Open **Templates → Team setups** to start a draft with that topology, model routing, and execution pool. Review the restored lane routes before launching, or use **Configure → Use new lane layout** to recruit a different arrangement or team size.

Detected Qwen models on Docker-hosted vLLM use direct responses by default. Choose **Model options → Thinking mode → Server default** when connecting to use the endpoint's configured reasoning mode. [vLLM reasoning outputs](https://docs.vllm.ai/en/stable/features/reasoning_outputs/)

Open a run to see its 3D view, then choose **Board** for messages and members or **Conversation** to guide the coordinator or an agent. Use the run controls to pause, resume, or cancel it. Existing events, reports, and evidence remain inspectable. A follow-up creates a new run with its own activity.

**Views → Custom views** shares the selected agent and the current observation. If WebGL is unavailable, use the member list and **Restore 3D** to retry. Desktop restart preserves the selected run, lane, agent, and board. The runtime retains its own logs and journals separately from view preferences.

For an attached live system, **Load earlier from Msgboard** fetches more channel or thread history where available. The board continues to show available messages if the remote system stops reporting.

## Use a ChatGPT plan

Choose **Connections → Continue with ChatGPT**. The system browser opens the OpenAI consent screen for Merocosm. With plan usage granted, Merocosm loads the account's model catalog and selects the first eligible model. **Choose model** changes the selected model and **Test connection** verifies that it returns a completed response. API-key connections are available through **OpenAI API**.

**ChatGPT accounts** displays each saved registration separately. Merocosm reuses the registration on reconnect, refreshes access in the background, and keeps the selected model. **Manage usage** opens the account's usage settings. A plan usage limit pauses new inference on that connection for the desktop session until an explicit connection test succeeds. Sign-out attempts remote revocation and clears local tokens. [Sign in with ChatGPT for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source)

## Browser research

Open a link from a conversation or choose **Tools → Browser** to open the browser panel beside your work. Choose **Use this page** to attach the active tab to the current draft, or include an HTTP or HTTPS link in a new objective. Dismissing the panel keeps its tabs open. Use **Configure → Research sites** to edit the starting pages or disable browsing. **Read pages** is the default. It uses an isolated Chromium parser for HTML or plain text and follows links within the selected origins. An explicitly selected loopback URL works for local previews.

Choose **Use page controls** for sites that reveal results after a click, a search entry, or a dropdown selection. An agent gets a temporary Chromium session for its assignment and sees the current page's visible controls and values. By default, research allows GET and HEAD requests to the selected origins. **Use this page** opens an anonymous research session.

For cookie-based sign-in, sign in within an Merocosm browser tab and choose **Share signed-in page** from the draft. The draft defaults to page controls and can use **Read pages** instead. Merocosm applies the tab's matching cookies only to its approved HTTPS origin or loopback preview. Closing the tab or leaving that origin ends access, and a completed or canceled swarm releases its grant. Cookies stay in the desktop process. Captured page text goes to the selected models and is recorded in run history.

Enable **Review form submissions before sending** in **Research sites** to let each worker assignment propose one same-origin, URL-encoded POST on HTTPS or a loopback preview. The desktop shows the destination and the fields Chromium prepared, with secret field values masked. **Send request** approves that request once. **Evidence** records the site's HTTP status and any readable response. Verifiers review that evidence using their own browser sessions. Forms that require file uploads, password fields, or script-only submissions need a different interaction path.

**Board → Evidence** shows the pages the swarm opened, the actions agents took, the model and paired executor, and the result after each action. The events include timestamps for each action and later result. When a page redirects, the request and final address appear in the record. The board records reads, actions, and failures. The verifier receives recorded pages and actions with the workers' reports. A custom view can include **SourceEvidence** alongside the map or board and bind a metric to the capture count. AG-UI observers receive the visit and action metadata in swarm state.

## Custom views

Open **Views → Custom views** on a local run or attached system. The 3D view and custom view share the selected agent and current activity. For Legion they also share the active channel and open thread. Try “Put the map beside the board, have the board follow the selected agent, and group reviewers by model.” Use **Revise view** to change the current layout or **New view** to start over. Saved workspaces are reusable across swarms and stored in the desktop database. The example and JSON editor work without a model connection.


Ask for a guidance composer to message the coordinator or the agent selected on the map or roster. Choose the recipient, enter your message, and press **Send**. Drafts stay with their recipients when you switch between them. The board shows the posted message and subsequent replies. Verifiers can check recent operator messages that Merocosm delivered to the assignments under review, together with nearby recorded state changes and worker posts. Sending is available in live views of active local swarms. Shared MCP and standard A2UI layouts display the panel as read-only.

The [A2UI 1.0 renderer](https://github.com/a2ui-project/a2ui) draws the generated surface. Each `.a2ui.json` export contains a `name` and a `messages` array with A2UI `createSurface` and `updateComponents` operations for the `urn:merocosm:a2ui:swarm:1` catalog. Merocosm supplies `updateDataModel` with live counts and binds the map, roster, and board to the selected observation. Exports contain the layout and filters. The generation model receives the workspace request, catalog, and prior layout when revising.

The [workspace schema](src/shared/workspace.ts) defines the component and binding contract. Add trusted components to the [renderer catalog](src/ui/WorkspaceSurface.tsx) to extend it. Local model-change controls use the daemon’s existing permissions and ask for confirmation. MCP App panels can be composed into the same layout. The model receives the connected app names and IDs when generating a layout.

Try “Put the verified deliverable next to the 3D map and show how many documents have been published.” A generated workspace can include a `VerifiedDeliverable` panel and a metric bound to `/counts/deliverables`. The document appears at its publication time in replay. The saved layout can be reused on another run and uses that run’s approved result. In a shared MCP App, changing between the saved workspace and **Observe and replay** preserves the selected agent and time. The AG-UI bridge renders the document using bindings from the standard A2UI catalog.

**Artifacts** lists worker and verifier reports. **Templates** supports repeatable jobs with explicit dependencies and optional PDF, CSV, Markdown, or text sources. Extracted source text and task context go to the model selected for that task. Saved templates omit source-file contents.

Ask for one finished checklist, memo, or other text document in **New swarm**. The coordinator can add a separate assignment to assemble it from the team’s findings. If the planner sets a word limit, an oversized draft gets one rewrite before the verifier sees it. The verifier reviews the draft against the findings before it appears as a **Verified deliverable** in the conversation and **Views → Artifacts**, where it can be exported. A failed review pauses the run. Open the draft in the member transcript to retry it and its review, add guidance for the next attempt, and resume. The completed worker reports are retained.

## Swarm topology

Use **Topology** in the New swarm team panel to let the coordinator choose automatically or to select the structure yourself.

| Topology | How it runs |
| --- | --- |
| Peer mesh | Agents run in parallel and can message peers directly. |
| Coordinator hub | Agents run in parallel and post to the coordinator. The coordinator can relay evidence when an agent is waiting. |
| Team lanes | Agents run in parallel and can message workers in their lane or the coordinator. |
| Pipeline | Stages run in order and receive the earlier reports. Recruiting adds another stage before verification. |

For a live parallel swarm, name a topology in a message to the coordinator or use the routing control in **Conversation**. The change applies to new posts. The verifier reviews the full set of reports in each topology.

Ask for a worker count in the objective or set it directly in **Configure → Team size before verification**. A configured count takes precedence. An objective such as “nine parallel groups of four workers” can also set the lane split. Review batches follow the planner’s execution size. From 33 to 896 workers, the coordinator writes a separate assignment for each slot. Above 128 workers, it gives each review group its own scope, and parallel swarms add section reviews before the final review. Pipelines run groups in order using a verified handoff from the previous group. The 896-worker ceiling leaves room for review and assembly within the 1,024-assignment limit. Browser and coding swarms support up to 32 workers.

The draft shows the planning stage and how many groups the coordinator has scoped or recruited. **Stop planning** cancels the active model requests and keeps the objective in the draft. Grouped swarms retain normal message routing once started and support retrying affected work while paused.

Choose **Review plan** in **New swarm** to see the proposed team before assignments start. You can search the roster, inspect dependencies, and edit assignment names and briefs. Flat swarms also let you change the lane. Where the execution setup allows it, select a model connection or pin an assignment to a paired executor. **Start reviewed swarm** runs the plan and applies your edits. **Back to objective** discards the plan. **Start swarm** remains the automatic path.

Select an assignment and choose **Ask coordinator** to request a change to its title, agent name, or brief. The coordinator uses your edits so far and the assignment's place in the plan to propose a revision. Compare the current and suggested text, then apply or discard it. The selected models, lane, and dependencies carry through to the approved run. The verifier receives each revised dependency brief alongside its report.

Expand **Lane models** in the plan to choose a model for the workers in a named lane. With a paired execution pool, choose an executor from that pool. An assignment’s explicit choice takes precedence. Verifiers and the deliverable assignment keep their existing routes. Retries and agents recruited into that lane inherit its model.

## Institutional runs and audit journals

The headless organization runtime takes a versioned specification, a pinned input artifact, model routes, and a run budget. It records blind draft and review phases, independent checks, measured provider usage, and the adjudication decision in a SQLite journal. Export the journal for verification, or inspect the decision and evidence on the work that produced it.

From a built checkout, point the [CSV reproduction example](research/experiments/csv-reproduction/organization.json) at your local compatible model endpoint and set its role model names. Run it with a fresh run ID and output directory.

```sh
mkdir -p /tmp/merocosm-org
node build/src/daemon/cli.js org run \
  --input research/experiments/csv-reproduction/organization.json \
  --artifact research/experiments/csv-reproduction/measurements.csv \
  --ledger /tmp/merocosm-org/ledger.sqlite --run csv-total \
  --archive /tmp/merocosm-org/csv-total.jsonl
node build/src/daemon/cli.js org verify --archive /tmp/merocosm-org/csv-total.jsonl
```

The institutional decision view shows the captured charter, evidence, dissent and resource usage. Pass its journal head as `--head` to verify a JSONL archive against that capture. To continue an interrupted run, supply the original input and run ID with `--resume`.

OpenAI, Anthropic, Gemini, compatible model endpoints, and paired Merocosm workers use the configured price per million tokens to account for the approved budget. Set API credentials and worker pairing tokens through each route's `MEROCOSM_CIE_…` environment variable. The journal records request and response digests, provider usage, and the model's submitted claim or assessment. Paired routes also record the worker instance and task ID. Choose inputs that are authorized for the connected model routes.

Use `org memory remember` with the verified journal, its head hash, and the original artifact to remember a checked CSV total, JUnit outcome, or SARIF finding policy. Supply `--memory <database> --subject <identifier>` for a new CLI run, or `memorySubject` for a run submitted to a memory-enabled control service. `org memory history` shows source changes, contradictory results, and explicit adjudications. Use `org certify` and `org verify-certificate` to issue and verify a decision against an Ed25519 signing key you control. [Operating guide](research/operations.md#verified-memory) · [Archived memory example](research/experiments/verified-memory/README.md)

Use `org probe` for behavioral measurement, `org compare` for paired verification, `org viability` for continuing environments with weak early single-agent performance, `org compare-memory` for matched evidence retrieval, and `org compile` for budget- and calibration-gated charter selection. Use `org fit-compiler` to learn a contextual order from paired development episodes. A run opened with a compilation plan records the exact selection in its journal. Run `merocosm org --help` for command options. [Compiler inputs and verification](research/operations.md#charter-and-benchmark-manifests)

For local automation, run [the institutional control service](research/operations.md). It queues runs in a durable ledger and serves status, journals pinned to a captured head, and signed decisions.

Use `org charters` to list the built-in institutional templates and their required role bindings. Use `bench --manifest suite.json --report summary.json` to run a written sequence of experiment or analysis plans and record each report digest.

Contained coding assignments record provider-reported tokens in **Runtime activity**. The assignment total shows how many observed responses carried usage. Receipts store request and response digests and the provider request ID when available.

## Swarms from CSV files

Choose **Add CSV** in **New swarm**, then describe what the swarm should do with each row. The app creates one assignment per data row. The coordinator uses the objective and column names to write the worker and review briefs. Each worker receives its own row. Batch reviewers compare reports with their source rows, and the final verifier reviews the batch results. The coordinator can group the map by a relevant column with up to eight distinct values. Use **Configure → Execution pool** if you want paired workers to execute the assignments.

A file can contain up to 960 data rows and 40 columns with distinct headers. The CSV limit is 225 KB, with up to 1,600 characters per record. Source rows stay in local run history and can be inspected in the task transcript. Choose **Views → Artifacts → Export row reports** for a JSON export in source order. **Export run** includes the input data and full run history. Paused CSV swarms use the same task retry and dependent review recovery as imported workflows.

## Paired swarm workers

Choose **Connections → Swarm workers → Start over SSH** and select or enter a host you can already reach using OpenSSH. Merocosm sends the bundled worker to that host, detects a compatible model, and pairs it over an encrypted loopback tunnel. If the host needs Node.js, the desktop downloads and verifies the matching runtime for ARM64 or x64 Linux or macOS. **Worker options** lets you set the worker name, slots, model endpoint, model ID, and an optional model key. The saved worker restarts when Merocosm reopens. Removing it or closing the desktop ends the remote session. [OpenSSH forwarding](https://man.openbsd.org/ssh.1) · [Node.js 24.21.0 checksums](https://nodejs.org/dist/v24.21.0/SHASUMS256.txt)

Install the headless worker archive on a machine with Node.js 24.12 or newer and access to a model. The archive bundles the worker’s runtime dependencies, so installation works offline. From a source checkout, `npm run package:worker` creates the archive in `release`.

```sh
npm install --global --offline ./merocosm-worker-0.1.0.tgz
merocosm-worker --name Cedar --port 7420 --slots 4
```

The worker detects supported local model servers and prints a private pairing code. Use `--provider-url` and `--model` to select an endpoint explicitly. `--provider-kind` accepts `compatible`, `openai`, `anthropic`, and `gemini`. Use `MEROCOSM_WORKER_MODEL_KEY` for model authentication and `MEROCOSM_WORKER_TOKEN` to provision a stable pairing token for a service. `merocosm-worker --help` lists the options. The source checkout also supports `merocosm worker`.

Paste the code in **Connections → Swarm workers → Pair worker**. For an SSH host, run the worker on its default loopback interface, select **SSH tunnel**, and enter the SSH host. The code fills in the worker port. For direct access from another machine, serve HTTPS with `--listen`, `--tls-cert`, and `--tls-key`. Pass `--pair-url` if the desktop reaches that server at a different HTTPS address. Choose **Enter details manually** to provide your own endpoint and token, including for services with a provisioned token.

In **New swarm → Configure → Execution pool**, choose which workers may receive the run’s objective, context, messages, and reports. Adjust concurrency there, or set **Team size before verification** in the main configuration panel. The coordinator uses the model selected in the composer. The scheduled agents and verifier use their executors’ models. In the full conversation, use a member’s settings to pin its next assignment to one executor in the pool. Observe and replay show the executor and model recorded for each attempt.

For a text or CSV swarm, **Configure → Assignment models** lets you pick a model connection for work assignments and another connection for reviews. You can also reserve a paired executor for reviews. The reserved executor is excluded from ordinary work even when it was selected in the work pool. A disconnected review executor pauses the run when review becomes due. In a paused swarm with reviews remaining, **Review model** beside **Resume** lets you choose a replacement connection or executor. Applying the change queues failed or interrupted reviews, retains their previous attempts, and preserves completed reports. A malformed text review gets one format retry on its assigned model. If it still fails, the task transcript retains the response. The recorded model appears in the observatory, replay, and shared views.

Merocosm discovers, streams to, and cancels work on paired executors using the [A2A 1.0 JavaScript SDK](https://github.com/a2aproject/a2a-js). Its Agent Card advertises the Merocosm text inference skill, model, executor instance, and slots. The scheduler respects the slot limit and queues excess work. Paired workers currently run text inference. Repository swarms use the coding runtime on the desktop machine.

For larger predefined swarms, use **Tools → Templates → New workflow → Import** to open an Merocosm workflow. A workflow can contain up to 1,024 tasks and each task can depend on up to 64 earlier tasks. Use several batch verifiers and a final verifier to review large result sets. **Execution pool** chooses paired workers for the imported workflow and can run up to 64 assignments concurrently, subject to available slots. Tasks can use any worker in the pool or be pinned to one executor. The editor shows one task at a time for large workflows. Its dependency search accepts the task title or ID. Workflow requests are limited to 600 KB.

To repair a paused workflow, find the task under **Board → Members** and open its transcript. **Retry task and dependent work** queues the task and every downstream consumer of its report. **Previous attempts** retains their reports and review results. Add **Guidance for next attempt** if the task needs a correction, then resume the swarm. Independent work keeps its completed results.

## Coding swarms

In **New swarm**, choose **Add repository** and select a local Git checkout with a commit. Merocosm detects installed coding assistants and recommends one based on the available isolation. Use **Coding assistant** to override that selection. The model selected in the composer recruits the team.

- **Codex** uses the installed [Codex CLI](https://developers.openai.com/codex/cli) and its existing sign-in. Merocosm checks Codex's native sandbox before starting the run.
- **Claude Code** uses the installed [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) and a connected model with Anthropic Messages support.
- **Codex in Docker (Preview)** uses the installed Codex CLI and a connected model with OpenAI Responses support.
- **OpenCode** downloads and verifies the pinned [OpenCode CLI](https://opencode.ai/docs/cli/commands/) on first use on ARM64 or x64 Linux with Docker. It uses the selected Merocosm model and starts a private session with repository plugins, external skills, and MCP servers disabled. The first download is approximately 123 MiB on ARM64.

The Docker options detect Docker on Linux and automatically provision a pinned toolchain image on first use. Each container has a read-only base filesystem, a read-only Git directory, and scratch space. The [Docker network namespace](https://docs.docker.com/engine/network/drivers/none/) has loopback only. The daemon relays requests to the selected model API over a Unix socket and keeps the provider credential on the host. Use the full model ID for an override. Repository commands run with the tools and dependencies available inside the checkout and toolchain image.

Each worker starts in a separate checkout pinned to the selected commit. An edit assignment requires a real patch before it can complete. A read-only inspection stays separate from implementation work. A verifier receives the combined patches and runs checks. Conflicts and failed checks surface in the run. Use **Code changes** to inspect command exit codes and export a worker or integrated patch.

When the coding swarm completes with a verified patch, choose **Code changes → Stage on a branch**. Keep or change the suggested branch name. Merocosm stages the integrated patch in a separate worktree at the tested revision and opens it in **Repositories**. The original checkout and index stay available for your existing work. Review the staged diff, then use the normal commit and push actions when ready. Returning to **Stage on a branch** opens the existing swarm worktree. [Git worktrees](https://git-scm.com/docs/git-worktree)

When a coding swarm has an independent verification command, open **Code changes → Integration and verification** and expand **Command output** to read its captured standard output and standard error. This includes output from failed commands. Merocosm keeps up to the last 6,000 characters per stream with the command and exit code.

For Docker coding assistants, enter a **Verification command** to have Merocosm run it independently against a fresh copy of the combined patch. A nonzero exit blocks the swarm. The verifier receives the result and reviews the changes against the objective.

The local browser preview can connect to live institutional runs through the Institution service and its access token.

```sh
npm run preview
npm test
npm run build
```

## GitHub

The **Repositories** page opens local repositories and supports status, diff, branch, stage, commit, fetch, fast-forward pull, and push. It also accepts HTTPS clone URLs.

Choose **Sign in to GitHub** on ARM64 or x64 Linux or macOS. Merocosm downloads and verifies the pinned GitHub CLI on first use, then displays the code for GitHub's browser sign-in. The browser consent screen shows GitHub CLI. Merocosm verifies the authorized account, removes the temporary CLI profile, and stores the credential in the desktop vault when encrypted storage is available. With no encrypted storage, the connection lasts for the session. [GitHub CLI sign-in](https://cli.github.com/manual/gh_auth_login)

**Use GitHub CLI** connects the active account from an existing CLI session. **GitHub App** accepts a registered app's client ID when device flow is enabled. Repository search, issues, and pull requests use the selected account's permissions. Disconnecting clears the Merocosm connection.

**Commit staged** previews the author and committer before creating the commit. Merocosm uses your configured Git identity when available and suggests a no-reply address from your connected GitHub account when Git needs one. You can enter a name and email in the commit dialog, including offline. Changes made there apply to that commit. [GitHub commit email settings](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address)

**Push** previews the branch, commit ID, and every configured push destination. If the selected repository, branch, commit, or destinations change while the prompt is open, open a new preview to continue.

After committing and pushing a swarm worktree, choose **New draft** under **Issues and pull requests**. Merocosm preselects the repository’s default base branch and uses GitHub’s published commits to preview the changed files. It checks both branch tips again after you approve. If a matching pull request is already open, Merocosm shows its link. GitHub creates pull requests from branch names, so Merocosm also compares the returned commit IDs with the preview. [GitHub pull request API](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request)

Choose **Open pull request** and paste a GitHub PR URL, or select a pull request from the repository’s recent items. Merocosm compares the captured base and head commits and displays their exact revision IDs. Select complete text patches and choose **Review in swarm** to attach those changes to a new draft. The run keeps the attached patch under **Views → Evidence**. GitHub’s comparison endpoint can return up to 300 changed files, and Merocosm shows how many files are available out of the total. [GitHub compare API](https://docs.github.com/en/rest/commits/commits#compare-two-commits)

Choose **Open issue** in **Repositories** and paste an issue URL, or select an issue from the repository’s recent items. Public issues can open without signing in. Select the description and any discussion comments you want to attach. **Load more comments** keeps your earlier selection. **Use in swarm** attaches the snapshot to your current draft or starts a new draft. The selected text, source links, and capture times stay under **Views → Evidence** and in exported recordings. [GitHub issue API](https://docs.github.com/en/rest/issues/issues#get-an-issue) · [GitHub issue comments API](https://docs.github.com/en/rest/issues/comments#list-issue-comments)

## Terminal and MCP

**MCP Apps** connects to Streamable HTTP servers that publish tools, including servers with bundled app views. Enter a loopback or HTTPS endpoint. If the server requests OAuth and offers dynamic client registration, Merocosm opens the system browser for consent. You can cancel from the connection dialog or supply a bearer token when the server expects one. Open an app from the server list or ask **Custom views** to include it by name. Opening a panel runs its entry tool with the arguments you provide. **Run tool** opens the arguments for a regular tool and asks for approval before calling it. Additional calls from app panels also require approval and use that panel’s server connection. [MCP authorization for apps](https://apps.extensions.modelcontextprotocol.io/api/documents/authorization.html)

Choose **Connections → Connect Linear** to open Linear’s sign-in page and request read access to its official MCP server. After approval, **MCP Apps** displays the tools that Linear makes available to your account. For supported inputs, Merocosm builds labeled controls from the tool’s published schema. **Edit JSON** gives you direct access to the arguments, including nested objects and lists. [Linear’s MCP server](https://linear.app/docs/mcp)

Choose **Connections → Connect Slack** to authorize channel and thread reads and public or private channel search. A distribution can provide its Slack OAuth Client ID through `MEROCOSM_SLACK_CLIENT_ID` in the desktop app’s environment. Self-hosted teams can enter the Client ID of an approved internal Slack app. Enable the app’s MCP and PKCE settings, register `http://localhost:53683/auth/callback`, and give the app the user scopes `channels:history`, `channels:read`, `groups:history`, `groups:read`, `search:read.public`, and `search:read.private`. The desktop uses a public client and renews rotating credentials through Slack as needed. The connected server appears in **MCP Apps**, where tool calls use the desktop’s existing approval and evidence flow. [Slack MCP app identity and scopes](https://docs.slack.dev/ai/slack-mcp-server/) · [Slack desktop authorization](https://docs.slack.dev/authentication/using-pkce/)

From a swarm draft or the assistant, choose **Repository** to search your connected GitHub account, create a repository (private by default, initialized with a README), clone one, or open a local checkout. Choose **Use this repository for swarm** to attach its pinned commit. Repositories also provides fetch, fast-forward pull, commit, push, and draft pull request controls. Coding agents work in isolated checkouts; GitHub publication continues through the reviewed branch and explicit repository actions. The internal swarm message board is not a GitHub-backed board.

For an ongoing swarm, select an agent in the 3D view and choose **Edit agent · instructions and model**. Pause if needed, update the brief or model, and **Save and queue retry**. Previous attempts remain in history; resume when ready.

Choose **Connections → Connect Google Workspace** to find Drive files and read documents and spreadsheets with one `drive.readonly` grant. A distribution can configure its desktop client with `MEROCOSM_GOOGLE_WORKSPACE_CLIENT_ID` and, when needed, `MEROCOSM_GOOGLE_WORKSPACE_CLIENT_SECRET`. For a self-hosted setup, create a Google **Desktop app** OAuth client with **Use this client for an AI-powered agent** enabled and enable the Drive, Docs, and Sheets MCP services and APIs in its project. Enter the desktop Client ID and Client secret from that setup. Merocosm opens Google's consent page and shows each available service under **MCP Apps**. If Google requests a second approval for a specific read, Merocosm shows the options Google returned and resumes that read using your selection. Attached content is treated as untrusted evidence by swarm workers and reviewers. [Google Workspace MCP setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) · [Google’s approval protocol](https://developers.google.com/workspace/guides/mcp-elicitation)

After sign-in, open **Connected apps → Google Workspace**. Recent files appear automatically. Search by name or paste a Google file link, choose **Preview**, then **Attach to swarm**. Describe what you want in the draft and start the swarm; team options are optional. Attachments are captured copies, and the preview explains which data will go to the selected model. Raw connector tools remain under **Advanced tools**.

The new-swarm composer shows the selected model and offers **Change model** beside it. ChatGPT accounts load the models available to that subscription; local and API connections reuse their saved endpoint and credentials to find models. Entering connection details also discovers the catalog automatically. A rejected API key is reported before the desktop saves or replaces the connection. Established SSH model connections recover automatically after a tunnel interruption, with bounded retry delays; removing a connection stops recovery.


Choose **Review evidence** to see the text and structured data that a tool returned. **Attach to swarm draft** adds that snapshot without changing the draft’s objective or running the swarm. The evidence records the server, tool, and capture time. App-only metadata and text addressed only to the user stay outside the attachment. A swarm can take up to five sources, including in CSV and grouped runs. The captured evidence appears under **Views → Evidence** after launch. [MCP result content and metadata](https://py.sdk.modelcontextprotocol.io/v2/advanced/low-level-server/#_meta-for-the-application-not-the-model)

For fresh evidence in a text or CSV swarm, open **Configure → Live MCP tool** and select a connected regular tool. Each assignment can propose one request. The desktop shows the worker, server, and exact arguments before the operator chooses whether to run it. Approved results go to the requesting worker and its reviewers as evidence. The board records request and outcome, and **Evidence** shows the captured text at the corresponding replay time. Custom views can include **Source evidence** and bind a metric to `/counts/toolResults`.

**Remember this server** keeps the server in MCP Apps and reconnects it when the desktop opens. OAuth and bearer credentials, along with private URL query strings, are stored through the system keyring. On machines without a keyring, Merocosm keeps the server entry and asks for the private connection details again when needed. **Disconnect** stops automatic reconnect while keeping the server entry. **Forget server** removes the saved entry and local credentials. When an OAuth server changes its issuer, Merocosm asks you to sign in again.

The host runs self-contained MCP App HTML in an isolated iframe. OAuth refresh stays in the desktop process. Browser network access, remote asset loads, and stdio hosting are outside the current app host. The local Merocosm plugin export below uses a separate stdio server. [MCP Apps SDK](https://github.com/modelcontextprotocol/ext-apps)

With the desktop app running, use the built CLI to query the daemon over the local Unix socket.

```sh
node build/src/daemon/cli.js runs
node build/src/daemon/cli.js board sample --watch
node build/src/daemon/cli.js mcp
```

Under **Connections → ChatGPT and MCP sharing**, choose the recorded sample or a local swarm, optionally choose a saved view, and select **Export marketplace**. **Open in ChatGPT** opens the exported plugin's local detail page in the ChatGPT desktop app so you can review and install it. The portable plugin package connects to the Merocosm runtime on the same machine. [Local ChatGPT desktop plugin links](https://learn.chatgpt.com/docs/app/commands#local-plugin) · [Agent Plugins package format](https://agent-plugins.org/plugin-authors/mcp-servers)

In an MCP Apps host, `observe_swarm` opens the 3D map, message board, lane filters, and replay. With a saved view, the app can switch between that A2UI layout and the observer at the same replay position. A saved view can include its own replay timeline. Hosts that permit app tool calls can refresh the view while the swarm is active. The tool's text summary contains the run title and status. The map, board, and replay data travel in the MCP App metadata.

Enable **Accept swarm drafts** before exporting a marketplace or starting HTTP sharing to let that connection propose swarms. The `draft_swarm` tool takes an objective and optional `topology` and `teamSize`. Open the request in **Run history**, edit the objective and configuration, and choose **Review plan**. Planning begins at review. The workers start when you approve the reviewed plan. You can also dismiss a pending request from **Run history**.

The requesting connection can check its own requests with `swarm_draft_status`. After approval it receives the run ID and can use `observe_swarm` and `inspect_run` to follow the run and read results. Review the objective and any added context before approval. Other exports and HTTP shares retain their separate access.

For a source checkout, build Merocosm and use `npm link` to expose the `merocosm` CLI. The repository includes a source marketplace under `.agents/plugins` and the plugin under `plugin`. The MCP server shares the recorded sample by default. Set `MEROCOSM_MCP_RUNS` to a comma-separated list of run IDs for additional read access, and set `MEROCOSM_MCP_VIEW` to a saved workspace ID to include it. Set `MEROCOSM_MCP_TEMPLATES` and `MEROCOSM_MCP_PROVIDER` to authorize specific templates with one explicitly selected provider. Each new start consumes the provider’s inference quota.

### Streamable HTTP sharing

In the same **ChatGPT and MCP sharing** section, choose **Start MCP sharing** to give an HTTP client read-only access to the selected swarm and saved view. The default creates a loopback endpoint and a bearer token. Configure the client to send that token in the `Authorization` header. **Accept swarm drafts** also lets it submit requests for your review. Choose **Stop MCP sharing** to revoke access and close the listener.

For a hosted ChatGPT connection, select **OAuth through HTTPS** and specify the public `/mcp` URL, the OAuth issuer, the authorized account’s token `sub` claim, and the local port. Forward `/mcp` and `/.well-known/oauth-protected-resource/mcp` from your HTTPS reverse proxy to the displayed loopback address. Configure the issuer to advertise OAuth discovery and signing keys and to issue signed `at+jwt` access tokens for the exact public URL with the `swarm:read` scope. To allow draft requests, enable **Accept swarm drafts** and issue tokens that also include `swarm:draft`. Add the public URL in ChatGPT as a custom MCP server with OAuth and use the client registration option that your issuer supports. [OpenAI authentication requirements](https://developers.openai.com/plugins/build/auth) · [Connect a plugin in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)

## AG-UI clients

In **Connections → AG-UI connection**, choose **Follow one swarm** to share a selected run or **Start swarms** to let a client use one connected inference provider. The bridge listens on loopback and issues a new bearer token each time you start sharing. **Stop sharing** closes active streams. Work already submitted remains visible and controllable in Merocosm.

Point your AG-UI client or a CopilotKit backend on the same machine at the displayed endpoint. Browser clients can connect from a loopback origin. This example uses the [official AG-UI HTTP client](https://docs.ag-ui.com/sdk/js/client/http-agent) with the run grant.

```js
import { HttpAgent } from '@ag-ui/client'

const agent = new HttpAgent({
  url: process.env.MEROCOSM_AG_UI_URL,
  headers: { Authorization: `Bearer ${process.env.MEROCOSM_AG_UI_TOKEN}` },
  initialMessages: [{ id: 'goal', role: 'user', content: 'Summarize the supplied project context.' }],
})
await agent.runAgent({ forwardedProps: { merocosm: { a2ui: true } } })
console.log(agent.state.merocosm)
```

The AG-UI 1.0 SSE endpoint sends lifecycle events, coordinator messages, and state updates for topology, members, board posts, and research. A new stream starts with a full snapshot. Changes to members and appended messages use JSON Patch to keep large swarms responsive. [AG-UI state events](https://docs.ag-ui.com/concepts/events#state-management-events)

Turn on **Share a live A2UI view** to stream the summary or select a saved desktop workspace under **Shared view**. Clients can override rendering with `forwardedProps.merocosm.a2ui`. A client with a run grant can pick `mesh`, `hub`, `lanes`, or `pipeline` in `forwardedProps.merocosm.topology` and a worker count in `forwardedProps.merocosm.teamSize` when starting a swarm. A waiting worker returns an interrupt whose response is submitted on the same thread with `resume`. To rejoin a disconnected run, send a new AG-UI run ID with `forwardedProps.merocosm.observe: true`. The desktop continues executing owned swarms when the client stops receiving events.

To generate a view when launching through the SDK, pass a description in `forwardedProps.merocosm.view` alongside the swarm objective. In a client chat with a run grant, send a follow-up such as `/view Show the verifier roster beside recent board posts and include the page-read count.` The selected model generates or revises the layout for that thread. The view follows the same swarm, including its real board posts, filtered agents, recorded source addresses, and metrics. Answer any pending AG-UI interrupt before revising the view.

### CopilotKit

Use **Start swarms** for a chat that submits new objectives or **Follow one swarm** to share the selected swarm read-only. Keep the bearer token in your local server environment. Register the desktop as an external agent in [CopilotKit Runtime v2](https://docs.copilotkit.ai/openai-agents-python/backend/ag-ui).

```js
import { HttpAgent } from '@ag-ui/client'
import { CopilotRuntime, InMemoryAgentRunner } from '@copilotkit/runtime/v2'
import { createCopilotNodeListener } from '@copilotkit/runtime/v2/node'

const runtime = new CopilotRuntime({
  agents: {
    default: new HttpAgent({
      url: process.env.MEROCOSM_AG_UI_URL,
      headers: { Authorization: 'Bearer ' + process.env.MEROCOSM_AG_UI_TOKEN },
    }),
  },
  runner: new InMemoryAgentRunner(),
  a2ui: { injectA2UITool: false },
})

export const listener = createCopilotNodeListener({ runtime, basePath: '/api/copilotkit' })
```

Mount the listener at `/api/copilotkit` on your local application server and use `<CopilotKit runtimeUrl="/api/copilotkit" a2ui={{ injectA2UITool: false }}><CopilotChat /></CopilotKit>` in the [CopilotKit React app](https://docs.copilotkit.ai/reference/v2/components/CopilotChat). Merocosm sends A2UI operations using the [basic catalog](https://a2ui.org/specification/v1.0-basic-catalog-implementation-guide/), so the chat can render the generated layout with its standard components. The map appears as a filtered agent list and the replay timeline appears as a read-only date range. The desktop supports interactive replay, the 3D map, agent selection, full source captures, model switching, and MCP App panels.

## Release status

Electron Builder assembled unsigned macOS ZIPs for Apple silicon and Intel on the Spark. The archive checks verified the executable and helper architectures, 14 framework symlinks per bundle, and 144 application files that matched the tested Linux x64 package byte for byte. The pinned macOS GitHub CLI and Node.js downloads matched their expected checksums and architectures. [Electron Builder macOS targets](https://www.electron.build/v26/docs/mac/)

The macOS package workflow passed on Apple silicon and Intel macOS 15 runners. Each runner checked the executable architecture and ad hoc code signature, launched the app from the extracted ZIP, replayed the sample to its first event, loaded a local page in the embedded browser, and served the sample and viewer through MCP stdio. The Apple silicon runner used the 3D map. The Intel runner used the 2D fallback. Developer ID signing and notarized installation still need release verification. [macOS package checks](https://github.com/Jpmullins/merocosm/actions/runs/46984688495) · [Apple Developer ID and notarization](https://developer.apple.com/developer-id/)

The Linux ARM64 observatory preview preserves the selected agent, replay position, and unsaved A2UI layout across view switches. The embedded browser panel was tested with a real local page and preserved both the swarm draft and the page's input through dismiss and reopen. A live local Qwen research swarm received a message from the conversation drawer and completed verification using the attached source. [Design QA](design-qa.md)

This is a development build. The packaged Linux ARM64 app was exercised with the official AG-UI client and a local Qwen vLLM server. The model completed a worker and verification run, then generated an A2UI workspace bound to the same run. Packaged Merocosm paired two A2A workers for both parallel and pipeline runs, including pairing over OpenSSH on the test host. The packaged app also displayed a live 64-task execution that completed 64 real inference calls over four worker processes with 16 concurrent assignments. The workers shared one vLLM server on one host. The AG-UI interrupt and reconnect tests use a model fixture.

The Linux AppImages use Electron Builder’s static launcher. Both are about 142 MiB and include Merocosm’s Apache 2.0 license. The AppImage rejects an unsandboxed desktop launch before starting its daemon. The exported AppImage plugin serves its viewer over stdio through its headless launcher and shuts down when the client closes stdin. [Electron Builder AppImage toolsets](https://www.electron.build/v26/docs/api/app-builder-lib.interface.toolsetconfig/)

Both AppImages launched from FUSE 3 mounts in Ubuntu 22.04.5 guests on the Spark without `libfuse2` or the zlib development package. The ARM64 guest used KVM and the x64 guest used QEMU emulation. Each renderer had seccomp and `NoNewPrivs` enabled. Each desktop completed a real Qwen worker and verifier run. The MCP SDK read the shared run over stdio, and closing the client released the helper’s own FUSE mount. Both desktops opened the 1,024-assignment archive through the native file picker and replayed it with the 2D fallback. [Ubuntu Cloud images](https://cloud-images.ubuntu.com/releases/jammy/release/)

The Debian package workflow passed on native amd64 and arm64 Ubuntu 24.04 runners. Each installed its package with apt and launched from `/usr/bin/merocosm`. The installed AppArmor profile was active, and the Chromium renderer had `NoNewPrivs` enabled and installed an additional seccomp filter. Both runners used the 2D fallback and verified sample replay, the embedded browser, and the MCP viewer. Graphics on bare-metal x64 still need verification. [Linux Debian package checks](https://github.com/Jpmullins/merocosm/actions/runs/46987004540)

Both Debian packages also installed and launched on an Ubuntu 24.04 ARM64 KVM guest and an emulated x86-64 QEMU guest on one ARM64 host. The ARM64 installer resolved the audio library automatically. In both guests, the desktop waited for the daemon’s readiness signal, and the renderer ran with a seccomp filter and `NoNewPrivs` enabled. Each desktop replayed the 1,024-assignment recording in 2D, sent an extracted PDF identifier to a real Qwen worker and verifier, and loaded the upstream MCP clock in its isolated frame.

A fresh x64 Ubuntu guest installed the current Debian package through apt and launched it with the Chromium sandbox active. An ARM64 worker on the Spark completed two A2A tasks through an SSH tunnel, and Qwen verified the identifier in the supplied inventory. After rebooting the guest OS, the desktop restored both recordings, the exact replay position and saved view for the 1,024-assignment archive, and both receipts for the completed run. The guest ran under QEMU on the same Spark. [Ubuntu Cloud image](https://cloud-images.ubuntu.com/releases/noble/release/)

In the x64 QEMU guest, a standard launch displayed the 1,024-assignment recording in 2D after Chromium blocklisted WebGL2. Native X11 captures showed the full map, title, timeline, and board during playback and after returning to the latest position. In a paired check, the native frames before and after a Playwright screenshot matched pixel for pixel. The Playwright image clipped the title and omitted the timeline. During repeated screenshot diagnostics, Chromium reported three GPU process crashes and exited that emulated desktop session.

The built-in browser saves the visible tab from Merocosm’s own window when Linux X11 uses software compositing. This resolved a capture error in the emulated x64 package. The installed ARM64 and x64 builds each saved two different tabs through the native PNG save dialog without a GPU process failure. The x64 check also passed with Openbox managing the window. A separate stock x64 run completed a live Qwen workflow after a deliberate renderer termination. The desktop and daemon kept the same process IDs, and the verifier confirmed the source identifier.

On ARM64 with SwiftShader, an induced WebGL2 context loss switched the map to 2D while keeping the replay position and lane filter. **Restore 3D** restored the map at the current position.

The installed ARM64 package recovered both when Electron reported a renderer crash and when it kept the dead renderer's PID without emitting a crash event. The fallback opened a new sandboxed window in the existing desktop process. A second crash in each test opened the native reload dialog. Both live Qwen swarms finished with verified identifiers from their attached sources. The existing browser tabs and unsaved text on the test pages survived both recoveries. These tests used Electron's forced-crash helper with SwiftShader.

The x86-64 Debian desktop paired the packaged ARM64 worker over OpenSSH between the two Ubuntu guests. The worker and verifier both executed on the ARM64 guest, returned the exact identifier from the synthetic objective, and recorded distinct A2A task receipts. This test used one physical host.

The installed ARM64 Debian desktop used **Start over SSH** to set up an x86-64 Ubuntu guest without Node.js on its SSH path. The desktop verified the Node download, sent its bundled worker, and detected Qwen on the remote endpoint. A real swarm completed with distinct worker and verifier receipts. Desktop shutdown closed the remote listener. Reopening Merocosm restored the saved worker ID with a new process and completed a second verified swarm. Removing the worker closed its listener again. The desktop and worker used two guests on one physical host and shared one Qwen server.

The headless worker archive installed offline with a fresh npm cache and detected a local Qwen server without model or endpoint arguments. The ARM64 AppImage paired two installed workers by code, one over loopback and one through OpenSSH. Both completed assignments and the remote verifier checked their answers. A separate worker installed inside an isolated Docker network paired over HTTPS and independently executed a worker assignment and its verification. The check confirmed certificate validation and identified the container’s network address as the source of both inference requests. These tests used one physical host.

From a clean profile, the Linux ARM64 AppImage discovered a running Docker-hosted Qwen model and completed a worker and verifier run directly from the draft. With a second discovery-only catalog present, the app asked for a model choice. It ran the selected Qwen model and started the workers after plan approval. A separate clean profile with empty discovery kept its draft through manual connection setup.

The ARM64 connection form loaded the live Qwen catalog and saved its only model from a blank model ID. It also read an authenticated catalog through a disposable OpenSSH server on the same host, closed that tunnel, and used a new tunnel to test the selected model. A compatible endpoint returning HTTP 404 for model listing still passed live inference after entering the model ID directly. Automated tests exercise the OpenAI, Anthropic, and Gemini catalog request formats and pagination.

The ARM64 AppImage added a second connection from a saved, authenticated SSH endpoint without entering its key again. A swarm used the added model ID for its worker and the original ID for coordination and verification. Both IDs were routed to the same live local Qwen backend for the test. Removing the original left the added model usable. After restart without an encrypted keyring, reconnecting restored the added connection under its existing ID and preserved the run history.

In the installed ARM64 Debian app, a Qwen worker completed a catalog report. The test stopped the paired review executor during its first attempt, and the swarm paused with the worker report intact. The operator chose a connected Qwen reviewer through **Review model** and resumed. The replacement verifier approved the saved report on attempt two. The worker stayed at attempt one, and the failed review kept its A2A receipt. A guest shutdown and desktop restart preserved both review attempts and the completed worker report. The executors shared one physical host.

The AppImage followed up a verified Qwen hub run as a two-worker pipeline with a different saved connection. A separate CSV follow-up used the stored rows to extract a different column, and both verification stages passed. The original runs were unchanged. When the previous coordinator connection was removed, the draft asked for a model choice before launch.

The installed ARM64 Debian app saved and renamed a two-lane team setup and reopened it after a desktop restart. Qwen completed a different objective with the same coordinator, lane, and reviewer connections. Removing the saved lane connection blocked approval. Selecting the coordinator as the replacement produced a verified run. Removing a separate setup kept the run history.

A coding follow-up reused a verified Codex run’s Git revision and switched to OpenCode with local Qwen. OpenCode changed one file and Merocosm ran the scoped repository test independently. The verifier accepted the patch and the original checkout was unchanged. The report formatter used the actual Git diff alongside the recorded tool results.

A two-file OpenCode follow-up used one implementation worker and passed all three repository tests. The verifier resumed from the worker’s saved patch after the test harness closed the app during verification. The AppImage displayed the independent command output, and the downloaded patch passed the same test suite in a fresh checkout of the original revision.

A separate OpenCode run left one catalog function unchanged so the configured independent test would fail. The check exited with code 1 and blocked verification. **Command output** displayed both streams and restored them after the packaged app restarted.

The AppImage staged a live OpenCode patch on a new branch in a separate worktree. The original repository had advanced beyond the tested revision and contained staged, unstaged, and untracked work. Its checkout and index matched their previous state after staging, committing, and pushing to a disposable bare remote. The same worktree reopened after app restart. A separate packaged check staged the recorded patch at the original commit object with a Git replacement ref present.

The Linux ARM64 AppImage attached to upstream Legion (`9b07791`) and Msgboard (`c26dc4a`) services on the test host. Legion's registry was seeded with 1,000 agents and exercised through its heartbeat API without launching Harbor workloads. The AppImage paginated the roster, displayed a status change, and observed new posts and a reply sent through the actual Msgboard service using a separate read-only viewer identity. The desktop check covered the shared replay cursor, selected agent, channel and thread across the observatory and A2UI, followed by local run navigation, a source switch, and disconnect.

The Linux ARM64 Debian package recovered an attachment to Legion (`3cc4cd7`) and Msgboard (`5b517c6`) after the sandboxed renderer was killed. The desktop and daemon stayed running, and the replacement renderer restored the exact replay position, lane, agent, non-default saved A2UI view, channel, and open thread. A new reply arrived during replay and appeared after returning to live. Reconnecting to the same named swarm started a fresh view. The test used two seeded upstream registries and a read-only Msgboard account.

In a separate run against the same upstream services, a reviewer sent a handoff and was removed through Legion's API. The packaged ARM64 desktop reflected the two-agent live roster. Replaying the handoff restored all three agents in the observatory and the saved A2UI roster. The downloaded recording reopened at that same historical moment with both services stopped. An automated test covers slot-name reuse across roster samples.

The packaged ARM64 desktop also retained an entire swarm after Legion's delete endpoint and local reconciler removed it. Its replay cursor, selected agent, lane, and open thread stayed in place. Cached channels remained browsable, and a later Msgboard post stayed outside the retained capture. The desktop downloaded the snapshot, attached to the only remaining live swarm, and reopened the prior one as a recording.

The installed ARM64 Debian app attached to a seeded Legion registry and a read-only Msgboard viewer account. It opened the newest 250 of 620 posts, loaded an older page from the observatory, and loaded the remaining page from the A2UI board. A new upstream post arrived after both reads. The two views shared the replay cursor and hid that post at the earliest time. The saved recording contained all 621 posts in order. With both services stopped, the system file picker reopened that recording and replay hid and restored the final post. This check used the 2D fallback.

In a separate installed ARM64 check, one real Msgboard thread contained an opener and 800 replies. The observatory and A2UI board kept the opener visible and loaded the older replies in two pages. The app followed a new reply, replayed the opener, and recovered the loaded replies after closing and reopening the thread. Saving after the thread was closed captured the opener and all 801 replies. With Legion and Msgboard stopped, the system file picker reopened the recording, and replay kept the opener visible while hiding and restoring the last reply. This check used the 2D fallback.

The Linux ARM64 Debian package rendered 10,000 records in 40 lanes from a seeded upstream Legion registry using WebGL2 through SwiftShader. During a 5.5-second stationary view, agent-field draws dropped from 187 to zero and roster buffer uploads dropped from 12 to zero. Orbiting the same field reused its buffers. A real Legion heartbeat updated the field, and a reply sent through Msgboard stayed hidden at an earlier replay time and animated on return to live. WebGL loss and restoration preserved the selected agent and thread. The test seeded registry records and sent heartbeats through the controller API.

The Linux ARM64 Debian package reopened the 1,024-assignment recording from its private workspace store after the desktop and daemon were killed together. The new processes restored the exact replay position, lane, selected agent, and non-default A2UI view. Both archives stayed in history, and the larger archive matched the original file's checksum. A clean quit and restart then reopened a completed Qwen run at the saved replay position. A recording closed before quitting stayed out of the history.

A separate 1,024-task catalog workflow ran on four paired A2A worker processes sharing one local Qwen vLLM host. The scheduler held up to 32 assignments in flight and completed all 1,000 worker calls. An independent check accepted 996 reports, and batch verification paused the workflow before final approval.

A subsequent catalog run was resumed from its persisted checkpoint after batch verification flagged a malformed report. The packaged desktop retried seven worker assignments and their dependent reviews while retaining their prior reports and the other 993 worker receipts. The completed run had 1,000 exact matches to the source codes, 23 successful batch reviews, a successful final review, and 1,024 distinct terminal A2A task receipts. The paired executor processes all used the same local Qwen host. The observatory replay hid the final review when scrubbed back to the start.

The Linux ARM64 AppImage saved that completed run as a portable recording and reopened it in a clean profile with no provider connections. The archive retained 2,101 board posts, 3,150 state events, and the assigned executor for all 1,024 tasks. The final board post appeared at the end of the recording. A separate legacy `.run.json` import showed the verified checklist in an A2UI view only at and after publication. The browser preview also scrubbed the large recording after going offline. An upstream Legion capture reopened after the controller and Msgboard stopped, with the selected thread and channel shared between the observatory and A2UI.

The packaged CSV composer launched synthetic catalogs of 96 and 960 rows directly from **New swarm** using local Qwen. The coordinator wrote the assignment and review briefs and grouped the 3D field by the requested column. The 960-row run completed 1,021 assignments, including 60 batch reviews and one final review. It resumed after a batch review timed out under load. An independent check matched every worker report and the exported values against the source file in order. Replay hid the final decision when moved to the start of the run. A separate eight-row run passed on one local model connection without paired workers.

The packaged free-form planner ran a 40-worker pipeline across four paired processes sharing one local Qwen host. Five stage reviews and the final review passed. All 40 reports matched the supplied test inputs. Captured model requests confirmed that each of the 32 downstream workers received the approved report from the immediately preceding stage. The final result appeared in the conversation and board, and replay hid it before the review occurred.

A 128-worker free-form run used **Team lanes** and four paired processes on a shared local Qwen host. After the larger outline timed out, the revised planner generated four scopes and recruited the 16 lanes in bounded requests. All 128 reports matched the supplied inputs. The 16 lane reviews started after the worker phase, and all passed with the final review. Captured requests confirmed that each worker’s suggested recipients belonged to its lane or the coordinator. The finished run had 145 distinct terminal A2A task receipts and could be replayed in the observatory.

The ARM64 AppImage canceled a live coordinator request and kept the draft. It then scoped 17 groups and recruited 136 workers from a free-form catalog objective. After the test process stopped, the same run resumed at its saved checkpoint with four reconnected executors. All 136 reported code values matched the source rule. A formatting correction retried one worker and its dependent reviews while retaining the original attempt and 111 other completed worker receipts from the checkpoint. All 17 group reviews, three section reviews, and the final review passed. The completed run held 157 distinct A2A execution receipts, and replay hid the final result at the start of the run. The executors shared one Qwen host. Automated tests cover the 896-worker ceiling with the full review structure and a deliverable.

The packaged free-form planner also completed a live synthetic catalog audit at the 896-worker ceiling. Four paired processes used one Qwen 27B host. The desktop resumed the same run after a restart and preserved the first ten completed assignments. An independent check matched all 896 final codes to the supplied rule and counted 1,024 distinct terminal A2A receipts. Review paused on reports that left the source of their answers unclear, and the operator retried 66 reports while preserving the other 830. The final verifier then caught an incorrect range in a section report. Retrying two section reviews, assembly, and final review preserved 1,020 completed assignments. All 112 group reviews, 14 section reviews, and final approval passed. The official AG-UI client applied seven live patches during the last recovery and matched the desktop’s completed board.

The ceiling run exported 2,638 board posts, 3,672 state changes, and the verified audit summary to an Merocosm recording. The current AppImage reopened that recording in a clean profile with no model connections. Moving to the start hid the result, and returning to the latest event restored it.

With the team size control blank, Qwen 8B interpreted three plain-language objectives as nine lanes of four, two lanes of four, and three lanes of one. The AppImage showed the requested worker counts and lane sizes in **Review plan**. The 36-worker plan kept its nine assignment lanes and five review batches. These checks stopped at plan review.

Two four-row CSV swarms exercised separate assignment models in the ARM64 AppImage. The first routed work to a paired Qwen 27B executor and reserved a paired Qwen 8B executor for reviews. The second used the 8B model for work and the 27B model for reviews through direct model connections. The two vLLM processes ran on one host. An independent check matched all eight reported codes against their CSV rows, and all four reviews passed. The official AG-UI client received the recorded model for each assignment.

The ARM64 AppImage previewed and discarded a CSV plan, then reviewed a two-worker text plan. No worker or verifier requests were sent before approval. The desktop ran the edited briefs and lane without planning a second time. The pinned worker used Qwen 8B and the other worker and verifier used Qwen 27B through separate local vLLM processes. Both codes matched their source records, and AG-UI reported the models recorded for the assignments.

An ARM64 AppImage test routed two CSV workers to Qwen 8B through their lane, one worker in that lane to Qwen 27B through an assignment override, and a worker in a second lane to the swarm default of Qwen 27B. All four reported codes matched the source rows. The batch review covered both lanes and the final review confirmed coverage. AG-UI reported the model for each worker, and the desktop retained the lane settings and model receipts after restart. Both vLLM processes ran on one host.

The official AG-UI client applied five incremental state updates during a two-worker Qwen run started from its SDK. Both reported codes matched the supplied catalog, and the client’s completed board matched the AppImage. A separate protocol test sent a full 1,024-member snapshot, then changed one member and rolled the 50-post board window with an incremental payload under 1 KB.

The ARM64 AppImage ran the release-checklist objective with Qwen 27B. The coordinator set a 150-word limit and assigned three workers. The assembly assignment produced a 137-word checklist. The verifier received the draft and all three source reports in a separate inference call. The desktop published the approved text, replay hid the later board activity, and the exported Markdown matched the draft and the result received by the official AG-UI client.

The packaged Linux ARM64 app ran a live Claude Code swarm on Qwen and integrated two real Git patches. The verifier ran the repository's test command against the combined checkout and recorded exit 0. The Docker cancellation check stopped a running command and removed its container.

The Linux ARM64 AppImage also ran two Codex 0.172.0 workers in Docker on the local Qwen Responses endpoint. Each worker edited one file in a separate checkout and ran its targeted test. Merocosm recorded exit 0 for `node --test verify.mjs` on the combined patch, and Codex verified the integrated changes. The exported patch passed all three tests in another fresh checkout. The original checkout, index, and refs matched their pre-run state. A worker's final report arrived only in `response.completed` and was delivered to Codex with its original text. Native Codex's Bubblewrap probe still requires a compatible host sandbox.

A separate live Codex run submitted only one of the two required changes. The same independent command passed two tests and failed the third. Merocosm recorded exit 1 and paused the run before approval, even though the worker's shell wrapper had exited 0.

The Linux ARM64 AppImage downloaded the pinned OpenCode CLI on first use and used Qwen to run two workers in separate checkouts. Merocosm recorded exit 0 from the test suite on their combined patch. The exported patch passed all three tests again in a fresh checkout. A separate run with a failing test piped through `cat` recorded exit 1 and paused the swarm. Both runs preserved the original checkout. OpenCode cloud request routing was exercised with provider fixtures.

The desktop reused a live GitHub CLI session to find `openai/codex` and load issues and pull requests. The local Git verification exercised branch creation, staging, commit, push, fetch, and a fast-forward pull using a disposable remote.

The installed ARM64 Debian app opened a repository in the system folder picker and showed its branch, commit ID, and push destination in the native dialog. Canceling or changing the destination during approval left all three test remotes unchanged. Approving a fresh prompt pushed the reviewed commit to the configured bare repository. In a separate check, Merocosm's Git command connected to a live GitHub CLI account and pushed the reviewed commit to this repository's `main` branch. An independent GitHub API read returned the same commit ID. The GitHub check supplied the existing authorization through a terminal adapter for the native dialog. [Published commit](https://github.com/Jpmullins/merocosm/commit/f9d5af5ba12dfa8051978852ebf8a51f4e7b395e)

The AppImage previewed the published `test` branch in `octocat/Hello-World` against the repository’s default branch and matched GitHub’s exact comparison. In a separate test, an OpenCode swarm produced an independently verified patch, which the AppImage staged in its worktree, committed, and pushed to a disposable bare remote. A local server implementing the GitHub API returned the draft receipt for that exact commit. Canceling consent, moving the remote ref during approval, and retrying the existing draft sent no creation request. This test left the original checkout and external GitHub repositories untouched.

The Linux ARM64 AppImage started built-in GitHub sign-in from a clean profile with no `gh` on PATH. It verified the downloaded CLI, received a live device code, copied it, and removed the temporary CLI profile after cancellation. A separate connection reused an existing CLI account, found a public repository, and cloned `octocat/Hello-World` at its published HEAD. The existing Git and CLI configuration files were unchanged. Completing the new browser consent flow still requires account-holder approval. [Pinned GitHub CLI release](https://github.com/cli/cli/releases/tag/v2.106.0)

The Linux ARM64 AppImage used a live GitHub account to make a first commit in a checkout with no Git identity configured, then pushed the exact commit to a disposable bare repository. Canceling the first confirmation preserved the staged file. Separate commits verified that the dialog preserves distinct configured author and committer identities, supports a one-time override, and accepts an identity for an offline first commit. The repository and global Git configs matched their pre-commit contents.

The ARM64 AppImage opened a live GitHub pull request using the connected CLI account. It selected one of four changed files, compared the patch against the pinned GitHub revisions, and attached that exact patch to a reviewed swarm. The worker and verifier reproduced the enum rename and numeric value from the patch. The completed run displayed the same patch under **Evidence**. The checkout’s branch, refs, staged diff, and working diff matched their pre-review state. [Pull request used for verification](https://github.com/openai/codex/pull/64678)

The installed ARM64 Debian app opened a public Node.js issue without a GitHub account and added its description and one selected comment to an existing draft. Qwen identified and verified the repository path and example type from that comment. Saving and reopening the recording restored the same source snapshot. A separate public issue loaded 30 comments, then eight more, while keeping the first selection. [Issue used for the swarm](https://github.com/nodejs/node/issues/65536) · [Issue used for pagination](https://github.com/nodejs/node/issues/41588)

The packaged app started a research swarm from its embedded browser. A real Qwen worker followed a page link, read a fresh value from the destination, and reported it. The verifier checked the captured page. Qwen also generated an A2UI workspace containing source evidence, the 3D map, and the page-read count. The test site recorded the page reads and confirmed the automated reader left its page scripts and subresources unloaded. A public documentation run completed verification and exposed the captured page and its redirect to the official AG-UI client. [MCP architecture documentation](https://modelcontextprotocol.io/docs/learn/architecture)

Launched from the Linux ARM64 AppImage, two paired A2A worker processes on the same host independently retrieved fresh codes from two linked pages. The verifier checked both pages and reproduced both codes, and Sources identified the model and paired executor for each read. CopilotKit Runtime 1.90.2 connected to the packaged app through AG-UI. A stock CopilotChat started a real local-model swarm, rendered Merocosm’s A2UI status card, and received the verified result.

The ARM64 AppImage generated a desktop workspace with Qwen and shared it with stock CopilotChat. Its message-board metric updated from 3 to 6 to 8 posts as a real swarm completed. A chat request then generated a revised layout with a verifier-only roster ahead of the same board. The revision used the same swarm and board records. A separate run used the official AG-UI client to request a layout at launch and rendered its count updating from 3 to 7 posts as Qwen completed verification.

Qwen generated a workspace with a 3D map, message board, replay timeline, verified checklist, and publication count. The ARM64 AppImage and upstream MCP Apps reference host displayed the checklist after a live swarm verified two fresh records. On the completed run, the generated timeline reduced the board from 11 posts to 2 and removed the checklist at the beginning. Both viewers kept the cursor when switching to Observe and restored the result at the latest position. The official AG-UI client received the publication count changing from 0 to 1, the approved text, and the history range in the standard A2UI layout.

The example workspace's timeline also replayed the 1,024-assignment recording offline and restored its final board post. On a live upstream Legion attachment, replay hid a later Msgboard reply and kept the open thread and cursor when switching between the generated view and the observatory.

The AppImage’s activity track matched all 2,101 posts and 3,150 state changes in the 1,024-assignment recording. Selecting a post jumped to its exact timestamp, paused playback, and kept that time when switching to a Qwen-generated workspace. In a separate live Qwen run, the track updated from two to six board posts as the worker and verifier completed.

In the ARM64 AppImage, Qwen generated a guidance composer beside replay, the message board, and the 3D map. A live Qwen worker waited for a fresh calibration code. The operator messaged the coordinator and then sent the code directly to the waiting worker from the generated layout. The worker reported the exact code, and the verifier cited the recorded waiting state, operator post, and subsequent report. The MCP Apps reference host showed the same board and rendered the guidance panel as read-only.

The Linux ARM64 AppImage exported an MCP marketplace, then opened its stdio connection after restarting the desktop from a different AppImage extraction. The upstream MCP Apps reference host drew the selected Qwen-generated workspace with WebGL 2. Its live board count rose from 4 to 10 while Qwen finished a worker and verification run. In the same embedded app, scrubbing the observer hid later posts and returning to the latest state restored them.

The Linux ARM64 AppImage opened the upstream MCP Apps Quickstart clock through a local OAuth server built with the MCP SDK. Canceling closed the loopback callback. A new browser consent completed one authorization exchange, and refreshing an expired token restored the clock. Qwen generated a Custom view containing the same protected app, which reused the connection.

The AppImage saved that type of protected panel in a Qwen-generated workspace and reopened it after two desktop restarts. GNOME Keyring stored each rotated token. Both restarts refreshed an expired token without opening the consent browser or changing the saved panel ID. A third restart respected **Disconnect**. **Forget server** removed the saved profile and local credential. A separate run with Electron's basic Linux storage backend retained only the server profile and asked again for the bearer token and private URL query.

The ARM64 AppImage attached a live timestamp from the upstream MCP clock and a fresh manifest from a regular MCP tool to an existing draft. The operator reviewed both results and approved the manifest call. The packaged swarm sent the approved snapshots to a real Qwen worker and verifier, who matched all three values to their source records. The captured model requests omitted the result metadata and user-only text. The running application made no inference requests while the evidence was being attached.

A packaged Qwen worker proposed the chamber name for a live calibration lookup. The MCP server received zero tool calls before the native approval and one call afterward. The worker and verifier both received the exact returned reference and source. Replaying from the start hid the result, and returning to the latest state restored it. The automated checks also cover a declined request and recovery when a restart interrupts confirmation.

The Linux ARM64 AppImage exported a portable marketplace that Codex App Server 0.172.0 installed in an isolated local profile. Through the installed plugin, Codex opened the completed 1,024-assignment Qwen run with its saved A2UI layout, 2,101 board posts, and 3,150 state events. It rejected a request for an unshared run. The MCP Apps reference host rendered the same installed package with WebGL 2 and hid the final post when replay moved to the start. Returning to the latest state restored the post.

Two isolated ARM64 AppImage profiles shared a real Qwen swarm through a local HTTPS reverse proxy. A separate OAuth provider handled discovery, dynamic registration, browser consent, and PKCE, then issued a signed access token for the MCP resource. The receiving profile rendered the 3D view and scrubbed the shared message board from six posts back to one. Requests without authorization and requests for an unrelated run were rejected. Stopping the share closed the listener.

The installed ARM64 Debian app received drafts from an HTTP MCP client and an exported local plugin over stdio. The drafts queued before any model ran. The operator approved a two-worker hub and reduced a second draft to one worker before approving its lane plan. Qwen workers and verifiers reported the exact identifiers from their objectives. Each connection could observe its own approved run. Cross-connection access was rejected, and a dismissed draft left no run.

The installed ARM64 Debian app opened Linear’s public authorization page with a read-only scope and a PKCE challenge. A callback with an incorrect state was rejected, and canceling closed the loopback listener. A separate disposable MCP service published an issue-search schema. The app preserved its boolean, negative integer, and choice values when switching between the form and JSON. The service received one call after native approval. Attaching the synthetic result left the draft idle until plan approval, after which a Qwen worker and verifier both reported its exact reference.

The installed ARM64 Debian app tested Slack’s distribution configuration and the self-hosted Client ID form. The native handoff used the authorization endpoint and read scopes published by Slack, rejected an incorrect callback state, and closed the listener on cancel. The public endpoint was reached with a placeholder Client ID. A separate OAuth and MCP test fixture covered token exchange, a single refresh for concurrent worker requests, credential rotation on reopening the saved connection, rejection of a write scope, and capture after approval.

The Google Workspace client discovered 12 read tools in the official Drive, Docs, and Sheets catalogs using MCP revision `2026-07-28`. The installed ARM64 Debian app reached Google’s public authorizer with a placeholder desktop Client ID. It rejected an incorrect callback state and closed the listener on cancel. A separate packaged test used a disposable service to connect all three catalogs with one grant. The service returned a stateless approval form before reading the synthetic document. Choosing **Allow once** resumed the same request, and the approved result attached to a draft without launching it. After plan approval, a Qwen worker and verifier both reported the exact reference from the source. Protocol tests also covered denial, dismissal, a rotated grant shared across services, and reconnect after a service became available again.

The installed ARM64 Debian app used Qwen to revise a single assignment during plan review. Discarding the first suggestion kept the manual brief. The second suggestion stayed in preview until the operator applied it, and the swarm started after separate plan approval. The worker kept its selected model connection and lane. The verifier checked both reports against the source rule and cited the approved change to the worker's brief.

The ARM64 Debian package built with test maintainer metadata. Its desktop entry and executable extracted successfully, and the extracted app connected to its daemon and loaded the recorded swarm.

An interactive AppImage run used a real local Qwen worker to click into a catalog, select a region, and fill a search field. The page fetched a fresh code over same-origin HTTP after those actions. The verifier reproduced the same result in a separate browser session, and the official AG-UI client received the action and resulting URL. Scrubbing the observation timeline hid and restored the recorded result without contacting the site. The test servers received neither the attempted POST nor the off-site requests.

The ARM64 AppImage signed into a test site through its embedded browser and read a private record with path-scoped HttpOnly cookies. A Qwen worker and verifier both opened the protected record and reported its fresh reference. No cookies appeared in run history or AG-UI state. The test servers received neither the attempted write nor requests to a different port. Separate tests closed the signed-in tab and navigated it to another origin. Both aborted a pending HTTP read and paused the swarm. A same-origin redirect kept the approved session active. Further signed-in research required starting a new swarm from Browser.

The ARM64 AppImage ran two more signed-in Qwen swarms against a loopback form. Canceling the native review sent no POST. Approving it sent one POST with the exact Chromium-encoded fields, an HttpOnly session cookie, and the site's hidden token. The site returned HTTP 303 and a fresh receipt code. Qwen verified the recorded receipt, and the official AG-UI client received its HTTP status and destination. Unsolicited POSTs from the research page were blocked in both runs.

The AppImage handed off to OpenAI's public ChatGPT authorization endpoint and reached its login page. The desktop rejected an incorrect callback state, closed the callback listener on cancellation, and generated fresh OAuth values on retry. Tests use an authorization fixture to verify account consent, credential rotation, and revocation. Live plan inference still needs an eligible account to approve Merocosm.

Physical multi-host A2A execution, GitHub pushes through the packaged desktop dialog, live GitHub draft creation, GitHub App sign-in, ChatGPT plan inference, and platform signing still need release verification. A Linear workspace member needs to approve access before live issue and project reads can be verified. Slack needs a registered Merocosm app and a live workspace approval to verify real channel reads. Google Workspace needs an agent-enabled OAuth client and live account consent to verify protected Drive, Docs, and Sheets reads. The hosted ChatGPT connection needs a test in an authorized workspace with a reachable HTTPS deployment. Local plugin installation through the ChatGPT desktop graphical interface needs a test on a supported desktop.

Merocosm uses one Zod 4.6.7 installation. A2UI uses the distribution's `zod/v3` compatibility export. Installation prepares the renderer imports and applies the [collection bounds backport](scripts/backport-zod-bounds.mjs) to the compatibility parser. Source and packaged checks verify that declared upper bounds reject before item validation. The clean production dependency audit reports zero advisories. [Upstream Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

Run history is stored locally. The system keyring protects saved provider keys and worker pairing tokens. When the keyring is unavailable, Merocosm keeps the credentials for the desktop session.

Licensed under Apache 2.0.

## Configurable organizations

The desktop **Organizations** view builds persisted communities, companies, councils, teams and agents, with editable hierarchy, spatial navigation, live assistant construction and actual CIE kernel execution. See [the organization guide](../merocosm/docs/organizations.md) for enforced governance, communication, deliberation, economic constraints, finite-model analysis, adaptive charters and current limits.

## Source history

Studio was extracted from Merocosm commit `5c78f918e053d3310ae2a2f7789f26c35feb2859`. Its initial packaging checks also include the updates merged at `40b4ecdcd8fad364e6c3ce5aafa715bfffa30d11`.

Run the cross-repository Assistant authoring check from the Core checkout after building Studio and the Rust service.

```sh
MEROCOSM_STUDIO_DIR=../merocosm-studio node scripts/test-collective-sdk.mjs --authoring-only
```
