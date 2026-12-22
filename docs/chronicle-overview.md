# Chronicle — Overview

> Repo-local operational overview of Chronicle within the Rosetta platform. For the
> platform vision see the workspace `docs/VISION.md`; for founding principles see
> `docs/FOUNDATIONS.md`.

## Mission

Rosetta is an AI-native engineering knowledge platform whose mission is to transform everyday
engineering activity into durable, structured organizational knowledge.

Traditional documentation is manually written, immediately outdated, and disconnected from the
actual engineering process. Rosetta takes the opposite approach: instead of asking engineers to
document more, Rosetta continuously observes engineering activity (Git, GitHub, Jira, AI
conversations, architecture decisions, documentation, etc.) and transforms that activity into
structured knowledge that benefits humans and AI alike.

The long-term vision is a shared organizational memory that improves:

- Developer productivity
- AI effectiveness
- Documentation quality
- Onboarding
- Architecture understanding
- Engineering leadership
- Performance reviews
- Organizational alignment

Rosetta is designed as an extensible **platform**, not a single application.

## Personal rollout evidence

[Codex v1](design/codex-rollout.md) preserves increments from a named
primary session. Scope controls apply to capture and retained evidence.
Original JSONL stays local. Read-only consumers can locate an attributed
message by its scope, observation sequence, chunk hash, line and block.

## Philosophy

Rosetta is **NOT**:

- a documentation website
- a performance review tool
- another Confluence
- another knowledge base

Rosetta **IS**:

> The engineering memory layer for people, projects, and AI.

Every engineering artifact contributes to organizational memory. Every commit tells part of the
story. Rosetta remembers the rest.

## Workspace structure

```
rosetta/
├── rosetta_dev-scripts/   Workspace tooling and scaffolding
├── rosetta_chronicle/     Memory engine (this repo)
├── rosetta_wayfinder/     Knowledge guide (future consumer, placeholder today)
├── docs/                  Cross-cutting product & workspace docs
├── architecture/          Architecture decisions and history
└── shared/                Shared assets
```

Only `rosetta_chronicle` (and the tooling) is under active development today. Everything else
represents future expansion.

## Chronicle's role

Chronicle is the memory engine that continuously captures engineering context and transforms it into
reusable organizational knowledge. It should never become coupled to any single product or workflow,
and should eventually support multiple downstream consumers:

- Wayfinder
- Performance reviews
- Weekly accomplishments
- Promotion packets
- Documentation generation
- AI context retrieval
- Engineering analytics
- Knowledge graphs
- Architecture history

**Chronicle is the source of truth. Everything else consumes Chronicle.**

V1 access over already-authorized vault evidence includes
`chronicle search` (hit list), `chronicle search-cite` (reopen one
Cursor hit from vaulted hash and line/block), and
`chronicle context-packet` (bounded packet with explicit
limitations). Search and context-packet can read ChatGPT
conversation shards and primary Cursor session transcripts already
in the vault. Search-cite reopens Cursor citations only. None of
these resolve identity or extend frozen `Activity`.

[`chronicle recall`](design/recall.md) ranks across explicit scopes. The
caller can request related turns, filter by literal message headings,
suppress already seen events and reopen an exact citation. Codex rollout
support requires the separately bound v1 reader. No private index is kept.

Portable local custody of selected vault evidence is
`chronicle backup`, `chronicle restore`, and
`chronicle recover-evidence`. Those commands copy or recover
original bytes plus receipt provenance. They do not interpret
conversations, re-observe live sources, merge into a live
data-dir, or upload a remote replica. See
[`docs/design/portable-evidence-backup.md`](docs/design/portable-evidence-backup.md).

## Future repositories

Potential future repositories (not to be created until Chronicle proves the core concepts):

```
wayfinder · rosetta_atlas · rosetta_compass · rosetta_beacon · rosetta_shared
```

## Success metrics

Chronicle is successful if it eventually:

- Reduces manual documentation
- Improves onboarding speed
- Improves AI context quality
- Makes performance reviews largely automatic
- Preserves institutional knowledge
- Surfaces organizational history
- Makes engineers more effective
- Makes AI more accurate

## Guiding statement

Rosetta exists to ensure that valuable engineering knowledge is never lost.

Chronicle is the memory. Wayfinder is the guide. Together they transform the everyday work of
engineering into a lasting organizational advantage.

## Local time

[Temporal Loom](design/temporal-loom.md) gives hosts a local date, weekday
and time gaps from explicit observations, independent of evidence enrollment.
