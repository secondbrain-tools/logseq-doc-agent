# System context

Status: {Current or Proposed}
Scope: {external system boundary covered by this view}
Basis: {observed implementation/source revision or proposed change}

<!-- Starter for openspec/system-architecture/system-context.md. This is the external
system context, not a catalog of bounded contexts. Internal context relationships
belong in the building-block view or a referenced context map. -->

## Boundary and interactions

<!-- Include or reference a context diagram; a concise table is sufficient for a
simple boundary. Identify external actors/systems, significant interactions, purpose,
and relevant trust boundaries. Do not fabricate participants or runtime connectivity.
State the view's question and label arrows; requests and responses do not determine
inbound/outbound port ownership. Preserve observed/documented/proposed distinctions. -->

| External actor / system | Interaction and purpose | Interface owner / source | Evidence or uncertainty |
| ----------------------- | ----------------------- | ------------------------ | ----------------------- |

## Scope exclusions and assumptions

<!-- What lies outside this system or was not inspected? Avoid including secrets,
credentials, private endpoint details, or unsupported claims about live deployment. -->

## Related views and maintenance

<!-- Link existing structure, security, deployment, or boundary-contract sources as
needed. Use one editable source and identify derived renderings. Review this view
when boundaries or external relationships change; no copied rule list is needed. -->
