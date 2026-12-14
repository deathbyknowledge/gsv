# The Adapter Model

Use this page when you want to understand how GSV connects an open-ended set of
external messaging systems to the same durable process model used by the CLI
and Desktop. Discord, Telegram, Slack, WhatsApp, and iMessage are bundled adapter
implementations, not a closed list of transports recognized by the Kernel.

## Why adapters exist

An agent that only lives in a terminal is not very useful as personal
infrastructure. You want to reach the same system from the Desktop, the CLI,
the bundled messengers, and adapters written for services GSV has never seen.

The naive design would be to bundle every external messaging integration directly
into the Gateway. That creates three bad outcomes:

- bigger deploy bundles with more SDK and compatibility baggage
- a larger blast radius when one integration misbehaves
- tighter coupling between message transport code and Kernel routing logic

GSV avoids that by isolating each external integration behind an adapter worker.

## What an adapter does

An adapter is responsible for:

- talking to one external platform protocol
- maintaining any platform-specific connection state
- translating inbound events into normalized GSV adapter messages
- translating outbound GSV replies back into platform-specific format

The Kernel does not need to know how Telegram or Discord work internally. It only
needs a normalized control surface.

An adapter's messaging projection is not automatically an execution target.
Most bundled adapters do not appear in the `targets` shell inventory or the
model's available-target list because they do not implement targetable syscalls.
Slack is the first adapter-backed exception: after personal OAuth and
pairing it advertises a target with read-only `fs.read` and `fs.search`, plus
`shell.exec` containing the provider-owned `slack` CLI. The shell and filesystem
syscalls share live conversation, message, thread, and user resources, with
explicit pagination and bounded search scopes. The `sys.target.*` API and
Machines console remain hardware-oriented and do not administer service-backed
targets.

Messaging has its own two deliberate views:

- `message destinations` is the agent-facing inventory of authorized observed
  conversations where a message can be delivered.
- The native `messenger` command, adapter APIs and the Messengers console expose account connection, health,
  identity-link, and administration state.

This keeps a transport-only Telegram account from masquerading as a capability
environment while preserving the adapter as the platform-specific owner of
delivery. An adapter account may independently provide a target when it exposes
a coherent filesystem, command environment, or other target primitives. The
adapter still owns provider identity, credentials, formatting, retries, and
delivery policy; target routing does not move those concerns into the Kernel.

See [Targets and Capability Environments](./targets.md) for the target-provider
contract and the distinction between peers, adapters, machines, and targets.

## Why deployment names still say `channel-*`

User-facing docs and the interface say **messenger** for a connected messaging app; **adapter** remains the engineering term for the transport that implements it.
Some deployed components and worker names still use `channel-*` because those
are compatibility names in release artifacts and service bindings. Each
adapter's `adapter.json` owns that deployment metadata; the public Alchemy stack
discovers it without a fixed adapter list.

That is a naming artifact in the implementation, not a separate concept.

## Service bindings and trust

Adapter workers connect to the Gateway through Cloudflare service bindings. That
means communication is internal to the deployed Cloudflare application graph,
not exposed as random public webhooks between your own components.

This gives GSV:

- internal-only worker-to-worker communication
- lower overhead than extra HTTP surfaces between your own services
- a clearer separation between transport logic and Kernel routing

Trust is established at deploy time. If the binding exists, that adapter worker
is part of the trusted deployment.

Managed email follows the same transport ownership rule but is not a chat
identity surface. Email Routing delivers `<installation-handle>@<mail-domain>` to
the email Worker. The Worker validates the configured receiving domain and
resolves the handle through Accounts before
addressing its installation-scoped transport Durable Object, persists an exact
retryable copy, and hands the message to the Gateway over a service binding.
The Kernel owns the canonical mailbox, filesystem paths, local user assignment,
and delivery to the owner's Personal intelligence. Receiving-domain aliases for
the same handle share the existing mailbox and its primary address; each message
retains the actual envelope recipient. The adapter deletes its raw
outbox chunks after the Kernel acknowledges durable storage; it retains only
bounded delivery and usage state.

The handoff has two phases. Raw mail is stored first so inference failure never
hides a message. A separate fixed, no-tools summarization call produces bounded
metadata, which the Kernel stores on one deduplicated `mail.received`
responsibility for Ship. The record contains the opaque message ID, receipt time,
bounded summary, category, attention flag, and optional confidence. It omits
separate mailbox identifiers, address fields, display names, subjects, raw headers,
and message bodies. Its title contains only the opaque id, so sender-controlled
summary text enters model context only after Ship explicitly inspects the record.
The summary remains untrusted external context. The adapter marks automatic mail:
an automatic reply (`Auto-Submitted: auto-replied`, such as an out-of-office) or a
delivery report (an RFC 3464 report, or mail from the mail daemon). The Kernel
stores and summarizes it like any message, and the owner's notice rule still
applies, but it creates no responsibility and never wakes Ship. Generated mail,
such as a verification code marked `auto-generated`, stays ordinary. A Gateway
that predates the mark rejects it, and the adapter retries that message until the
Gateway is upgraded. Upgrades preserve historical Inbox
accounts, processes, and mailbox notification fields, but new mail neither consults
nor updates them.

Normalized message and body types live in
`packages/gsv/src/protocol/adapters.ts`. The Worker RPC extension point is
`AdapterService` in `packages/gsv/src/services/adapters.ts`. Every adapter
returns a descriptor for lifecycle, status, activity, pairing, surface, and
media support, plus an explicit target-support bit when applicable. Adapters
call the Gateway's single `serviceFrame` entrypoint for `adapter.inbound` and
`adapter.state.update`. In the other direction, the Gateway calls one
`adapterFrame` carrier with an ordinary correlated `adapter.send` request. The
request is sent only to the exact routed adapter destination; user-state signals
remain an independent broadcast to clients. The descriptor's `send` capability
advertises support; `adapterFrame` is the only outbound carrier.

The canonical adapter identity comes from the trusted `CHANNEL_*` service
binding. A descriptor must agree with that identity and cannot grant its Worker
additional authority. Adding an adapter therefore extends deployment metadata
and provider code rather than a Kernel enum.

A successful `adapterStatus` result is an authoritative account observation. If
the account RPC itself fails, the adapter propagates that failure instead of
synthesizing a disconnected or unauthenticated status; the Gateway retains its
last known state. Autonomous provider state changes use `adapter.state.update`.

Every call in either direction begins with a validated installation context.
The Kernel supplies it from its durable installation identity; the adapter
obtains it from a confirmed human route. Public provider messages and pairing
codes cannot choose an installation or local uid.

Each bundled chat adapter has one operator-owned application. Telegram derives
one peer Durable Object from the authenticated private Telegram identity. Slack
admits the signed event through its installed workspace record, then derives a
peer from that workspace and human author. Discord uses a shared application
connection plus a separate peer for the author's direct-message or server route.
WhatsApp verifies Meta's webhook signature for the operator's WhatsApp Business
number, then derives one peer from the sender's business-scoped user ID, which
Meta sends with every message and sends instead of the number when a person with
a WhatsApp username keeps their number private. A person the adapter knew by
number before Meta sent user IDs keeps that number's peer: the first message
carrying both records the user ID as an alias for it, so later messages reach the
same route even when Meta withholds the number. That holds when the user ID first
came alone and only heard how to connect; a user ID with a connection of its own
keeps it. Replies address a user ID as
Meta's `recipient` and a number as `to`.
iMessage arrives through Sendblue, which doesn't sign its webhooks: the adapter
requires the static secret Sendblue sends with each one, compares it in constant
time before reading the body, and derives one peer from the sender's iMessage
handle, a number in E.164 or an Apple Account email. A message that Sendblue
received as SMS or RCS never reaches a route, since an SMS sender's number can be
forged.
Each peer owns an exclusive route containing the installation, local uid, and a
fresh generation. Inbound records and queued replies retain that generation and
recheck it immediately before crossing the Gateway or provider boundary, so
late work cannot cross a relink. Shared channel or thread output additionally
requires a destination previously observed for that author.

Installation-owned account objects, including the test adapter, always use
canonical scoped names derived from `installationId` and `accountId`. No raw
account name or absent installation context selects a default space. Adapter
alarms and retries recover the exact context from owned state or the peer's
validated active route; they do not depend on a browser hostname.

Historical Discord account objects retain the `DiscordGateway` class and
namespace solely for inspection and deletion. Their original raw-name mapping
is cleanup attribution only. They cannot open a provider connection, send a
message, expose credentials, or resume a historical session. The surviving
`DiscordApplication` class keeps its separate shared namespace and transport.

## Inbound flow

The inbound path looks like this:

1. A platform event arrives at the adapter worker.
2. The adapter normalizes it into a GSV adapter message.
3. The peer Durable Object checks its confirmed route generation and
   sends `adapter.inbound` through the Gateway's `serviceFrame` binding with
   that trusted context, its stable account-scoped ingress `deliveryId`, and an
   optional top-level media body.
4. The Kernel resolves the adapter account and external actor.
5. The Kernel checks the identity link and non-DM activation policy.
6. A private DM updates the owner's last-active linked private destination and
   resolves SHIP or an explicit work override. A shared surface
   resolves its actor/thread-scoped persisted route.
7. Media is streamed into process-owned storage, the canonical conversation input
   is committed, and the Kernel creates the run's directed endpoint before admission.
8. The message is delivered to the routed process with its conversation and
   canonical input-message identities. Unrouted private DMs converge
   on the owner's canonical personal controller without writing a route; an
   unrouted group, channel, or thread starts and binds a separate interactive
   process running as the owner's personal agent.
9. The process runs the normal agent loop. Raw `proc.run.*` activity is inspectable;
   only an explicit terminal `message send` becomes user-visible conversation output.

The important point is that inbound adapter traffic does not create a special
kind of bot runtime. It feeds the same durable process model that the CLI and
Desktop use.

## Outbound flow

The canonical outbound path is:

1. A process sends through the `Send` tool, or `message send` through Shell. Ordinary assistant
   text remains raw Process activity; a bare `yield` finishes without another Message.
2. The Kernel commits the Message to the canonical conversation and selects its
   directed endpoint. Explicit Work, group and contact routes remain fixed.
3. Personal Ship replies follow the owner's latest human message origin across runs.
   Completing a messenger pairing counts as a message from that DM, since the person
   wrote there for the code, so the `adapter.connected` hello lands on it.
   Client activity only refreshes the selected client's idle timer; it never selects
   another destination or revives an expired selection. If that client disconnects or is inactive for five minutes,
   the Kernel uses the owner's last-active linked private messenger destination.
   Other processes do not use this fallback. Each committed message keeps its chosen
   destination through retries, even if the owner's preference changes.
4. The Kernel rechecks the linked actor's destination authority.
5. If the endpoint is an adapter, the Kernel schedules the delivery and sends one
   correlated `adapter.send` request with the exact route, content, and optional
   body. Adapters never receive Process token or reasoning streams.
6. The adapter formats and sends the provider message, then returns the correlated
   response. Its provider ledger deduplicates a replay of the same `deliveryId`;
   the Kernel classifies the response, retries only safe failures, and owns route
   cleanup and terminal Process notices.
7. Other signed-in clients synchronize the canonical message without treating it as
   directed to them.

Again, the adapter is a transport surface, not the place where durable agent
or conversation state lives.

A failed run that a message from an adapter surface started queues one bounded
system notice, in reply to that message, before the Kernel removes its run
route. The notice retains that exact destination and route generation through
the ordinary durable delivery retry path, with a stable delivery identity. It
contains no provider error or private run content and does not create an
agent-authored conversation Message. The failure details remain inspectable in
Process history. Cancelled or superseded runs do not send failure notices, and
connection-only runs do not select a messenger just to report a failure. A run
that no message started, such as a responsibility review that follows Ship to
its fallback messenger or a scheduled run, sends no failure notice either: no
one on that messenger asked for it.

HIL uses the same structured request rather than a prompt-text side channel.
Web, Desktop, and CLI receive `proc.run.hil.requested` as a broadcast signal; an
exact routed adapter receives the same `ProcHilRequest` in its targeted
`adapter.send`. Each surface chooses its presentation: Telegram and Slack use
native buttons, while adapters without secure controls show the requested
action and direct the user to Chat. Opaque request identities are never rendered
to the human or accepted from free-form message text. A button callback is
authenticated and durably correlated inside its adapter, then sent as an
ordinary `proc.hil` request through a Kernel-derived, interaction-scoped
linked-human peer. The adapter service account never receives ambient
`proc.hil` authority, and provider reply threading is not authorization.

An `adapter.send` may also carry one `action`: a label of at most 20 characters
and an http or https address to open. Adapters that declare native actions show
it as a link button: Telegram under the message, WhatsApp as a `cta_url` message
inside the 24-hour window. An address the provider can't open from a button,
media, approval controls and WhatsApp's out-of-window template keep the link as
a line of text under the message, and adapters without native actions always
receive it that way from the shared frame handler. The action is part of the
delivery's content, so a replay with a different action is a different delivery.

An `adapter.send` may also carry `choices`, the replies its message offers: up
to ten short lines. Adapters that declare native choices receive them as such;
every other adapter receives them from the shared frame handler as a numbered
list under the text. Like an action, the choices are part of the delivery's
content. Whatever the person answers, a tap or a typed reply such as "2",
arrives as an ordinary inbound message; choices never carry identity, authority
or a callback.

WhatsApp and Telegram declare native choices. Inside the 24-hour window,
WhatsApp offers up to three choices of at most 20 characters as reply buttons
and up to ten of at most 24 as a list, on an interactive message carrying the
last paragraph; the webhook relays a tap as an inbound message with the reply's
title. Telegram offers them as a one-time reply keyboard, whose tap Telegram
itself sends as the person's message, and the next text message without
controls removes that keyboard, so only the latest message offers replies, as
in Chat. Choices WhatsApp's limits don't fit, choices beside media or an
action, and WhatsApp's out-of-window template list them in the text instead.

An approval for a deleted or inaccessible Process is terminal. The Kernel
preserves the protocol error code, so the adapter resolves the callback as stale
and continues delivering later messages. Temporary transport or service failures
remain retryable; retrying never changes the person's selected decision.

The `message` shell command exposes delivery context and the explicit path for a
separate or cross-channel message. `message current` describes the directed endpoint
and the transport-neutral current-conversation commands. It includes an opaque
destination id when it is an adapter surface only for a later or additional delivery;
`message destinations` lists authorized observed surfaces, and `message attach`
registers files for the next current-conversation message. The `Send` tool, or a literal `message send <<'GSV_MESSAGE'` block, sends without finishing the run
on its directed endpoint, including native clients. `message send --to ... --also` sends a separate message. `--also` is
required for every separate send during an active run,
preventing an accidental duplicate.

`message route` is the process-facing control for persistent group, channel,
and thread mappings. It selects destinations through `here`, opaque GSV ids, or
unambiguous generic labels rather than provider fields, and only accepts owned
interactive processes. The canonical personal process may also set a private
DM to an owned non-personal process when that exact latest DM message started
its current run. This opens an explicitly labeled HELPER;
the human uses `/ship` for the canonical SHIP.
Changing a selection does not change an existing run route: the current Message
stays directed to its origin, while the next inbound message enters the new selection.

Managed outbound email has a separate explicit path because email is a mailbox,
not an observed chat surface. `mail.send` accepts To and Cc recipients, at most
10 in all, and a text body capped at 1 MiB, or `replyToMessageId` to derive the
recipient and threading headers from a message in the caller's canonical
mailbox; `replyAll` also copies the original's other recipients except the Ship
itself. The Kernel derives the sender from the active human owner's mailbox.
`mail send` and `mail reply` expose the same operation through the native
shell; CodeMode exposes it as `mail.send`.

The Kernel owns the canonical outbound intent. It binds a caller-selected or
deterministically derived `deliveryId` to the exact owner, destination, reply
context, headers, and body digest in Kernel SQLite, then stores the text once in
installation-scoped R2. Replaying an exact intent returns its current state;
reusing the id for different content fails closed. The Queue carries only an
`installationId` and an opaque `outboundId` in a version-2 envelope. Older
version-1 references with a fingerprint remain readable during the upgrade. The
email Worker checks Accounts and resolves version-2 metadata through the trusted
Gateway before selecting the Mail owner. That owner claims the canonical draft
and body before contacting a provider. The Kernel retains and republishes queued
intents until an exact terminal callback or retirement, so Queue retry limits
do not own delivery durability.

An installation-scoped email Durable Object owns the delivery ledger, daily
message and byte reservations, claim retries, and completion callback retries.
Each recipient counts as one message against the daily allowance. A draft with
one recipient carries `to` as a string; with several recipients or copies the
Kernel sends `to` as a list with `cc`, which an email Worker that predates
copies rejects as an invalid draft rather than dropping recipients.
It independently derives and persists the expected sender on the first
successful active Accounts resolution. Later handle drift fails closed, and a
mismatched draft is rejected rather than trusting the claimed `from` field.
The sender may use `MAIL_DOMAIN` or an explicitly configured
`MAIL_SENDING_DOMAINS` JSON array, always with the current Accounts handle.
Operators must enable Email Sending for each allowed domain. Receiving aliases
alone grant no sending authority. Existing mailbox addresses and immutable
drafts keep their original sender; a domain promotion can retain that domain
without invalidating pending claims. Handle changes still fail closed.
Each attempt calls Cloudflare Email Sending's raw MIME API at most once, after
the DO durably records it, with the sender and every To and Cc address as the
envelope. The Worker authenticates with `MAIL_SENDING_ACCOUNT_ID` and a
`MAIL_SENDING_API_TOKEN` secret holding a token for that account with the Email
Sending: Edit permission. Missing or malformed credentials pause claims instead
of failing mail. Provider acceptance records `accepted` unless the result shows
that nobody will get the message.
Terminal lifecycle, quota, and draft validation failures before an attempt
record `failed`; recoverable nonactive installation states pause delivery.
An API error that refuses the request before handing it on also records
`failed` and returns the attempt's share of the daily allowance:
`sender_unavailable` for a credential or account problem (HTTP 401, 403 or 404)
and `provider_rejected` for any other refusal. While a sending domain's **Drop
suppressed recipients** setting is off, Cloudflare's default, a suppressed
recipient refuses the whole request this way. With it on, a message whose every
recipient was dropped records `recipient_suppressed`, also returned to the
allowance. A result in which every recipient bounced permanently records
`recipient_rejected` and stays counted. A rate limit (HTTP 429) instead returns
the delivery to claiming for a later attempt with the claim backoff.
A crash, a timeout, a server error, a lost connection, or a malformed provider
result after the attempt records `unknown` and is never replayed, because the
message may already have left the provider boundary. The provider's status,
code, request id and redacted message reach the operator's logs and diagnostic
telemetry; recipients' addresses and the token do not.

The email Worker owns presentation and writes each MIME message itself. A body
is Markdown as written in chat; the Worker sends it as an HTML part and a
plain-text part without the marks, both quoted-printable, with header text
outside ASCII as RFC 2047 encoded words. Email Sending adds the Date,
Message-ID and DKIM signature; a reply threads on the original's Message-ID only
when it is printable ASCII, as headers carry it unencoded. Raw
HTML stays visible text, only web and mail links survive, and images become
links, so a message carries no markup or remote content of its own. When the
Worker claims a draft, the Kernel adds the owner's current display name for the
From line and, for a reply, the original's plain text from the owner's stored
copy with its sender, its date and the owner's timezone. Both are presentation
rather than part of the fingerprinted intent: a reply whose original was
deleted is sent without a quote. An operator may set `MAIL_FOOTER_TEXT`, and
optionally an HTTPS `MAIL_FOOTER_URL`, to add one line under every message,
above any quote. An invalid footer configuration pauses claims instead of
sending without it.

A message with a calendar invite reaches the Worker as a version 2 draft holding
the invite's iTIP method and iCalendar text, which the Kernel has already
checked against its organizer and guests. The Worker sends it as calendar
services do: a `multipart/mixed` message whose `multipart/alternative` part
carries `text/calendar; method=REQUEST` or `method=CANCEL` beside the text and
HTML, followed by the same calendar as an `invite.ics` attachment, both in
base64 so the calendar's own CRLF lines survive. A version 1 draft never carries
an invite, and a version 2 draft always does; a Worker that predates invites
refuses version 2 as `invalid_draft` rather than sending the message without its
invite, so deploy the email Worker before a Gateway that sends them.

Email is an optional operator-composed service. The Humans & Machines graph
supplies the email Worker, Queue, Email Sending credentials, and `mail.send` transport;
chat pairing does not implicitly enable a mailbox.

Existing Mail deployments must follow the [two-stage queue upgrade](https://github.com/deathbyknowledge/gsv/blob/main/deployment/mail-queue-upgrade.md)
before enabling version-2 producers.

Each adapter derives a stable account-scoped ingress `deliveryId` from the
provider's complete event identity, including any provider-specific context
needed to distinguish events. Before link, command, routing, media, or
Process side effects, the Kernel claims a durable receipt for that
id. The actor and surface are recorded for audit and authorization but are not
part of receipt identity, because provider aliases may normalize after the
first delivery. A completed replay returns the stored disposition; a
concurrent replay on the live Kernel observes the active claim, while an
abandoned or post-restart claim is fenced and reclaimed. Checkpoints preserve
staged media plus the stable Process run id, so reconciliation cannot create a
new turn or upload the same media again. Both paths cancel any repeated media body before
staging bytes. A Process admission predating the receipt migration reports
whether that run is active, queued, or already recorded so the Kernel cannot
resurrect a completed run's reply route or typing state.

The adapter owns the handoff until the Kernel reaches a terminal disposition.
Discord, Telegram, and Slack persist reconstructable message-bearing provider
events in the peer that owns the confirmed route before the first Gateway call.
A transport failure or `replayed: "in_progress"` leaves the record pending; the
peer’s existing alarm retries it and rebuilds any media
body from the provider payload. The payload and its earliest alarm are committed
in one storage transaction. An alarm re-arms pending work before retry I/O, so a
worker failure cannot leave a durable record without a wake-up. This uses the
account's existing storage and wake-up mechanism rather than introducing a
second ingress scheduler or blob store.

Command replies use the receipt's stable delivery ids. The
Kernel prepares and completes the receipt with the
exact result. Before provider delivery, the adapter replaces its durable raw
payload with normalized response records. It then passes each response through
the same account-local outbound ledger used by normal sends. A response retry
therefore cannot re-enter the Kernel or renormalize actor identity. A crash
before that transition can replay the stable Kernel receipt without repeating
side effects; after it, a restart replays only the stored response with its
stable delivery id. A response with an expiry, such as a pairing code, is
skipped once it expires, and retry-safe response failures stop after ten durably counted attempts. Completed
Kernel receipts are capped and retained for seven days.

Outbound messages cross the adapter-worker boundary with a stable
`deliveryId`. Committed run Messages, schedule occurrences, and the `message`
CLI derive it before their first attempt. First-party adapter peer Durable
Objects retain a bounded provider-delivery ledger and return a recorded success
without contacting the provider again. Each ledger record also
binds the id to a fingerprint of its exact destination, reply context, text,
media metadata, and binary media bytes. Reusing an id with different content is
rejected instead of being mistaken for a successful replay, and that binding is
retained across retry-safe failures. Only failures known to be safe are
retryable. Multipart receipts retain the accepted part count and partition
format, so an update cannot reinterpret that count and repeat earlier
paragraphs. Unversioned partial receipts retain the first staging format.
WhatsApp keeps a blocked held-message release pending on the triggering
inbound receipt or Kernel delivery, so its existing retry owner can resume
without another user message. Explicit pairing commands retain response
priority and persist a separate release attempt in the same inbound ledger.
Delayed receipts that do not open the 24-hour window leave pending templates
and held messages intact.
Outcomes that may already have reached a provider are reported as
ambiguous and are not replayed; Discord can additionally reuse an
enforced deterministic nonce, while Telegram conservatively uses at-most-once
delivery for ambiguous outcomes, and so does iMessage, whose idempotency key Sendblue
doesn't document how long it keeps. The Kernel retains retry-safe delivery as scheduled work,
shows typing before each attempt and ends the run's acknowledgement after it, and removes the reply route after success or
after a terminal delivery notice is accepted by the Process. The canonical
Message remains in conversation history and its delivery outcome remains
inspectable in Process activity. Approval attempt one is durably scheduled
before Process acknowledges the HIL signal; provider notification failure
therefore cannot clear or fail a pending approval.
Adapter command responses use this same outbound ledger.
The Kernel derives their delivery ids before the
durable ingress claim and returns normalized response metadata. Provider
delivery begins only after the inbound Gateway RPC returns, so it does not make
a re-entrant call into the peer Durable Object that is still reporting the
event. A repeated provider event therefore reaches the account-local ledger
instead of calling a raw platform reply helper.

## Quoted replies

When someone quotes a message on a messenger, the provider usually sends only the quoted
message's id. The Kernel resolves that id so the model can see what was quoted.

```text
adapter.send result   messageIds ──┐
adapter.inbound       messageId  ──┴─▶ adapter_message_refs (Kernel SQLite)
                                       owner, adapter, account, surface, provider id
                                       → conversation, message, sequence, part

adapter.inbound       replyToId  ────▶ lookup ─▶ Conversation.readMessage ─▶ excerpt
                                                                               │
Process history       message.quote ◀─────────────────────────────────────────┘
Model context         [Replying to Ship's earlier message:]
                      > the excerpt

                      the person's reply
```

The map holds references, never text. A row is written for each canonical inbound Message and
for each provider message of a delivered canonical Message. A delivery that split into several
provider messages records every id with its part number, so a person can quote any of them. Only
canonical Messages are mapped: quoting an approval request, a command reply or a notice resolves
to nothing.

An ordinary inbound Message does no read and writes one row. Only a Message with `replyToId`
performs a lookup, which reads one indexed row and then the Conversation, and gives up after two
seconds. Any failure leaves the quote `unavailable`; it never delays admission past that limit or
loses the Message. A lookup matches only the same owner, adapter, account and surface, and rechecks
that the Conversation belongs to that owner. A provider id that is unknown here therefore looks the
same as one recorded for someone else.

Rows are kept for 90 days, and a Kernel keeps its newest 20,000 within that window. The Kernel
prunes them while recording, at most hourly and in bounded batches. Quoted text older than that,
or from before the map existed, is reported as unavailable.

Process history stores the resolved `quote` on the incoming Message, capped at 1,000 characters.
When the person quotes one part of a split Message, the excerpt comes from the matching proportional
position in the text, which is approximate. Media is described by its type, filename and any
transcription, never its bytes or path. The canonical Message keeps exactly what the person wrote.

## Identity linking

External actors are not automatically local users.

GSV uses identity links so that a Telegram, Slack, or Discord actor can be mapped
to a local uid. That mapping is what allows inbound messages to reach the right
process and lets authenticated native callbacks submit an exact pending
human-in-the-loop decision as that linked human.

An adapter whose descriptor declares `pairingLinks`, as WhatsApp, Telegram and iMessage
do, connects people from a link. A signed-in human calls `adapter.pair.create`.
The Kernel mints a single-use code, keeps only its hash beside the owner, their
credential epoch and a ten-minute expiry, and asks the adapter for a link that
carries it. The adapter records which installation offered the code in a claim
keyed by the code and returns a messenger link, such as a prefilled `wa.me`
message, an `sms:` link that opens Messages on the iMessage number with
the message filled in, or a Telegram `start` parameter. The Kernel accepts an
`https:` link, or an `sms:` link to one number in E.164, and nothing a browser
would run. When a message carries the code, the
adapter binds the claim to its sender and calls `redeemAdapterPairing` on the
Gateway entrypoint, which resolves the installation through the directory. The
Kernel checks the hash, expiry and owner, then runs the ordinary confirmation as
that owner. An unknown, spent or expired code connects no one. Connecting with
one code retires the owner's other codes for that messenger, and a credential
change cancels them all. A sender already linked to another Ship or account is
asked to **Move it** or **Keep it** before the adapter redeems. The Kernel
answers a refusal, which the adapter relays to the sender; any other failure
throws, and the adapter delivers the code's message, or the answer to move,
again until the Kernel answers. An expired code starts no connection, but one
the Kernel began before the expiry still finishes on a retry. Processes cannot
mint codes: `adapter.pair.info` gives them a `setupUrl` in Settings to send
instead, so a model never holds a code, and the Kernel refuses inspect and
confirm for these adapters. The `linkedAt` that `sys.link.list` reports appears
only once finalization completes, so a page waiting on its link never shows an
unfinished connection.

Otherwise the adapter issues a short-lived code without choosing a space. A signed-in
human or an authorized process can inspect and redeem it through
`adapter.pair.inspect` and `adapter.pair.confirm`. For a process, the Kernel
derives the active human owner from its registry and honors the process's
capabilities and tool policy. The caller cannot choose an installation or uid.
Redemption commits a generation-fenced route; issuing or inspecting a code does
not interrupt an existing link. Disconnect remains a direct human action.
New links created by processes record the acting account and `humanConfirmed: false`;
they cannot authorize member password recovery. Reconnecting the same identity
preserves an active, same-owner human confirmation, including its confirming uid.
Revoked confirmations cannot be restored by a process.

Cancellation stops a new link before activation. Reconnecting owns completion
from the removal of its old link; a new pairing owns completion from local linking
and remote activation. The Kernel retains that promise through finalization,
even if the caller stops waiting. Credential revocation remains authoritative.

`messenger setup ADAPTER` reads public connection instructions from the adapter.
For an adapter with `pairingLinks`, Ship sends the user its `setupUrl`. Otherwise
the user can paste its code into the conversation; Ship reads that code from a
file through `messenger connect ADAPTER < code.txt`. This uses the existing
pairing operation without a separate UI confirmation protocol or model tool.

Without a link, addressed messages may request pairing, or, for `pairingLinks`
adapters, get a reminder to ask their Ship to connect it, which sends its setup link, at most every ten minutes; they
do not enter a Process. When the operator sets the adapter's `GSV_SIGNUP_URL`,
the reminder first offers that signup page, tagged with `utm_source` set to the
adapter. Signup carries the tag to the new Ship's setup link as `messenger`, and
its first-run screen offers only the way back to that messenger, with the other
choices behind **Other options**. The first message that requested the code is not replayed as agent
input. These platform replies (the reminder, link and move answers, unsupported
message types) come in English, Spanish or Portuguese from what the messenger
reports about the sender, since a sender without a Ship has no language
preference: the Telegram app's language, or the WhatsApp or iMessage number's calling code
(or the country of a WhatsApp user ID). The shared
`workers/adapters/shared/src/platform-replies.ts` owns the texts and accepts
the move answers in any of them. When WhatsApp withholds a message instead of
delivering it (Cloud API type `unsupported`), the reply asks for that photo,
video or message again rather than listing what Ship receives; a withheld edit,
pin or reaction gets no reply, nor does the withheld marker that comes before an
album's photos, which arrive one by one. Disconnect and credential revocation fence the old link immediately;
unfinished exact-generation remote cleanup remains durable retry state.

A private message on the exact retained route of a password-revoked identity
returns `revoked_identity`. Managed adapters respond with their own fresh pairing
code, or with the reminder to make a link; the revoked message never enters a
Process. Removed accounts, unknown routes, and obsolete generations remain fenced.
Redeeming a fresh code or link for the signed-in human or an authorized owned
process releases the retained route before activating its replacement.

Linked group, channel, and thread traffic is not ambient input. The adapter must
set `wasMentioned: true` when the bot was addressed according to that
platform's mention or reply semantics. The Kernel drops other non-DM messages.

## Surface routing

After an actor is linked, a private DM defaults to the owner's one canonical
personal controller. No default route row is stored. At the user's request,
that controller can open a direct line to an existing non-personal process;
the current answer confirms it and the next message enters work. The Kernel
rejects a late handoff if a newer private message or selection won. `/ship`
clears the override immediately and gives the personal controller a typed
return event containing the work PID without mirroring the transcript. Native
HIL callbacks retain the exact Process, run, request, route generation, actor,
surface, and provider-message correlation. The Kernel rechecks the link,
generation, destination authority, human capability, and current pending
request before ordinary `proc.hil` dispatch, which preserves approval
correlation after leaving a work session.

Groups, channels, and threads use actor-scoped surface routes. Their key
includes adapter, account, actor, surface kind, surface id, and optional thread
id. When none exists, the shared surface starts and binds an independent
interactive process running as the owner's personal agent. `message route`
remains available for these non-private surfaces.

This is what lets GSV keep one durable process model while still supporting
multiple external surfaces. Actor scope is important: two linked GSV users can
participate in one shared group or channel without overwriting one another's
process selection or destination authority.

## Media and the filesystem

Adapter JSON carries media metadata, while one optional top-level binary body
carries the bytes. Body-backed items point at contiguous `{ offset, length }`
ranges in media-array order. The body is consumed sequentially with one owner;
failure or cancellation cancels the remaining stream. Current Gateway limits
are 20 items, 48 MiB per item, and 48 MiB total.

Inbound bytes stream through a private Process RPC into one immutable object in
the run-as agent archive. The admitted message carries a revision-bound resource
reference; model context, clients, and outbound adapters resolve that same
reference lazily. A file on a connected machine can travel the other direction
through `fs.transfer.send`; `message attach` retains the exact revision before
the terminal Message is committed. No adapter or conversation layer makes an
additional byte copy.

## Scheduled adapter delivery

`sched add --here` and `sched add --to` have different contracts:

- `--here` creates a process event. When called during an adapter run, it
  captures the current authorized adapter destination, wakes the same process
  later, and routes that future terminal answer back to the surface.
- `--to` creates a direct `adapter.send` schedule. It sends the supplied text
  without running an agent.

The durable destination retains the linked actor and exact surface/thread but
not transient display labels or the triggering message id. Authority is
rechecked when the destination is used.

## Route and ingress schema changes

Kernel migrations v009 and v010 deliberately discard legacy routing rows that
cannot be authorized under the current model. V009 binds run reply routes to
their process and linked actor and clears existing short-lived routes. V010
recreates surface routes with actor/thread scope and adds the triggering reply
id to run routes.

Deploying across this boundary clears existing per-surface process selections
and can remove in-flight legacy reply routes. The next authorized inbound
message observes the surface again. Guessing a migration from a globally scoped
surface to one of several linked users would be an unsafe compatibility grant,
so the cutover is intentionally explicit.

Kernel migration v013 adds the normalized ingress receipt table. The table is
additive, so it does not disturb routes or active runs. Claim tokens fence a
stale request, and durable progress/result checkpoints let a replacement Kernel
resume or reconcile the exact operation before completing the receipt. V014
adds the adapter-owned provider delivery id. During an upgrade, legacy receipts
are reused only when the old actor-scoped identity resolves unambiguously;
ambiguous legacy matches fail closed instead of repeating side effects.

V023 adds the unique per-owner personal-controller slot. V024 adds explicit
`legacy`, `work`, and `surface` route modes: existing private rows drain as
legacy while existing non-private rows remain shared-surface routes. V025 adds
the one-per-owner last-active private adapter destination. Its timestamp-aware
upsert prevents an older provider replay from replacing newer private activity,
and future timestamps are clamped to receipt time so they cannot freeze the
pointer. Every fallback still rechecks the live identity link before delivery.

V035 gives each adapter account an opaque lifecycle identity and records the owner
for whom that account has already been observed connected and authenticated. The
migration backfills this owner-scoped readiness for existing ready human-owned
accounts, so a transport-only reconnect after upgrade cannot look like a newly
connected account.

## Platform-specific quirks stay inside the adapter

Adapters exist partly because messaging platforms are messy.

Examples:

- Telegram verifies a webhook secret and supports private-message pairing.
- Slack separates workspace installation, personal OAuth visibility, and human pairing.
- Discord uses a bot token and long-lived gateway connection behavior.
- WhatsApp accepts a free-form reply only within 24 hours of the person's last
  message and needs approved templates after that.
- iMessage goes through a Sendblue line, which sends files only to someone who has
  written to it, limits the new contacts it reaches each day, and falls back to SMS
  for people without iMessage. It has no buttons, so choices and approvals arrive
  as numbered lists, and the adapter uploads each attachment to Sendblue's file
  store before sending it.
- Platforms differ in media support, typing indicators, group semantics, and peer identity shapes.

Those quirks belong inside the adapter worker, not in the Kernel or process
runtime.

Kernel migration v086 adds `adapter_message_refs`. It is additive, and earlier Messages
simply have no references. Because `adapter.send` results are strictly validated, a Gateway
must accept `messageIds` before an adapter can report one. A deployment composition updates
adapters before the Gateway, so a multi-part delivery in that window is reported as failed even
though it was delivered. Release the Gateway change first when that window matters.

## Adding an adapter

1. Implement `AdapterService` in a separate Worker and return a truthful,
   versioned descriptor from `adapterDescribe`.
2. Keep provider lifecycle and human route state in their owning Durable Objects;
   shared application credentials never become per-space credentials.
3. Normalize stable actor and surface identifiers, and derive one account-scoped
   ingress delivery id from the provider's complete event identity.
4. Persist reconstructable ingress before the first Gateway call and retry it
   with the account's existing wake-up mechanism until a terminal disposition.
5. Implement mention/reply activation for every supported non-DM surface. Set
   `replyToId` only when the person quoted a specific message, not for threading
   or forwards, and return every provider message id from a split delivery.
6. Implement `adapterFrame` by handling targeted `adapter.send` requests and
   returning their correlated responses.
7. Render structured HIL from the request context. Native callbacks, when the
   platform supports them, must use the linked-peer `proc.hil` path. Otherwise,
   present the action and direct the user to Chat; never synthesize approval
   tokens in inbound message text.
8. Use the shared binary-body helpers and common media limits.
9. Exercise DM linking, shared surfaces, media cancellation, reconnects,
   request-bound approvals, duplicate ingress, canonical Messages, and directed
   endpoint routing.
10. Add an `adapter.json` beside the implementation. The release and deployment
   tools discover adapter directories and derive component identity, service
   bindings, entrypoints, Durable Objects, required secrets, and deployment
   order from its single `deployment` field. No alternate singleton entrypoint
   or central adapter list is required.

## Why this matters

The adapter model keeps GSV coherent.

Without it, every external integration would drag platform details into the core
runtime. With it, GSV can treat any provider adapter, the CLI, and the Desktop as
multiple surfaces into the same computer.

## See also

- [Connect a Messenger](../how-to/messengers)
- [Routing Reference](../reference/routing.md)
- [Architecture Overview](./index.md)

Adapter delivery diagnostics travel with failed or ambiguous `adapter.send`
results. The provider owner selects bounded error fields; durable delivery
receipts preserve them across retries, and Gateway reports the terminal failure
stage and redacted details. Message bodies, recipient identifiers and provider
request/response objects are excluded from telemetry.
