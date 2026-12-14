# The Agent Loop

The agent loop is the runtime inside a GSV process. It turns incoming messages,
signals, and queued work into model calls, syscall requests, tool results, explicit
`message send` and `yield` choices, and `proc.run.*` / `proc.changed` signals. The loop is
not tied to one client. CLI chat, browser apps, adapter messages, scheduled work,
and signal watches all converge on the same Process DO model.

Process history is raw execution activity, not the canonical user conversation.
See [Conversations and Process Activity](./conversations.md) for Ship, Work,
message synchronization, endpoint delivery, and retention.

## Process, Not Session

Each agent process is a Durable Object with a SQLite-backed `ProcessStore`.
Kernel SQLite stores process registry data such as PID, uid/gid, cwd,
parent, and state. Process SQLite stores the mutable run state:

- `messages`: process history.
- `pending_tool_calls`: durable tool dispatches from registration through
  terminal result ingestion.
- `message_queue`: FIFO process- and scheduler-origin work received while a run
  is active.
- `pending_hil`: human-in-the-loop tool approval state.
- `process_kv`: process metadata.

History records have five shapes: incoming or committed outgoing messages, model
notes, individual tool calls, typed tool results, and runtime events. Process schema
14 adds `kind` and `payload_json` to the existing `messages` table. Related records
use `group_message_id` to retain the original assistant turn's identity, order,
provider metadata, and lifetime. Outgoing messages are recorded from the confirmed
Conversation commit and deduplicated by its identity.

Runtime producers write event source data with explicit severity and audience.
Queued events retain that data in `record_json`; incoming messages retain their
queue kind, provenance, and canonical conversation identities. Legacy rows are
inferred at the storage boundary without rewriting them during migration or
inventing missing provenance.

The provider renderer, compaction renderer, and public history consumers read
typed records. The captured provider-context fixtures remain byte-identical;
compatibility messages are retained for supported older clients and histories.
Archives and fork imports retain typed records alongside compatibility messages,
and media retention includes every member of a group. Format-2 clients synchronize
complete groups using durable history revisions and reset detection. See
[Process History](./process-history.md) for record identity, rendering, and cursors.

The Kernel delivers frames to the Process DO through `recvFrame`. Direct clients
append canonical input with `conversation.send`, which privately admits the same
interaction to its handler Process. Adapter ingress follows the same Kernel-owned
conversation path. `proc.send` remains the Process admission primitive and handles
background-origin work, `proc.history` reads raw Process activity, `proc.reset`
archives and clears that activity, and `proc.kill` optionally archives it before
wiping the Process. None of those lifecycle operations deletes canonical messages.

## Message Lifecycle

A normal user message follows this path:

1. The Kernel authorizes the direct client or adapter, appends the canonical user
   message, and selects the conversation's handler Process.
2. Before Process admission, the Kernel installs the run's directed client or
   adapter endpoint. It then forwards the interaction through `proc.send` or
   `proc.adapter.deliver` with the conversation and input-message identities.
3. The Process appends its raw user-input activity immediately. Media preparation proceeds
   in the background and generation waits for it.
4. If no run is active, the Process creates `currentRun` and schedules a
   near-immediate `tick`.
5. If a direct user run is active, its outstanding tool calls receive terminal
   interruption results and the new run supersedes it. Process- and
   scheduler-origin work remains FIFO in `message_queue`.
6. The scheduled tick continues the agent loop without keeping one long request
   open.

An unnamed spawned task publishes a bounded fallback title immediately and
uses `ai.text.generate` in background to replace it with a concise title derived
from the first admitted message. Explicit process labels opt out. Title
generation is independent of the task run: failure retains the fallback and
never delays message admission or model execution. The generated result remains
scoped to the source history generation, so a reset or process teardown
cancels its provider request and invalidates any late output.

Ticks are deliberate. Each loop iteration is scheduled through the Durable
Object scheduler so long agent work can cross request/subrequest boundaries
cleanly.

## Prompt Assembly

On the first tick for a run, the process asks the Kernel for its runtime inputs
at once:

- `ai.config` resolves provider, model, reasoning, output limit, system context
  files, approval policy, and context byte budget.
- `ai.tools` returns the syscall tool schemas visible to this process and the
  accessible online devices, including owner-authored device descriptions.
- `ai.context` returns what the prompt is built from: reachable targets, ready
  MCP servers, system context files, the Ship or Crew context, the skill index, the Ship's address, and
  the managed mailbox. Every later tick asks for it again.

The process then assembles a system prompt from explicit context providers in
this order:

1. **System context** from `config/ai/context.d/*.md`.
2. **Ship or Crew context** from `config/ai/{ship,crew}/context.d/*.md`, for a
   process running as the personal agent or its Crew account.
3. **Home context** from `~/context.d/*.md`, backed by the user's ripgit home
   repository with R2 fallback.
4. **Owner context** from the human owner's `~/context.d/*.md`, for a process
   running as an owned agent account.
5. **Available skills** from the built-in `/sys/skills.d` and layered home
   `skills.d` directories. This is a compact command-oriented index only; full
   `SKILL.md` bodies are read explicitly with `skills show <skill>`.

Standing context from the first four renders grouped by file name, with each
name's layers in this order; see [Context Files](../reference/context-files.md).

Skill discovery reads the read-only built-in skills, then the owning user's
home `skills.d`, then the run-as agent's home `skills.d` when that account is
distinct from the owner. The built-ins ship with the Gateway, so a home that
cannot be read never hides them: the prompt keeps them beside the home skills
the process last observed, including those of the epoch a compaction closed.
The prompt uses a configurable compact skill index (`summary`, `names`, or
`off`) and tells processes to start unfamiliar work with
`man --search -- '<plain-language goal>'`. That live search returns exact next
actions such as `skills show`; long source paths and full skill bodies are not
embedded in standing context.

Built-in skills are bundled into the gateway and served read-only at
`/sys/skills.d` to every process, so a deployment updates them everywhere at
once. Their names are reserved. Before prompt skill discovery, the gateway
removes earlier copies of built-in skills from the homes the process reads, once
per account and Kernel lifetime; an edited copy is kept under a new name.

The rendered standing prompt belongs to the live context epoch and may be reused
across ordinary runs. Resolved model config, tool list, and approval policy are run
state. Before each provider turn, Process snapshots current target availability,
ready MCP servers, date and timezone, and the skill catalog. Changes after epoch
creation are appended as ordered GSV events alongside responsibility changes; they
never rewrite that epoch's prompt. Routable tool schemas remain stable and direct the
agent to `targets list` instead of embedding the current target ids.

Managed mail completion creates a Kernel responsibility rather than injecting a
separate mail event into Process history. Its stable title contains only the opaque
message id. Bounded classification metadata and the summary are stored in the
responsibility details with `contentTrust: "untrusted"`; exact mail remains in the
mailbox. The Ship first sees only the responsibility title in its frozen baseline or
an ordered ledger transition and must deliberately inspect the record and mailbox
before acting. Mail therefore uses the same ordinary Ship loop, tool surface, yield
rules, and responsibility lifecycle as other unresolved work. If the owner has
disabled the `mail.received` responsibility source, mail remains durably stored and
classified but does not create ledger work or wake Ship. Automatic replies and
delivery reports are handled the same way regardless of that setting.

Endpoint routing does not alter that standing system prompt. The first
model-visible message that owns a run, and the next such message whenever its
delivery semantics change, receives a concise chronological annotation such as
`[Directed endpoint: this Telegram direct message.]`. It appears
beside the existing `[From: ...]` annotation without changing the stored
message. A route-less run names the GSV process history instead. A
non-distinct runtime event that joins an active run is
only annotated with its source; it does not change that run's directed endpoint.
This keeps prior provider input byte-stable when a later message arrives from
another client or adapter, preserving prefix-cache reuse.

## Model and Tool Cycle

Each tick builds a `pi-ai` context from the system prompt, stored messages, and
available tools. MCP tools are not expanded into the direct model tool surface;
processes use them intentionally through CodeMode's generated async functions
or the native shell `mcp` command, both of which dispatch back through
`sys.mcp.*`. CodeMode keeps a fixed tool description and exposes ready MCP
function names and schemas through the runtime `mcpTools` array. Processes first
return a compact index, inspect the selected schema on demand, and then call its
generated function. Generated functions unwrap MCP result envelopes inside
CodeMode, while the underlying syscall path still preserves the raw MCP response
for shell and low-level callers.

The process calls the configured generation service with `sessionAffinityKey`
set to the PID.

Empty responses, reasoning without a final answer, and malformed tool-call text
use the existing three-attempt retry budget before trying the next configured
model. A normal provider stop does not make an unusable response successful.
Cancelled or superseded runs do not start fallback requests. Cloudflare RPC
stream disconnections, lost network connections, and inactive-object connection
closures use the same three-attempt budget. Each retry has a fresh inference
identity; incomplete responses never execute tools. This recovers interrupted
delivery by generating again, not by replaying previously committed actions.

After classifying a generation failure and selecting a fallback, the Process
limits the new fallback diagnostic to 4,096 characters (UTF-16 code units),
including a truncation marker that records the original length. The same preview
is announced and retained as `metadata.fallback.reason`; provider and model
identifiers remain separate fields. Classification uses the original error.
Existing history and imported diagnostics retain their full stored values.

The model response can contain text, thinking blocks, and tool calls:

- Text, reasoning, and tool-call blocks are raw Process activity. They are emitted
  through `proc.run.output` / `proc.run.stream` only to the run owner and clients
  that explicitly called `proc.observe`.
- Assistant text, thinking blocks, and tool calls are stored in the `messages`
  table.
- In a human-facing run, the `Send` tool commits one canonical user-visible message and any files it
  names in `attach`, a path on the cloud home or `target:path` for a file on a place, along with media
  registered by `message attach`: `text` alone sends and the run continues, allowing multiple
  exactly-once messages from one run; `text` with `yield: true` sends and finishes without another
  generation; `yield: true` alone finishes without another Message, whatever the turn narrated as
  assistant text, since that text is Process activity and never a reply. A direct Shell call with a literal
  `message send <<'GSV_MESSAGE'` block, `yield`, or `message send ... && yield` is the same action as a
  command, for people, scripts, and the model alike.
- A message that asks something can offer `choices`, up to ten short replies, or `--choice TEXT`
  repeated on `message send`. Tapping one sends its text as the person's next ordinary message, so the
  run that answers it reads a tap and a typed reply alike; the person can always write anything else.
- The originating client receives `message.started` and `message.delta` while the model is still
  writing a Send's `text`; a Shell `message send` streams once the Process validates it. Adapters
  wait for `message.committed`.
- Ordinary assistant text in a human-facing run that stops without yielding causes a `[GSV EVENT]`
  correction that names `Send`. The tool set is part of the cached prompt prefix and never changes
  between turns, corrections included. After three omissions the run ends with an inspectable bounded
  error, and the person receives a short notice that a reply was written but not sent, rather than
  silence.
- A rejected message or run-control command gets five correction attempts. Delivery failures use a
  separate three-attempt budget and tell the model to retry the exact same message command.
- If there are tool calls, the process evaluates approval rules and dispatches
  each allowed call as a syscall frame.

The exact tool names included in each generation request are persisted with the
run. A returned tool call may be registered or executed only when that exact
name was offered for that generation. Calls fabricated by a provider, including
`Shell` or `CodeMode`, are never registered, approved, or dispatched. They are
still preserved in assistant history with synthetic terminal tool results so
provider history remains structurally valid and the next model turn can recover
instead of silently completing or hanging.

The model sees a fixed surface of eight tools. Seven are syscall-backed: `Read`, `Write`, `Edit`,
`Delete`, `Search`, `Shell`, and `CodeMode` map to `fs.read`, `fs.write`, `fs.edit`, `fs.delete`,
`web.search`, `shell.exec`, and `codemode.exec`. Search is offered when the caller has
`web.search` and either a native search service or an accessible online search target;
filesystem search remains available through Shell commands and CodeMode `fs.search`.
Each run stores its tool-to-syscall routing with the offered schemas; already-active filesystem
Search calls and legacy history keep their original meaning across an upgrade.
The eighth, `Send`, is the run control as a tool and
backs no syscall; it is offered to human-facing runs only.

The message and run-control commands are Process-owned Shell intrinsics, the same actions as `Send`
in command form. They do not require `shell.exec` approval, target a device, or enlarge the composable
tool surface. An explicit `message send --to ... --also` remains an ordinary approved shell operation
for additional or cross-channel delivery.

`CodeMode` remains the programmable tool for multi-step orchestration. It can
call `fs.*`, `shell.exec`, and connected MCP tools as generated async
functions.

Routable tools require a `target`. `target: "gsv"` runs the native Kernel
implementation; a device id routes the same syscall to that connected device.

The Process DO does not execute device work itself. It registers the pending
call, sends the request to the Kernel, and waits for a response frame. The Kernel
either handles the syscall natively, forwards it to another Process, or routes
it to a device driver.

## Tool Results and Continuation

When a response frame arrives, the process resolves or fails the matching
`pending_tool_calls` row. Each execution that emitted `proc.run.tool.started`
also emits a best-effort `proc.run.tool.finished` when that durable dispatch
first reaches a terminal outcome. Both signals share the unique dispatch
`executionId`; the terminal signal contains only process/run identity, provider
call identity, outcome, and timestamp—not arguments, output, or error content.
Clients deduplicate by `executionId` and recover missed terminal events from
persisted history. Once all pending calls for a run are resolved, the process
schedules/continues the loop:

1. Completed syscall results are appended as `toolResult` messages.
2. `proc.changed` tells clients to refresh persisted history.
3. The model is called again with the updated message history.
4. Background-origin queued messages are promoted as separate runs after the
   current run finishes.

This repeats until a human-facing run yields. A `Send` without `yield`, or `message send` alone,
commits a Message and continues the loop. A bounded IPC call omits the human-delivery instruction and finishes when the worker
returns ordinary assistant output; that output becomes its caller result.

Tool result content is stored as text. Non-string syscall output is JSON encoded
for model history.

## Human-in-the-Loop Approval

Every process runs under its human owner's
[approval policy](../reference/configuration.md#tool-approval-policy): rules
that match a syscall and the target it runs on. A run takes the policy when it
starts. A call that would ask first reads the owner's current policy from the
Kernel, so a rule added by **Always allow** on another process applies before
this one prompts. If that read fails, the run's own policy stands and it asks.

Approval outcomes are:

- `auto`: emit `proc.run.tool.started` and dispatch the syscall.
- `deny`: append a synthetic tool error.
- `ask`: store `pending_hil` and emit `proc.run.hil.requested`.

The run pauses while a HIL request is pending. Web, Desktop, and CLI receive
`proc.run.hil.requested`; an exact adapter route receives the same structured
request in `adapter.send`. Decisions resume through `proc.hil` with the exact
pending `requestId`. Each peer owns presentation.
Telegram and Slack render native controls; adapters without controls use a
safe handoff that shows the action and directs the user to Chat. A native
callback is bound durably to the exact request, linked actor, route generation,
surface, and provider message before its controls are exposed. The provider
`replyToId` remains threading metadata, not authorization.
Interactive and background processes both pause durably when a policy asks.
Background children inherit the spawning run's human approval route, while the
pending request remains inspectable and actionable from Process activity even
when that endpoint disconnects.

The Kernel broadcasts an admitted HIL request to connected user clients and,
when an adapter route exists, schedules a targeted `adapter.send` carrying that
same structured request. The adapter returns a correlated provider outcome; its
delivery ledger makes a Kernel retry with the same id safe. A callback uses a
Kernel-derived, interaction-scoped linked-human peer for ordinary `proc.hil`;
the adapter service account has no direct approval capability. Notification
failure never rolls back or clears `pending_hil`.

## Queueing and Abort

A process handles one run at a time. A new direct user message supersedes the
active run. Every outstanding provider tool call receives a terminal error
result before the new user message is appended, so provider history remains
valid. Process- and scheduler-origin messages do not preempt; they remain FIFO in
`message_queue` and are promoted as distinct runs.

`proc.abort` applies the same logical cancellation to the current run without
starting a replacement user turn. Pending HIL state is cleared,
`proc.run.finished` is emitted with `status: "aborted"`, and the next queued run
is promoted. An optional expected `runId` makes stale abort requests harmless.
Late tool responses are ignored after their durable dispatch row is cleared.

## Media Handling

Incoming media and image-bearing tool results are stored outside the message
table in R2. New message boundaries carry revision-bound resource blocks; the
Process retains external sources once in the run-as agent's immutable archive.
Before a model call, it includes the actionable path in attachment text and
hydrates stored raster images into native image content blocks. Hydration runs
newest first and stops at 8 MiB of image bytes per context, the size the
inference worker can hold, so older images keep only their attachment text and
any description. Audio, video, vector image, and document media retain the same
reference alongside transcript or descriptive fallback text.

For the supported upgrade path, legacy tool-result rows that contain a typed
image inside JSON text are reconstructed as image blocks with the encoded bytes
removed from their text block. New results always use resource references.

The `/var/media` filesystem mount is read-only and checks process ownership
instead of relying on R2 object metadata. Root, the process itself, and sibling
processes owned by the same user can read or stream a file; other users cannot
enumerate or open it. Media is deleted when the process is reset or killed.

## Signals and Background Work

Processes can also wake from watched signals. When a watched signal is delivered,
the process appends a system message describing the signal, watch state, source
PID, and payload. If no run is active, it starts a run. This is how automations
and other system events can feed work into the same agent
loop without pretending to be user chat.

## Checkpointing and Archives

Reset and kill can archive non-empty process history under the run-as identity's
home process directory before clearing live Process storage.
Live process media is deleted from R2 after referenced bytes have been promoted
to immutable media objects under the run-as agent's home and archive records
have been rewritten to those durable keys. `proc.fork` can initialize a new
process from committed history without sharing live run, queue, tool, or HIL
state with the source process.

## Failure Behavior

The loop treats failures as process events rather than hidden transport details.

- Generation failures are appended as system messages and emitted as
  `proc.run.finished` with `status: "error"`.
- Unknown or unoffered tool names become synthetic tool-result errors without
  being registered or executed.
- Denied or unapproved tools become tool-result errors visible to the model.
- Kernel/device routing errors are stored as failed pending tool calls and fed
  back into the next model call.
- Stale scheduled ticks are ignored when their run id no longer matches
  `currentRun`.

This keeps the model's history aligned with what actually happened. If a syscall
failed, the next model call sees that failure as a tool result and can choose a
different approach.

## See also

- [Process IPC and Scheduler](./process-ipc-and-scheduler.md)
- [Context Compaction & Memory](./context-compaction.md)
- [Guides](../how-to/)
