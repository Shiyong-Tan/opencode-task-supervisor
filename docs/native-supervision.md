# Native subagent supervision

## Contract

OpenCode owns native subagent dispatch, jobs, execution and completion reports.
Supervisor observes these executions, manages attributable process trees and queues
exception notifications. It never creates a second child or duplicates native
completion notifications. Healthy monitoring does not call a model.

An invocation is addressed by parent session, parent assistant message and tool
call. Its immutable original input/root, child, task and attempt are persisted
before managed execution is allowed. Following up a still-running child retains
its original ownership; it does not transfer the task to a later user prompt.
Uncertain ownership fails closed. A child may start before the parent's tool
returns, so the wrapped native progress boundary and bounded transcript reads
must establish the binding before supervisor_run proceeds.

A GUI append or internal status review carries its original task in native user
metadata. The supervisor verifies the original user record in the same session
before recording the root. Native job checks and transcript reads can overlap,
so the ledger rechecks exclusive child ownership inside its serialized write.
An empty observation cannot prove that a reused child advanced past its baseline.

Sequential reuse of one child across different prompt roots is resolved by
replaying the signed invocation identities against native tool call metadata
and terminal report boundaries. Earlier completed periods are removed before
resolving the requested report; later invocations cannot steal an older report.
The reader is bounded to 4096 records, requires the relevant dispatch history,
and rejects overlapping roots, missing calls, duplicate reports and mismatched
child metadata. It never substitutes the current user's prompt or guesses from
titles, message text or timestamps. This is ownership proof only, not evidence
that a process stopped or that a failed dispatch may be retried.

Native lifecycle and process health are separate. Idle alone, an absent job,
parent final, zero CPU or a cancellation acknowledgement never proves descendant
completion or process-tree termination. Existing legacy tasks keep their owner.

Exception delivery uses native synthetic inbox items with explicit queue delivery.
The durable outbox distinguishes prepared, submitting, submitted, observed and
handled, and does not automatically repeat an ambiguous submission. Signed
receipts bind the inbox item to its original invocation/root, not whichever prompt
is latest. Cancellation, supersession and recovery invalidate stale alerts.

The GUI reuses its original background-round projection and Supervisor panel.
Neither alert routing nor later results reopen a sealed foreground turn, migrate
undo/changelists, rewrite a snapshot prefix or move work into a newer prompt.

## Implementation and acceptance ledger

- [x] Probe native hooks, tools, session synthetic and job read capabilities.
- [x] Persist verified native invocations and restore registry projections.
- [x] Bind early child process calls without guessing or weakening permissions.
- [x] Reconcile native jobs/descendants separately from monitoring health.
- [x] Persist deduplicated exception outbox and authenticated routing receipts.
- [x] Route alert-driven messages to the original GUI background round/Goal.
- [x] Update agent guidance to native dispatch and exception-only monitoring.
- [x] Test A/B/C interleaving, running-child followups and later child attempts.
- [x] Test duplicate/lost events, reload, stale alerts and ambiguous submission.
- [x] Test child-launch race, exact permissions and uncertain cancellation.
- [x] Verify legacy paths and isolated Windows native integration.
- [x] Run proportional plugin/GUI gates and commit scoped changes.

Official API evidence is pinned only for development inspection in
`.lab/native-supervision/source` (OpenCode v2.3.0). Runtime admission is based on
capabilities and validated payloads, never an exact version number.

## Owners and recovery

`NativeLedger` is the only writer of durable native invocation, command-claim and
exception-outbox state. `NativeSupervision` imports verified identities into the
existing registry, wraps the original native tool and gates terminal observations
on native job/descendant state. Existing `Supervisor` and `Executions` retain task
health and process-tree ownership; the native adapter never launches a child.
Validated commands acquire a durable claim before exact-command permission and
process launch. Invalid input cannot create a phantom execution claim. Cancellation
is persisted before native interruption. Progress fingerprints/wall timestamps
prevent reload of unchanged evidence from becoming new progress.

The working ledger accepts existing signed v1 records. Crossing 256 calls
triggers housekeeping. Only accepted, settled owners with verified stopped
commands, no uncertain cancellation and fully resolved deliveries can retire.
Joined calls retire with their owner. The normal target retains up to 128
recent eligible owners. Alert and byte pressure can release older history
sooner. Protected work stays live even above 256 calls. The 2 MiB working
file limit still applies when no more records can safely retire.

Compact history pages retain the identities needed to reject duplicate calls,
route late reports from reused children and verify old exception roots. They
omit process details, titles and recovery notes. Each page is written before
its digest becomes reachable from the signed ledger. Reload verifies the
chain and ignores unreferenced pages. Keep the ledger and its history files
together. Older plugin versions cannot verify a ledger after first archival.
Archived tasks leave the live registry and the normal task status list.

The shared runtime reconciles process samples internally. Native task reads are
single-flight, normally every ten seconds, with event-driven reads capped at one
per task per three seconds. There are no healthy model heartbeats or completion
prompts from Supervisor. The native completion mechanism remains unchanged.
Exception messages explicitly use queue delivery; a later unrelated prompt cannot
acknowledge one. Acknowledgement requires a current status inspection attributable
to the exact alert input. Recovered episodes resolve their outbox items and permit
a later distinct episode to notify. An uncertain submission is reconciled by exact
inbox/transcript ID and never automatically resent.

Durable claims survive plugin reload, but lost OS helper handles are not recreated
or treated as stop evidence. Such executions remain unknown and require inspection;
they never authorize an overlapping replacement. Native reports currently expose
child identity without an attempt/generation ID. If one child was reused across
different roots and a report's attempt cannot be established, automatic dependent
dispatch is refused rather than selecting the latest root. Use a fresh native
child for independent assignments. Same-running-child followups retain the
original owner, and same-Goal resumptions resolve to their immutable Goal root.

## Validation and operation

`test/native-supervision.test.ts` covers durable bindings, early child commands,
concurrent/replayed invocation fencing, A/B/C exception ownership, ambiguous
submission, inspection/acknowledgement, nested jobs, same-child continuations,
new attempts, cancellation/reload, progress episodes and Goal roots. Existing
permission/process tests cover exact commands, rejected starts and stop evidence.
GUI tests cover authenticated receipts, ordinary/Goal routing, reload, mismatched
proofs and stale authentication. Existing snapshot/undo/restore suites remain gates.

`scripts/test-native-supervision.mjs <absolute-executable> [legacy]` starts its own
loopback service and workspace under `.lab/native-supervision`, strips inherited
model credentials and selects a disabled fixture model. Windows OpenCode 2.3.0
verified real native dispatch, original parent/child identity, synthetic queue
admission and cancellation; 2.2.1 verified the legacy capability path. These
contract checks do not claim a successful real-model conversation. Windows native
closeout/fault tests also pass. Linux/macOS live acceptance was not available.

Global guidance was updated in AGENTS.md, researcher and the seven managed-command
roles. These conditional rules preserve legacy behavior when the native status
capability is absent. The implementation kept package versions unchanged; release
0.1.19 distributes it. Updating an already loaded plugin requires an idle service
reload; active services are not restarted as part of publication.

Final checks: 199 plugin tests; 278 GUI suites / 2,196 tests; extension compilation,
Webview bundle/size checks and deterministic build; Windows closeout/churn and
API-fault recovery; isolated 2.3.0 native dispatch/queue/cancel and 2.2.1 legacy
selection. No paid model conversation or Linux/macOS live run was claimed.


## Asynchronous process-display compatibility

Native subagent dispatch forwards the same managed-process guidance as legacy
Supervisor dispatch, including same-child follow-ups. It preserves the caller's
input, original native executor and immutable invocation identities; it does not
add a second dispatch, completion notification or healthy model heartbeat.
Only commands launched with supervisor_run have attributable CPU/process counters.
Ordinary shell commands are not attached or relaunched to obtain metrics.

Process waits publish bounded display text and a wall-clock processObservedAt
sample stamp. The V2 adapter flattens legacy metadata into native progress metadata;
the GUI retains it through both background and Goal activity projections. Display
clocks and sample stamps are removed from task-progress fingerprints. A process
review deadline keeps its alert while retaining fresh CPU counters; review-needed
is not equivalent to missing observations. Stale/unknown coverage stays uncertain.

The compatibility review covers parent early-final, concurrent A/B/C roots,
running-child follow-ups, sequential child attempts, nested jobs, cancellation,
permission failure, reload with lost process handles, and deduplicated queued
exceptions. Native lifecycle and managed process-stop evidence remain separate.
The GUI also separates display-receipt versions from liveness fingerprints, so
refreshing CPU labels cannot indefinitely postpone an unresponsive prompt review.


## Scoped stall inspection requests

Stall exceptions use queue delivery with resume=true: an idle main agent can wake,
while a busy agent receives the inspection at its native queued input boundary.
Each request identifies the immutable original root, native task, attempt and child,
asks for supervisor_native_status before action, and requires the same alert's
inspection before acknowledgement. It does not interrupt a later prompt or launch
replacement work automatically. One exception is sent per health episode; lost
submission acknowledgement never causes an automatic duplicate model request.

Before attaching private GUI routing instructions, Supervisor reads the exact
original root and verifies its registered ocUiTask metadata. Goal, non-GUI and
unavailable-context inputs receive no invented GUI task. The signed receipt
remains the notification's authority. Verified GUI alerts repeat the original
reply-to marker and per-agent file-report contract, including on follow-ups,
without asking the main agent to merge child file lists. The GUI's existing
association resolver returns marked inspection replies to the original prompt.
Recovery, cancellation, task/attempt replacement and delivery-root mismatches
are checked around the asynchronous context read and native queue handoff.


## Recovery after acknowledged stalls

Acknowledgement records receipt/inspection, not resolution. Current tool schemas
require an action and an evidence-based reason: observe, cancel_requested, or
blocked. Cancellation cannot be claimed until it was actually requested, and a
persistent recovery follow-up cannot choose another passive observation. Historical
acknowledgements remain readable and enter a new sixty-second grace period on upgrade.

The signed ledger owns consumed/handled wall-clock timestamps and bounded recovery
steps. After sixty seconds without recovery, a consumed alert can generate at most
two queued, waking follow-ups with new notification IDs but the same original
root/task/attempt/child. An unknown send or an input still queued never creates a
retry. Repeated acknowledgement cannot postpone the existing deadline. Concurrent
observations and reload cannot duplicate the same recovery step. After the cap,
status remains needs_attention with the concrete blocker; it is never called resolved.

Scoped status reads include bounded latest-tool lifecycle, native job and pending
inbox facts. A still-queued follow-up is explicit evidence that another appended
instruction is not recovery. Model instructions require diagnosis, an authorized
cancellation decision, fresh stop verification, then a new native child session
for unfinished work under the same original prompt. No cancellation, termination
or redispatch is automatic. Existing process-stop/safeToRetry fences remain intact.
Cancellation uncertainty within an active recovery episode stays monitored until
stop is verified, instead of silently resolving the stall when cancel was requested.
Actual progress/completion resolves the episode and retracts queued reminders.


An explicit supervisor_cancel also retracts queued user inputs whose leading
private GUI context (or native ocUiTask metadata) exactly matches this task's
original parent/root. Child ancestry is verified first. Foreign, unmarked or
quoted contexts are retained and returned as blockers. Cancellation then repeats
the existing stop observation, so a cancelled child cannot be called safe-to-retry
while its queued instructions or process state remain unverified. No queue is
cleared merely because a timer fired or an alert was acknowledged.
