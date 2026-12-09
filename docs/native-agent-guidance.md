# Native supervision guidance

These rules apply when `supervisor_native_status` is available. They supersede
legacy Supervisor dispatch/wait instructions only for new native assignments.
Existing legacy tasks stay on their original task ID and route.

Use the native `subagent` tool with the exact authorized role, assignment and
optional model. Supervisor tracks it automatically before child execution. Do not
register or dispatch the same work separately. Preserve the returned child session
ID. A followup is a new instruction to that child, not a read-only status request.

The parent may finish its current response while native background work continues
when the runtime promises a completion report. Continue acceptance when that
report arrives. Parent final, child idle and overall completion are different.
Healthy progress monitoring stays internal; do not poll or send child prompts to
obtain heartbeat updates. Use `supervisor_native_status` for a specific inspection.

Queued Supervisor exceptions name the original root, task and attempt. Inspect
that identity and its current process evidence without treating the exception as
an instruction for a later user prompt. Acknowledge using `supervisor_native_ack`
after inspecting the named task in the alert's execution. Delivery, observation
and handling are distinct. Revalidate before acting; cancelled, replaced or
recovered alerts may be stale. Native completion reports remain authoritative.

In an automatically tracked native child, use the available `supervisor_run` and
process status/wait/review tools for managed commands. Estimate runtime when
possible and identify concrete expected progress. Healthy waits stay inside the
tool. An exception requires checking the same execution, then deciding bounded
review or recovery. Do not ask the user to decide routine cancellation. Permission
denials and explicit user gates still apply. Unknown coverage, `cancel_unknown`
and `safeToRetry=false` do not authorize an overlapping replacement.

When native supervision capabilities are unavailable, keep the legacy authorized
route for existing tasks; new authorized native work may use ordinary permitted
execution tools with an explicit tracking limitation. Never switch routes to
bypass a denial or to duplicate an uncertain old attempt. Preserve role/depth,
file, spending, skill, permission and process-stop boundaries.
