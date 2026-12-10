# Merocosm system map

Merocosm is a platform for designing, running, and exploring collective intelligence. A world can contain one actor, several overlapping teams, a firm, a federation, or a simulated environment. Its members can keep working across tasks, create relationships, and change how they organize under rules the world owner can inspect and amend.

## Architecture

```mermaid
flowchart TD
    Desktop[Assistant · Settings · Worlds · Work and evidence]
    Clients[SDK · CLI · Headless API and MCP]
    API[Scoped commands · queries · events]
    Blueprint[Initial conditions · world laws · institutional charters]
    Evolution[World evolution · offers · commitments · amendments]
    Execution[Work execution · tasks · schedules · checkpoints]
    Kernels[Authority · information · decisions · resources · state]
    Environments[Simulated time · sensors · external events]
    Effects[Models · workspaces · sandbox · connectors]
    State[World state · history · artifacts · receipts]
    Projection[Map · network · work · governance · world wiki]
    Desktop --> API
    Clients --> API
    API --> Blueprint --> Evolution
    API --> Execution
    Environments --> Evolution
    Evolution <--> Execution
    Evolution --> Kernels
    Execution --> Kernels --> Effects
    Kernels --> State
    Effects --> State
    State --> Projection --> Desktop
    State --> API
```

The diagram describes the target architecture. The capability map below identifies what each path implements today.

## An evolving world

An initial world definition sets starting conditions. Current state records participants, assets, locations, resources, agreements, and work. The relationship graph is one query over that state. A graph revision describes the current relationships while a history of accepted transitions explains how they came about. A work attempt also captures the inputs, rules, and grants it ran under.

| First-class object | Role in the target runtime |
| --- | --- |
| World | Durable identity, current laws, actors, deployments, environments, histories, and documentation. |
| Actor | Human, model agent, deterministic controller, external service, or simulated participant. Identity survives new roles, work, or placement. |
| Collective | Group with a purpose, memberships, authority, resource policies, and optional governing bodies. Membership can overlap and evolve. |
| Relationship | Typed, possibly temporary membership, authority, communication, service, collaboration, or spatial placement. Each carries its own semantics. |
| Proposal and agreement | Offered terms, eligible decision makers, approvals, reserved resources, start and expiry, and resulting rights or duties. Recruitment and alliances use these records. |
| Project and workspace | Goals, participants, tools, source materials, and artifacts. Many institutions can contribute to one project under explicit terms. |
| Deployment and task | Long-lived service or simulation with short-lived tasks, schedules, deadlines, retries, and recorded effects. |
| Event and receipt | A transition or observed result bound to its actor, effective rules, inputs, and committed state. |

## Ground rules and amendments

1. **Platform constraints** cover actual credentials, quotas, isolation, and effects. The operator sets external permissions and spending limits.
2. **World laws** define available action types, time, environment, base resources, and which parties can change which rules. A world may run with free sharing, allocations, scarce leases, contracts, or a simulated market. Actual infrastructure usage has a separate accounting boundary.
3. **Institutional charters** define recruitment, scope, votes, councils, disclosure, deliberation, appeals, delegation, and how their own rules can change. Members can independently propose changes within their authority.

An offer captures its terms. Before accepting an action, the runtime rechecks authority, rule revision, resource availability, and conflicting commitments. Changes that share one authoritative state commit together. Cross-scope effects require durable reservations and a recorded completion or reconciliation. An amendment sets an effective boundary and the treatment of outstanding offers and accepted contracts. Credential revocation can affect live actions immediately. Historical records preserve the rules and outcomes that applied at the time.

## Runtime responsibilities

| Layer | Target contract | Existing implementation and current boundary |
| --- | --- | --- |
| Authority | Identities, role eligibility, delegation, scoped capabilities, expiry, and revocation. | Project roots and checked target scope, institutional authority compilation, desktop integration grants. Resource participants can choose a representative from their own membership. Independent specialists can consent to their own temporary appointments. |
| World evolution | Actors can negotiate, recruit, form and end alliances, establish institutions, and change allowed coordination patterns. | The resource-world slice accepts two types of finite agreements with separate proposer and recipient decisions. Its resulting relationship or parent change commits in the same transaction as the agreement and world event. |
| Work execution | Event-driven and scheduled work, waiting and runnable states, worker placement, durable attempts, cancellation, retry, and recurring services. | The swarm Engine, the institutional runner, and bounded project work paths. A daemon scheduler now persists capacity monitors and signal-based task requests for resource worlds. |
| Information | Addressing, subscriptions, scoped delivery, memory and provenance, and visibility when relationships change. | Ordinary swarm message topologies, explicit institutional disclosure, bounded attachments, and recorded world offers and consent. General inter-project mail and capability negotiation remain target work. |
| Governance | Typed proposals, composable decision and deliberation mechanisms, adaptation, human intervention, and decision-bound effects. | Preserve the existing CIE kernel as a decision procedure. Society compilation supports governing bodies, evidence and resource gates, and nested workflows. World evolution applies dedicated acceptance rules for its finite offers, with a journaled law revision. |
| Epistemics and games | Inspectable observations and claims, epistemic models, payoff and environment models, and checkable certificates where supported. | Finite knowledge and pure-strategy analysis, and finite safety-game admission. These evaluate their authored assumptions. Future mechanisms can use observations and scoped history to construct and validate models. |
| Resources and economy | Pools, allocations, reservations, costs, settlement, property, exchange, and configurable economic mechanisms. | Institutional metering and one optional shared pool per world. Places and agents can set their own demand. The allocation shares available capacity up to current demand and accounts for relief from active agreements. Markets, transfers and generalized resource leases remain target work. |
| State and evidence | Durable state, snapshots, comparable revisions, atomic action receipts, pinned artifacts, and auditable histories. | SQLite world histories and institutional journals, Git artifacts, and persisted evolution records. Real external outcomes must be reconciled; simulation branches can use checkpointed state and a controllable clock. |

The current collective intelligence kernel lives in `src/kernel/`. Its reducer and journal establish governed decision semantics. `src/runtime/` contains its runner, evidence verification, and service. The desktop daemon composes the registry, assistant, ordinary Engine, institutional service, project work, and the world evolution scheduler. The long-term logical kernel boundaries can share a process locally and distribute execution by scope when scale requires it.

## Assistant, connectors, and views

The desktop opens on the assistant. When a usable model is absent, app-owned setup should guide sign-in, API keys, and local or SSH-routed model connections without inference. Settings connects an account once. A scoped capability card grants particular actors permission to use particular resources. Authorized actions can proceed unattended. A request needing more access should show the exact scope and purpose in context.

The conversation stays open as you open a world, run, source, or file in the side panel. **Create** opens a world or project from the Assistant. A new project defaults to the world open in the panel, then to the current conversation’s world. Saving opens the project’s conversation and focuses its place in the world. Drag the divider or resize it with the arrow keys. Browse the map freely, then choose **Use in conversation** on a place or agent when you want the assistant to work with it. The context chip shows that attachment and can remove it. In chat you can ask to open a world, inspect an entity by name, change its saved settings, or update the attached world's ground rules. The app checks the revision before committing a configuration edit. Project-scoped conversations can inspect and edit within their own project. World-wide edits use an unrestricted conversation.

The same application commands should drive desktop controls, assistant actions, the SDK and CLI, and a scoped headless service or MCP adapter. Agent frameworks can implement execution or orchestration adapters under the same authority and resource contracts. Simulation adapters own environmental transitions and observations. Models, code, and external tools receive only the granted workspace and inputs. The runtime records observed effects and passes them to the authorized views.

3D placement, topology, work, and governance views show different aspects of the same world. Zoom should show aggregates at distance, individual agents and rooms closer in, and a direct path to the exact receipt at every level. Scene moves affect appearance. Organizational moves expose their effects on access, authority, commitments and resources. Worlds includes the LUMA starters and catalog from the asset worktree, including Blender source, publishing tools, and generated runtime assets. The registry retains saved visual IDs while the renderer maps retired assets to supported replacements. The repository OpenWiki explains the platform. The desktop World wiki documents the world saved in the app.

### World wiki

Open **Wiki** in the World header, **Open wiki page** on a place or agent, or **Open world wiki** on the Assistant’s construction result. The wiki opens beside the conversation. Search by name, purpose, kind, or role, or follow the links between entities. The revision selector opens the configuration captured when each change was saved.

The wiki verifies the stored snapshot digest before showing the configuration. It explains saved purposes, membership, agent instructions, workflow steps and evidence requirements, and effective policy and resource limits with their sources. Relationships link to the places and people involved. The source section gives the entity ID, revision, and snapshot digest. This is a local projection of the recorded configuration. The depth of an explanation depends on the purposes and relationships saved in that revision.

The Assistant reports the state and verdict of a directly launched institutional decision or workflow in the conversation. **Open world activity** takes you to the underlying decision and audit surfaces. The wiki’s observed work shows linked team runs, recorded institutional decisions with their originating revision and journal head, and delivered project commissions with their verified Git revision and browser check results. The institutional journal and project release records remain the authoritative sources for those outcomes.

## World ownership and execution

World ownership is saved on each project. The world’s graph holds the project’s root, its places, its agent definitions, and its relationships. An approved Assistant team run records the world and project from the saved conversation before publishing the run in World activity. Browsing another world only changes the view. Existing run links keep their saved world, and existing unassigned runs remain in Previous work.

The runners still have separate identity models. Institutional executions compile saved world agents and their rules. The team Engine builds a roster for each run. LUMA surveys and other interactive scenery simulate their own actors in the renderer. A team run’s project association establishes ownership and history. The Engine still generates its own roster, and its tasks still use their captured run configuration.

To connect those systems, the world needs stable agent and collective identities with explicit membership, work admission that resolves those identities and captures grants and rules, and activity events that carry the same IDs into the Assistant and 3D views. Existing institutional and team executions can each publish those events while keeping their captured inputs and historical receipts. Simulation activity should identify its source so a visual actor can depict a live worker when one has been assigned.

## Configurable resource coordination

Every saved world has **Ground rules**. Enable coordination there and set the name and capacity of the shared resource, allowed agreements, their duration, and the monitor interval. Click a place or agent to inspect effective decision and disclosure rules, or configure its demand and representation. Rule-based agents work without a model. A connected OpenAI-compatible model can supply bounded proposals and independent decisions. Both routes use the same eligibility, capacity, consent, and commit checks. Pending offers are invalidated when the ground rules change. Accepted agreements retain their terms.

Choose **Worlds → New world → Live resource world** for a preconfigured example. Two projects and a free specialist start with eight build slots and experience a simulated outage after 12 seconds. The live feed shows allocations, offers, reasons, decisions, and changes in memberships or relationships. The same engine uses the participants and laws saved in an assistant-built world. It currently supports bilateral alliances and temporary specialist appointments.

The daemon saves the next capacity check and runs it with the desktop view closed. A fresh daemon resumes the saved schedule and processes one overdue check after downtime. Paused worlds stay paused after restart. The rule-based path can run in the foreground headless daemon using `node build/src/daemon/server.js` and a dedicated `MEROCOSM_DATA_DIR`. A stopped daemon performs no scheduled checks until restarted. Desktop model routes use the desktop connection owners.

The **Ongoing monitor** can watch a named numeric signal. A trusted local process can report observations to `POST /world-evolution` on the owner-only Unix socket, or use `merocosm world-evolution '<json-command>'`. The input schema lives in `src/shared/world-evolution.ts`. Set the watch in the UI first, then send a `signal` command with a fresh stable request UUID, the world ID, the exact watch name, and a numeric value. The next scheduled check records one follow-up request when the signal crosses the configured threshold. Close the request from the live activity panel. This slice provides signal intake and a real saved task request. Direct data feeds, assistant-driven scheduling of arbitrary tasks, and trading actions are outside the slice.

## Proof beyond the slice

Run a world with independently configured collectives, introduce a constraint after execution begins, and observe them choose and apply a different organization while work is under way. Compare two worlds with the same starting state and different laws. Exercise contention for scarce resources, restart during an unresolved offer, and authority changes during in-flight work. Test the transition again with a different domain and agenda. Verify live operation separately from map capacity by measuring active tasks, request throughput, provider calls, recovery, and rendering at scale.
