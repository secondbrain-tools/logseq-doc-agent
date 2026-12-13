## Working with OpenSpec DDD

Read openspec/README.md, the selected schema's templates/architecture-policy.md, relevant
contracts and the project's implementation map before planning or changing code.
Use the selected active change and baseline plus its deltas/model revisions.
Follow the policy's Ubiquitous Language rules, including named processes. Definitions
stay with their model/spec owners; the glossary links them. Align code, tests and
current docs using the selected change overlay; do not silently rewrite history.
Treat maintained language definitions as protected model/spec content wherever stored.
Write complete, precise sentences; distinguish evidence, proposals and decisions.
Give each normative rule one authoritative home; reference it elsewhere. Keep one
current design, Apply task list and verification conclusion; separate dated history.
Follow templates/documentation-policy.md in the selected schema for coherent content,
project-specific checks and justified exceptions; no fixed audience or folder tree.

The seven artifacts separate outcome, impact, model meaning, requirement deltas,
implementation design, decisions and tasks. No-change model/ADR assessments are
brief; never create empty specs, ports, models or records for symmetry. Applying an
existing decision does not require a new ADR; record only significant new/changed
choices needing durable rationale. Scenarios must demonstrate concrete observable
outcomes, not merely repeat their requirements.
Context owners and inward dependencies are required. Map use cases to actual
application boundaries, ports, adapters and composition; test those dependencies
with the stack's real module/compile graph and negative controls. Real adapters
must meet their contracts; passing mocks alone do not establish this.

Planning stays change-local. During Apply all openspec/specs/** content, maintained
models, ADR records/status and the catalog are protected, including generated
writes and file moves. Snapshot these paths and preserve existing dirty work.
Apply may deliver explicitly mapped descriptive documentation outside that tree
in the local checkout, without changing protected meaning or decision status.

Apply stops after implementation, evidence and publication preparation. Separate
authorization covers baseline reconciliation, requirement sync, explicit companion
publication and reconciliation of mapped supporting sections and dependent
references/maps/catalog, including configuration/API contracts, language definitions
and glossary/translation mappings. Sync alone does not publish
companions. Required unfinished publication blocks closure. Read the installed
config's archive guidance and helpers/README.md, then run closure.py before the
final archive move. The helper checks declared evidence, not semantic correctness
or authority. Wire required checks into project CI/wrappers; native command readiness
and advisory guidance do not enforce them. Shared-store writes/deployment are separate.

### arc42 handbook

Read affected openspec/system-architecture/ pages. Plan only relevant view changes;
Apply delivers mapped descriptive handbook pages/navigation/assets outside the
protected tree. Preserve actual ADR status and reference owned implementation maps.
Protected local views/records and publication-dependent links follow the base
integration handoff. Check source meaning, links and rendering separately; neither
a rendered diagram nor an ADR index proves architecture conformance or acceptance.

### User documentation

Use the base documentation policy for readers, coherent units and check classes.
Installation/setup, operation, integration and use are in scope when relevant to
the actual readers; do not enforce separate books or a universal directory tree.
Keep one design map of audience/need, basis, action/target and checks. Apply delivers
mapped descriptive sources; review whole units, overlaps and navigation, not only
new paragraphs. Resolve review signals with reasons; publish no unfilled starters.
Keep warnings at the action; do not invent interface details. Distinguish actual
safe procedure tests from inspection/rendering. Base publication boundaries and
closure reconciliation apply; this component does not authorize deployment.
