# Logseq Doc Agent architecture

Logseq Doc Agent is a TypeScript/Svelte plugin for assisted editing and evaluation of Logseq pages. Logseq supplies the graph and hosts the UI. A configured model provider supplies generations; the plugin mediates between provider responses and Logseq rather than exposing the graph API directly to a provider.

## Structure and runtime boundaries

```mermaid
flowchart LR
    User[Logseq user] --> Host[Logseq UI and graph]
    Host --> Plugin[Plugin entry and injected UI]
    Plugin --> App[Application use cases]
    App --> Domain[Domain model]
    App --> Ports[Application ports]
    Wiring[Service composition] --> App
    Wiring --> Adapters[Logseq and AI adapters]
    Adapters -. implement .-> Ports
    Adapters --> Host
    Adapters --> Provider[Configured model provider]
```

- **Host entry:** `src/main.ts` waits for Logseq readiness and calls `setupPlugin` in `src/plugin/index.ts`. The integration registers plugin behavior and mounts UI in Logseq; components and styles live under `src/ui/`.
- **Application and domain:** `src/application/` contains use cases, services, and boundary contracts. `src/domain/` contains model logic shared by those use cases.
- **Composition and effects:** `src/services.ts` wires use cases to concrete implementations. `src/infra/logseq/` handles host data and settings, `src/infra/frontend/` handles injected UI infrastructure, and `src/infra/ai/` connects to model providers and supplies agent tools.

This diagram shows runtime roles, not an observed import graph. The target import rules and the distinction between active and pending guards are recorded in `tests/architecture/README.md`. Run `npm run test:arch` for the active guards. This overview does not assert conformance with the full target diagram or exhaustively map use cases.
