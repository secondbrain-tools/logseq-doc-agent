# OpenSpec: Logseq Doc Agent

This existing Logseq plugin uses the `ddd+arc42+user-doc` schema for new changes. The schema and its helpers are vendored under [`schemas/ddd+arc42+user-doc/`](schemas/ddd+arc42+user-doc/); no separate `openspec-dca` checkout is needed. The catalog is empty until this project adopts its first maintained requirement spec. Existing code and documentation have not been promoted to normative specs.

## Start a change

Use OpenSpec 2.3.0 (the version verified for this setup). Agents with OpenSpec skills already installed can use their propose workflow. Otherwise, `openspec init` lets you select an integration locally. The CLI works without agent plugins:

```sh
openspec schema validate ddd+arc42+user-doc
openspec new change <change-name>
openspec status --change <change-name>
```

The project config selects the schema by default. Keep the proposal, impact review, domain-model assessment, requirement deltas, design, architectural-decision assessment, and tasks under the selected change. Do not invent requirements or ADRs to fill the schema. See the [architecture policy](schemas/ddd+arc42+user-doc/templates/architecture-policy.md) and [documentation policy](schemas/ddd+arc42+user-doc/templates/documentation-policy.md).

Apply may implement code, tests, and explicitly mapped descriptive docs; keep requirement baselines, maintained models, ADR records/status, and the catalog unchanged. Integration requires separate authorization: reconcile with the latest baseline, merge requirements, explicitly publish required companions, and reconcile references before archiving. Native archive does not enforce the [closure helper](schemas/ddd+arc42+user-doc/helpers/README.md).

## Project checks and documentation

- [`npm run check` and `npm run build`](../package.json) check the TypeScript/Svelte application and build the plugin. Use the affected Vitest tests for behavior changes and the relevant [Logseq runtime](../README.md#environment-matrix) for host-dependent flows.
- [`npm run test:arch`](../tests/architecture/README.md) runs the active dependency guards. Pending guards and full target-diagram conformance remain opt-in. The [arc42 handbook](system-architecture/README.md) provides the system overview; change designs map the specific code paths, bindings, and checks they affect.
- [`user-doc/`](../user-doc/README.md) is the user book for plugin users configuring providers, editing pages, or reviewing evaluations. The [project README](../README.md) remains the source for existing installation and customization instructions.

From the repository root, run the docs checks with Python 3.11 or newer:

```sh
python3 openspec/schemas/ddd+arc42+user-doc/helpers/docs-check.py --source-only
python3 openspec/schemas/ddd+arc42+user-doc/helpers/docs-check.py
```

The first command checks source references and catalog structure. The second also builds and checks both HTML books. The first build may download the managed mdBook toolchain. See [book tooling](../scripts/book.md) for Docker, Windows, and export options. Build output goes to `build/books/`. A successful build does not verify plugin procedures.

Update the CLI integration with `openspec update`; review and merge schema/tooling updates separately instead of copying a fresh starter over this repository.
