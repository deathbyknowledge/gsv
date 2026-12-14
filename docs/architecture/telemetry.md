# Telemetry

GSV exposes an optional, provider-neutral telemetry seam for deployment
operators. The open-source runtime does not select an analytics vendor and
emits no telemetry unless the deployment explicitly enables and consumes it.

Telemetry records describe committed outcomes at the subsystem that owns the
operation. For example, the Process reports a finished run after its terminal
state is durable, the Kernel reports a Message after the Conversation accepts
it, and managed inference reports a request after its reservation settles.
Callers must not synthesize success events before those boundaries.

## Privacy contract

The public schema in `@humansandmachines/gsv/telemetry` is the complete
allowlist. Each event has a closed property schema; there is no arbitrary
metadata field. Records may contain:

- event names, bounded categories, timings, outcomes, and aggregate counts;
- the trusted edge's coarse, two-letter IP country code after an owner's
  successful sign-in, without the address or location coordinates;
- content-free inference failure categories, lifecycle stages, retryability,
  HTTP status codes, and workload classes;
- bounded, redacted exception names, messages, stacks, immediate causes, provider
  codes and request IDs on supported operational failure events;
- the installation identity needed by a deployment-owned consumer to derive a
  pseudonym; and
- a random event id and occurrence time for idempotent export.

Model-metadata lookups also carry a fresh random lookup id solely to correlate
the Gateway, Inference and Accounts timings for that lookup. It is not a Process,
run, message or inference-generation identifier.

Inference clients similarly create a fresh diagnostic id, independent of durable
request and Process identities. The same id follows Gateway → execution → funded
inference, appears in retained failure details, and joins client outcomes to
managed request and provider-attempt telemetry. It is optional across RPC for
rolling upgrades; invalid diagnostic input never prevents inference.

Records must never contain prompts, conversation messages, tool arguments,
media, credentials, contact or channel identifiers, request/response bodies or
arbitrary SDK error objects. The shared diagnostic extractor selects error fields
and scrubs common credential formats, URL credentials/query values/fragments,
email addresses and user home paths. Message/cause text is limited to 2,048
characters and stacks to 8,192; JSON response messages retain only their selected
error message. The exporter repeats this scrubbing. This is best-effort redaction,
not a guarantee that arbitrary application text is safe: producers must never
put user content into exceptions intended for export. Invalid records are rejected without affecting user work.
Managed telemetry does not export Process traces or conversation activity.

Managed inference reports every admitted logical request at its terminal owner
boundary. Failed and abandoned requests include a provider-neutral failure kind
and stage alongside available redacted exception diagnostics. The provider HTTP status is included when
one was observed; network, timeout, policy, admission, protocol, and settlement
failures remain distinguishable when no response existed. Workload classes let
operators separate interactive, background, delegated IPC, compaction, Kernel,
and mail-intake reliability without exposing a durable process or request identifier.
After a user cancels or supersedes a generation, a retryable RPC failure while
aborting the old executor is recorded with outcome `cancelled`, including its
diagnostics. An unexpected cleanup error or an active generation failure still
records a failure.

Retryable provider attempts that fail before a fallback route takes over are
reported separately, so a recovered outage or rate limit remains observable
without turning the logical request into a failure.

`inference.metadata.finished` measures configuration lookup separately from
generation: each participating component emits its own elapsed time and outcome.
Gateway distinguishes cache hits, misses and deadline expiry, and records a
failed or expired lookup even though the run continues without it; Accounts can also
report D1 SQL execution time and automatic retry attempts when provided by D1.
The difference between these timings helps locate waiting between components;
it does not by itself prove a platform fault. No provider/model names or error
text are included. Lookup correlation is optional on the RPC contract so older
clients and services remain compatible during rolling deployments. Missing or
invalid diagnostic context never prevents metadata resolution.

Operational telemetry and product analytics are separate purposes. A managed
consumer derives unrelated pseudonyms for the two streams with different HMAC
keys. This makes an operational installation series useful for reliability
without giving the backend a shared installation join key for the product-usage
series. Product events are personless: they do not create or update user
profiles. Product funnel measurements are taken inside the Gateway and exported
only as durations, booleans and closed categories; they carry no Process, run,
message or conversation identifier, so a backend can relate them to each other
only through the product pseudonym and time, never to an operational record.

## Deployment boundary

Producers emit one structured record only when `GSV_TELEMETRY_ENABLED` is set by
their deployment. A deployment-owned log consumer may accept those records and
export them to a backend. It must validate the shared schema,
verify that the producing Worker is allowed to emit the claimed component, and
discard surrounding application logs, request bodies, headers and traces.
A consumer may also extract platform failure categories, timings, keyed exception
fingerprints and the same selected, redacted exception fields from invocation
exceptions or platform-provided console Error metadata. Free-form console context
is not exported.
Because the transport record carries an installation ID until the consumer
pseudonymizes it, a telemetry-enabled deployment must not persist producer
console or invocation logs. `GsvRuntime` applies that non-persistent
observability policy when the telemetry seam is enabled unless the deployment
explicitly supplies a different policy.

A deployment can attach a log-forwarding consumer that translates operational
records and product records for its own observability backend. Backend
knowledge and credentials stay in that deployment, not in GSV core. Self-hosters
can leave the seam disabled or attach a consumer for their own backend.

## Coverage and failure boundaries

If an Accounts call fails during setup authorization, activation, or recovery,
Gateway emits `installation.setup.failed` with a diagnostic ID, the stage,
an allowed error type, and duration. When Accounts can't prepare a self-service
signup, it emits the same event at the `activation` stage and keeps the cause in
that signup's provisioning record; the person sees the diagnostic ID as the
reference. A setup step that fails after the request is
accepted, such as a filesystem write while the home is laid out, emits the same event
with the `setup` stage and the step's name. Either way, the response includes the
diagnostic ID. The person can retry a failed step with the same credentials: a step
before the account is written runs again, and once the account exists the retry
provisions the personal agent and machine token again and sign-in lays out the home.
A refused request, such as an invalid username, is answered with its reason and
records nothing. The latest cause is retained only in the Kernel's private
`managed_setup_failure` KV record, bounded to 8,192 characters for operator
inspection; exception text never enters the response or telemetry.

Email sign-in follows the same rule. When starting or redeeming a sign-in fails
for a reason other than a refused code, Gateway emits `account.signin.failed`
with a diagnostic ID, the call (`start` or `redeem`) and an allowed error type,
and the answer carries the same ID. The latest cause is kept only in the
Kernel's private `email_sign_in_failure` KV record, bounded to 8,192
characters. A refused code, or a Ship without email sign-in, records nothing,
and neither the record nor the event includes the email.

When a home's skills cannot be read for the prompt, Gateway emits
`skills.index.failed` with a diagnostic ID, an allowed error type and the
duration. The cause is logged under the same ID; the event never includes it, a
path or a skill name. The prompt keeps the built-in skills, so the run continues.

ripgit answers an error that escapes its Worker or a Repository object with
`500` and a JSON body that names the failure kind, a fresh diagnostic ID and the
cause, bounded to 1,024 bytes. It logs the whole cause as an error, and the same
ID on the line after it, so a consumer's error fingerprint groups failures with
the same cause. When telemetry is enabled, it also emits `ripgit.request.failed` with the ID, a closed
route class such as `apply` or `git-upload-pack`, the kind and the duration. The
record never includes the cause, a path or a repository name. Each failure is
reported once, where it happened: the Worker passes on a Repository object's
answer instead of reporting it again. Requests that carry no installation, such
as the operator's deletion and discovery calls, record nothing until they reach
the installation's repository index. The Gateway's ripgit client keeps the
cause, kind and ID in the error it raises, so a setup step that fails in ripgit
leaves all three in `managed_setup_failure`. Anything that leaves the
installation gets only the kind and ID: the public `/git/` proxy answers any
`5xx` with `Repository request failed (<kind> error, reference <id>)`, or
without the parentheses when ripgit did not diagnose it, and deletion errors
add them after the status.

The component allowlist includes Gateway, Accounts, Inference, Search, Mail,
ripgit and Instances.
Event ownership is validated as well as the producing Worker: a mail producer
cannot emit an inference or activation event. The deployment must wire both the
producer switch and tail consumer; schema support alone does not export anything.

`GsvRuntime` attaches an enabled tail consumer to Gateway and ripgit, sets
`GSV_TELEMETRY_ENABLED` on both and keeps their logs unpersisted. The instances
Worker is composed by its operator, whose deployment does the same for it.
`GsvAdapterWorker.tailConsumers` lets operators include adapter platform failures
without granting those adapters ownership of another component's application events.

When deployment telemetry is enabled, `ship.owner.connected` reports Cloudflare's country code after a personal human
successfully authenticates over WebSocket and passes the final credential-epoch
check. The code comes only from `request.cf.country`, never from headers, the
sign-in frame or an adapter's server address. Unknown and Tor country values are
omitted. The pending WebSocket attachment carries the code across hibernation;
the connected attachment drops it. Root, machine and service sign-ins do not
report an owner's country. Reconnects can update the observed country, which is
an IP-based estimate and may reflect a VPN rather than residence or signup
location. No database, migration or historical country backfill is involved.
Device timezone is not part of this event. Deployment consumers must use this
explicit country rather than geolocating their own export request.

- Gateway: terminal runs, compaction completion and failure stage, delegation,
  committed messages, target/adapter connection and adapter transport outcomes.
  `delegation.finished` distinguishes `aborted` child runs from `failed` work,
  including when completion delivery is recovered after a Kernel restart.
  Terminal adapter delivery failures report the route/media/adapter stage,
  redacted error detail and available provider codes/status/request ID. The
  adapter owns provider interpretation; diagnostics survive its durable delivery
  receipt and the canonical `adapter.send` result, including ambiguous outcomes.
  `adapter.quote.resolved` reports whether a quoted reply's lookup resolved, was
  unmapped, was unavailable, failed or timed out, with its duration and never its text.
  A committed Ship reply also carries a closed `platform` class for the surface
  that receives it: `web`, `phone`, `tablet`, `desktop`, `cli`, `telegram`,
  `discord`, `slack`, `imessage`, `background`, or `other`. The Kernel derives it from the
  reply route pinned for that message, so it names the client or messenger the
  reply was delivered to; the reported peer platform string and adapter name
  never leave the Gateway.
  The onboarding funnel adds the person's side of the conversation.
  `ship.message.received` reports an owner's own message to Ship when the
  Conversation accepts it, with its source (`client` or `adapter`), the same
  closed platform class, and whether it carried text or media; a direct
  `proc.send` and replayed adapter receipts are not reported. The first message
  a run commits after such a message carries `replyMs`, measured from the moment
  the Process received the message to that commit, so it includes queueing,
  media handling and retries but not the messenger's own delivery to the
  Gateway. `conversation.reply.failed` reports a run a person's message started
  that ended in `error` or `aborted`, in any Ship or Work conversation, with a
  closed failure category (`generation`, `context`, `media`, `no_send`,
  `command`, `delivery`, `runtime`, `superseded`, `cancelled`, `killed` or
  `other`), whether it had already replied, and its duration; the reason and
  cause stay in Process history. `onboarding.welcome.activated` reports the
  welcome responsibility opening for an owner, which happens at their first
  sign-in from any client, or at their first message if that reaches the Kernel
  before a sign-in does; later sign-ins do not report it again.
  `onboarding.welcome.delivered` reports the first Ship message accepted after
  it, once per owner, with the time between them, so it measures first sign-in
  to Ship's first message. `onboarding.welcome.finished` reports the welcome
  responsibility being resolved or cancelled, once per owner, with the time
  since it opened and a closed outcome: `connected`, `messenger_declined` or
  `declined` as the welcome names them, `cancelled`, or `other` for anything
  else Ship or the person recorded. The resolution itself stays in the ledger,
  and a welcome nobody closes reports nothing. The Kernel keeps the three marks
  in its private `initial-onboarding` record, so an owner whose welcome predates
  the record is never reported.
  Choices are reported by count and position, never by their words. A Ship
  message that offers them carries `choicesOffered`. A person's message that
  follows one carries the same count and, when it takes a choice, `choiceTaken`,
  its position counted from 1; other words leave it out. A message takes a
  choice by its own words, which is what a tap sends, or by its number where a
  messenger wrote the choices as a list. The Conversation decides this when it
  accepts the message, so every client and messenger is measured the same way.
- Accounts: activation and attribution. `installation.attributed` is reported
  once, by the request that first reserves a self-service signup's Ship, under
  the same pseudonym as `installation.activated` and the Ship's later Gateway
  events, so signups, activations and first messages break down by the same
  properties; a replayed or resumed request reports nothing again, and a Ship
  an operator created or reset never passes through it. The properties are a
  closed placement class (`hero`, `final-call`, `example` or `other`) and, for
  example cards, a closed example id, plus the campaign's `utm_source` and
  `utm_campaign` as `utmSource` and `utmCampaign`; `origin` is `invite` when the
  signup followed another Ship's invitation link and Accounts resolved the Ship
  it named, `website` when the link carried a placement, `campaign` when it carried only
  a campaign tag, otherwise `direct`. The same request reports
  `contact.invite.signup`, with no properties, under the inviting Ship's own
  pseudonym, so invitations that became Ships count for the inviter there.
  Neither record names the other Ship: the two series share no key, and
  Accounts keeps no record of who invited whom. Both leave the same request,
  so a reader of the raw stream could pair them by time; the breakdowns need no
  pairing, and the operator's own deployment is the only reader. The signup page reads the placement slugs from the signup
  link's fragment and the campaign tags from its query, keeps them in its own
  signup state until the space request and takes them off the URL; a reload
  keeps them, and only a link carrying its own replaces them. A messenger's
  reply to someone without a Ship tags its signup link with `utm_source` set
  to the messenger (`whatsapp` or `telegram`). The owner
  API bounds every value to one slug shape and classifies the placement and
  example into the allowlist, so an unknown slug becomes `other`, a campaign
  tag outside the shape is dropped, and the raw string never enters a record.
  Campaign tags are the operator's own names for an ad or a post, not a
  visitor's; the click ids and other tags on the link stay out. Accounts keeps
  no copy: the record is the only one. This is not a full signup funnel;
  anonymous invite/email steps intentionally do not invent an installation
  identity or export addresses.
- Accounts: what became of an activated Ship. `installation.restricted` and
  `installation.unrestricted` are reported when an operator suspends or
  reactivates a Ship, and `installation.retired` when an operator reset or an
  account deletion retires one. Each carries no properties and uses the same
  pseudonym as the Ship's `installation.activated`, so a count of activated
  Ships can leave out the ones that are suspended or gone; a Ship's latest
  record is its state. A change that is repeated reports nothing again, and a
  Ship that was never activated reports nothing when it is retired. No reason,
  operator or deletion step is included. A reset's replacement is a new
  installation with its own activation.
- Inference: logical terminal outcomes, cost/tokens, provider attempt failures,
  workload and failure stage, plus entitlement-refresh health.
- Gateway, Inference and Accounts: correlated model-metadata lookup outcomes and
  timings, including failed lookups before generation admission.
- Gateway and Inference: `inference.client.finished` records service acquisition,
  request dispatch and stream completion, including pre-admission exceptions,
  cancellation, deadlines and failed abort RPCs. Error names and Cloudflare RPC
  flags accompany the selected redacted error fields. Full causes stay in the
  owning Process history, correlated by the diagnostic ID. Returned generation
  errors are recorded as `generation.error`, separately from empty model output.
- Search: admission rejection, cancellation, provider/settlement failure and
  completion, latency, result count and whether the provider confirmed cost.
- Mail: accepted, duplicate and rejected intake; terminal outbound acceptance,
  failure or unknown delivery; deferred processing; entitlement-refresh health.
- Entitlements: `entitlements.refresh.finished` reports whether a cache refreshed,
  found Accounts unavailable or refused its answer. A refused answer names the
  reason: `schema`, with the first failing field's path and Zod issue code, or
  `installation-mismatch`. Allowance values and installation IDs from the answer
  stay out; the same reason is the cause of the caller's allowance error.
- ripgit: unexpected request failures by route class and failure kind, joined to
  the caller's error by diagnostic ID.
- Instances: cloud browser timings. `browser.save.finished` reports each save's
  outcome, what started it (a finished handoff, a stop, expiry or a request),
  its duration, and how many sites it read and how many kept their earlier data.
  `browser.start.finished` reports once per start whether the browser became
  ready, was stopped or failed, the time since the start was requested, and the
  time and site count of restoring a saved profile. `browser.handoff.finished`
  reports how a login handoff ended, its duration, and how many inputs it took,
  how many failed, and their median and slowest times. A handoff that ends
  while an input is still running reports once that input settles, at most about
  10 seconds later, so a slow last input is counted. Input timings stay in
  coordinator memory, so a handoff that outlives a coordinator restart reports
  no input counts rather than partial ones. No record carries a site, URL,
  input or profile.

A provider accepting outgoing mail does not prove recipient delivery. Unknown
outcomes stay unknown. A successful intake does not mean summarization has
completed; mail summary generation also uses Inference's `mail-intake` workload.
Ordinary callback retries do not emit another terminal outbound event.

The managed consumer bounds export batches and HTTP deadlines, and reports
invalid telemetry counts without including the rejected record. Its own export
errors remain in its operator logs. Producer console/invocation logs are not
persisted. Public records remain vendor-neutral; backend credentials and export
translation remain wholly in infrastructure.

The managed consumer also records `runtime.invocation.failed` for failed platform
invocations and uncaught exceptions from configured producer Workers, even when
no application record was emitted. These service-level records contain the
platform outcome, exception type/count, timings, Worker version and a keyed error
fingerprint, plus selected redacted exception details when the platform supplies
them. They contain no installation identity, request data or headers. Pure
cancellation and response-stream disconnects remain informational; accompanying
exceptions, logged errors or HTTP 5xx responses make the invocation an error.
Production log alerts should filter the production environment, GSV services and
error/fatal severity; they must not exclude all `runtime.invocation.failed` events. Export failures retain their HTTP status in the
consumer's own operator logs.

This pipeline is best effort. It is not a durable event bus, quota counter or
billing ledger. Services persist their own usage before invoking providers and
settle it independently of telemetry availability. Exporter outages and anonymous
signup progress still require separate monitoring; forwarding arbitrary logs or
whole exception objects would violate the privacy contract.
