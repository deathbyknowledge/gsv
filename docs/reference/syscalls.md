# Syscalls Reference

Syscalls are GSV's stable operation surface. They are invoked over WebSocket request frames, by process tool calls, and by adapter code with the required permissions.

Source of truth:

- `workers/gateway/src/syscalls/index.ts`
- `workers/gateway/src/kernel/dispatch.ts`
- `packages/gsv/src/protocol/syscalls/*.ts`

## Calling Convention

Every syscall request uses the same frame shape:

```json
{
  "type": "req",
  "id": "uuid",
  "call": "fs.read",
  "args": { "target": "gsv", "path": "/home/alice/context.d" }
}
```

Successful dispatch returns a response frame with `ok: true` and syscall-specific `data`. Protocol, authorization, routing, or thrown handler failures return `ok: false` with `{ "code": number, "message": string }`. Many syscall payloads also carry their own `ok` field for operation-level status, so callers should check both the frame and returned data.

Some requests and successful responses attach a top-level byte-stream body;
`args` and `data` then contain metadata only. Direct JavaScript clients must use
`client.request()` for body-bearing syscalls and consume or cancel the body.
Generated namespace methods and `client.call()` are data-only.

`fs.*`, `shell.exec`, and `net.fetch` are target-routable. Their wire args may
include `target`; dispatch strips it before the selected native or registered
target implementation receives the syscall.

Agent approval follows the resolved destination for direct tools, CodeMode and
nested native commands. The default policy allows these operations on `gsv` and
GSV-provisioned cloud browsers. Personal browser and computer targets retain their
approval requirements. The Kernel supplies resolved route and platform metadata; approval cannot carry
over to a replacement target. Capability
and owner checks still apply. See [tool approval policy](configuration.md#tool-approval-policy)
for target selectors and custom policies.

### Tool purpose

When a Process calls a syscall through one of its capability tools, the tool
accepts one extra argument, `purpose`: a single sentence written for the person,
addressing them as "you" and saying what the call achieves for them rather than
how it works. It is a tool argument, not a syscall
argument. It never appears in a wire `args` object and is not part of any
signature below: the runtime lifts it off the arguments before dispatch,
collapses whitespace, and caps it at 400 characters. The person sees it in an
approval prompt and in the corresponding [ledger](../architecture/ledger.md)
line. Every capability tool lists it as required, so models write one; a call
without one is still admitted the same way.

## Shared Records

These aliases are used below to keep each syscall signature readable.

```ts
type Empty = Record<string, never>;
type OperationError = { ok: false; error: string };
type AiContextProfile =
  | "init" | "task" | "review" | "cron" | "mcp" | "app"
  | `${string}#${string}`;

type ProcessIdentity = {
  uid: number;
  gid: number;
  gids: number[];
  username: string;
  home: string;
  cwd: string;
  workspaceId: string | null;
};

type FileResourceReference = {
  type: "file";
  target: string;
  path: string;
  revision: string;
  contentType: string;
  size: number;
  expiresAt?: number;
};

type ResourceBlock = {
  type: "resource";
  ref: FileResourceReference;
  mediaType?: "image" | "audio" | "video" | "document";
  filename?: string;
  duration?: number;
  transcription?: string;
};

type LegacyMediaInput = {
  type: "image" | "audio" | "video" | "document";
  mimeType: string;
  key?: string;
  url?: string;
  filename?: string;
  size?: number;
  duration?: number;
  transcription?: string;
};

type MessageAttachment = ResourceBlock | LegacyMediaInput;

```

## Filesystem: `fs.*`

Native `gsv` filesystem paths are Linux-like virtual paths such as `/home`, `/workspaces`, `/etc`, `/sys`, `/proc`, and `/dev`. Device targets use the target device's filesystem semantics.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `fs.read` | `handleFsRead`; CLI `Read` | Resolves paths against process `cwd` and home. Direct directory results are JSON. Text reads attach raw UTF-8 in the response body. Image reads attach raw bytes by default; `representation: "resource"` instead returns a revision-bound file reference with no body. Process-dispatched reads select resources automatically, retain the exact revision in the run-as agent's immutable archive, and add provider image bytes only while assembling model context. Text decoding is strict across native and device implementations, so invalid UTF-8 returns a binary-file error. Direct syscalls default `offset` to `0` and `limit` to all lines. Agent Read defaults to 2,000 lines and always caps returned text at 64 KiB; truncated results expose `nextOffset` when another line-based Read can continue. Agent tool results add line numbers when presenting text to the model. Retained process image reads are capped at 25 MiB. |
| `fs.write` | `handleFsWrite`; CLI `Write` | Creates or replaces a complete file. Native writes through `GsvFs.writeFile`; CLI creates parent directories explicitly. Returns written path and size. |
| `fs.edit` | `handleFsEdit`; CLI `Edit` | Performs exact string replacement in a text file. `replaceAll` defaults to `false`; if multiple matches exist and `replaceAll` is false, the handler asks for a more specific edit. |
| `fs.delete` | `handleFsDelete`; CLI `Delete` | Deletes the path. Native checks existence then calls `rm` with force; CLI deletes files or directories recursively. This is destructive. |
| `fs.search` | `handleFsSearch`; CLI `Grep` | Plain-text search by public contract. Native uses backend search; CLI uses regex grep, but the bridge escapes `query` into a literal pattern. `path` defaults to process `cwd`; empty queries return an operation error. |

Device routing errors are frame-level errors: `403` for access denied, `503` for offline or missing connection, `400` for unsupported syscall, and `504` for route timeout.

Native directory reads classify entries with a bounded number of concurrent
metadata lookups. They preserve listing order and follow directory symlinks; an
entry that cannot be statted remains in the file list, as before. This avoids
serial storage round trips for each child in cloud-backed folders.

```ts
type FilesystemSyscalls = {
  "fs.read": {
    args: { target?: string; path: string; offset?: number; limit?: number; maxBytes?: number; representation?: "content" | "resource" | "reference" };
    result:
      | { ok: true; path: string; kind: "text" | "image" | "file"; contentType: string; lines?: number; size: number; truncated?: boolean; nextOffset?: number; resource?: FileResourceReference }
      | { ok: true; path: string; files: string[]; directories: string[] }
      | OperationError;
  };

  "fs.write": {
    args: { target?: string; path: string; content: string };
    result: { ok: true; path: string; size: number } | OperationError;
  };

  "fs.edit": {
    args: { target?: string; path: string; oldString: string; newString: string; replaceAll?: boolean };
    result: { ok: true; path: string; replacements: number } | OperationError;
  };

  "fs.delete": {
    args: { target?: string; path: string };
    result: { ok: true; path: string } | OperationError;
  };

  "fs.search": {
    args: { target?: string; query: string; path?: string; include?: string };
    result:
      | { ok: true; matches: Array<{ path: string; line: number; content: string }>; count: number; truncated?: boolean }
      | OperationError;
  };

  "fs.copy": {
    args: { source: { target?: string; path: string }; destination: { target?: string; path: string } };
    result: { ok: true; source: { target: string; path: string }; destination: { target: string; path: string }; size: number; contentType?: string } | OperationError;
  };

  "fs.transfer.send": {
    args: { target?: string; path: string; revision?: string };
    result: { ok: true; path: string; size: number; contentType?: string; revision?: string } | OperationError;
  };

  "fs.transfer.receive": {
    args: { target?: string; path: string; contentType?: string };
    result: { ok: true; path: string; bytesWritten: number; contentType?: string } | OperationError;
  };

  "fs.transfer.stat": {
    args: { target?: string; path: string };
    result: { ok: true; path: string; size: number; isFile: boolean; isDirectory: boolean; contentType?: string; revision?: string } | OperationError;
  };
};
```

`fs.copy` copies one file between two endpoints, each on `gsv` or on a target
that implements file transfers, including connected machines and cloud
browsers. A target-to-`gsv` copy needs no client in the middle. Native commands
such as `cp` and `img2txt` resolve their file sources through the same target
discovery, authorization and routing as direct filesystem calls. The
`fs.transfer.*` calls are the body-bearing transport: `fs.transfer.send`
answers with the bytes as a response body, `fs.transfer.receive` takes them as
a request body, and `fs.transfer.stat` reports size and revision without a
body. Browser receivers cancel and release their body reader on cancellation or
deadline, including when a sender stalls. Cancellation while reading leaves
the destination unchanged. See [Frame Bodies](/reference/websocket-protocol#frame-bodies).

A file written without a content type takes its extension's type. When the
name says nothing, it is `text/plain` only if its first bytes are UTF-8 without
NUL bytes, and `application/octet-stream` otherwise. Machines first recognise
common formats from the bytes.

For a file result, `size` is the original file size; the body descriptor length
is the transmitted payload size and can differ when `offset` or `limit` selects
only part of the file. Text results are materialized back into `content`; only
direct agent tool results add line numbers. Image-bearing agent tool results are
retained at the exact source revision before history is written, expose a typed
resource block to clients, and are hydrated as typed image blocks only while
building model context. Web and Desktop resolve the resource lazily through
`fs.transfer.send`; the reference itself is not a bearer capability. CodeMode
may inspect a materialized image during execution; if that image is returned as
its result, the compatibility externalization boundary still applies.

`maxBytes` bounds the transmitted text selection. It is primarily a runtime
transport control: the model-facing Read schema does not let a model raise its
64 KiB ceiling. If a complete next line would exceed the bound, `nextOffset`
identifies the first unread line. If one line alone exceeds the bound, Read
returns a UTF-8-safe prefix without `nextOffset` and directs the agent to Shell
for byte-range inspection.

## Network: `net.fetch`

`net.fetch` performs an HTTP(S) request on `gsv` or a target device. HTTP request
bytes use a top-level request body; GET and HEAD requests cannot carry one. The
HTTP response body is returned as the response body while status and headers remain
in `data`; HTTP error statuses are operation results, not protocol errors.
Gateway and device implementations cap request and response bodies at 32 MiB.
`timeoutMs` defaults to 60 seconds and is capped at 10 minutes.

```ts
type NetworkSyscalls = {
  "net.fetch": {
    args: {
      target?: string;
      url: string;
      method?: string;
      headers?: Record<string, string>;
      redirect?: "follow" | "error" | "manual";
      timeoutMs?: number;
    };
    result: {
      ok: boolean;
      url: string;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      redirected: boolean;
    };
  };
};
```

## Shell: `shell.exec`

`shell.exec` starts, polls, or writes to a shell command on the selected target. Use `gsv` for the Worker sandbox shell, or a device id for local source trees, private networks, OS packages, credentials, or hardware.

Windows machine targets use Windows PowerShell. Its final statement determines
success: implicit completion returns 0 or 1, and `exit N` returns N. To preserve a
native program's exact code, end the command with `exit $LASTEXITCODE`. An earlier
native command's exit code does not override a later cmdlet's result.

The native `gsv` shell exposes the immutable installation identity as
`GSV_INSTALLATION_ID` and its persisted canonical HTTP(S) origin as `GSV_URL`.
It does not derive either value from an agent-supplied hostname.

Runtime behavior:

New commands default to a two-minute maximum runtime. Callers may set
`timeout` explicitly; the native `gsv` default can also be changed through
`config/shell/timeout_ms`. When `timeout` is omitted, the JavaScript SDK leaves
the execution deadline to the handler instead of imposing the protocol default
as a transport timeout.

| Syscall | Handler | Behavior |
|---|---|---|
| `shell.exec` | `handleShellExec`; CLI `Bash` | Native runs `just-bash` over `GsvFs` with process identity env and built-in commands such as `codemode`, `cp`, `dd`, `mail`, `mcp`, and `wiki`. Device targets run a real local shell through the CLI. Device start calls return within a runtime-owned wait budget. If the command is still running, the result includes a `sessionId`; later calls with that `sessionId` poll or write stdin. |
| `shell.cancel` | Owning device | Stop the session's process tree. The gateway resolves its target from the retained session and enforces ordinary target and syscall grants. Cancellation survives a disconnected caller; output remains available through `shell.exec`. Older machines must be updated to expose this operation. |

```ts
type ShellSyscalls = {
  "shell.cancel": {
    args: { sessionId: string; target?: string };
    result: { sessionId: string; cancelled: boolean };
  };
  "shell.exec": {
    args: {
      target?: string;
      cwd?: string;
      input: string;
      sessionId?: string;
      start?: boolean;
      timeout?: number;
    };
    result:
      | { status: "completed"; output: string; exitCode: number; sessionId?: string; truncated?: boolean }
      | { status: "running"; output: string; sessionId: string; truncated?: boolean }
      | { status: "failed"; output: string; error: string; exitCode?: number; sessionId?: string; truncated?: boolean }
      | OperationError;
  };
};
```

Start a command:

```json
{ "target": "macbook", "cwd": "~/projects/gsv", "input": "npm test" }
```

Clients that must recover across a lost start response first persist a fresh
lowercase UUID v4, then send `start: true` with that `sessionId` and an explicit
remote `target`. The Kernel records its target before forwarding the command and
rejects reuse of an existing ID. Machines start under that exact ID and detach
immediately. The start acknowledgement consumes no output; the first poll owns it.
Recovery polls or cancels the saved ID and never replays the start or stdin.
Older machines reject the unknown session before executing the command and must
be updated. Browser targets accept a named start but remain foreground-only;
disconnecting their request cancels the operation, and they reject session polls
and stdin. Their start response contains the terminal result. The native `gsv` shell also
remains foreground-only and does not accept named sessions.

Follow-up requests resolve the saved target against the caller's current target
inventory, including cloud instances. A remembered session ID does not grant
access to a target the caller can no longer see.

When the Kernel rejects a named start before forwarding it, the error includes
`details: { "shellStart": "rejected" }`. Clients may finish that attempt as failed.
This includes cloud-browser service acquisition failures before the command is
sent. A later attempt uses a fresh session ID; the rejected ID remains reserved.
An unmarked transport error is uncertain: retain the saved session ID and recover
by polling. A reused ID is also unmarked because its existing command may be live.

```json
{ "target": "macbook", "sessionId": "73c8fcce-fd24-4ebe-8c85-42f2c2befcf9", "start": true, "input": "npm test" }
```

Poll a running command:

```json
{ "sessionId": "sh_01JZTEST", "input": "" }
```

Write stdin to a running command:

```json
{ "sessionId": "sh_01JZTEST", "input": "y\n" }
```

`shell.cancel` returns `cancelled: true` after stopping a running command, or
`false` if it had already ended. It does not consume output. Poll with
`shell.exec` afterwards to read the terminal result. Session output is incremental;
the optional final `stdout`/`stderr` fields are cumulative summaries. Disconnecting
or cancelling a poll does not stop a durable session. A reconnect can resume polling
the same session; completed device sessions remain available for ten minutes.

CodeMode wrappers expose the same result shape:

```ts
let res = await shell("npm run test", { cwd: "/workspace/gsv/workers/gateway" });
let output = res.output;

while (res.status === "running") {
  res = await shell("", { sessionId: res.sessionId });
  output += res.output;
}

return output;
```

The native `mail` command exposes the managed mailbox. `mail send` sends a new
message and `mail reply` replies to a stored inbound message:

```bash
mail send --to person@example.com --subject "Hello" --message "Hello from GSV"
mail send --to anna@example.com,mike@example.com --cc bob@example.com --subject "Friday" --body ./plan.md
mail reply MESSAGE_ID --body ./reply.txt
mail reply MESSAGE_ID --all --message "Count me in."
mail send --invite ./dinner.ics --subject "Dinner on Friday" --message "Here is the invite."
mail status DELIVERY_ID
```

Both commands run inside `shell.exec`, but approval follows the actual
destination: a model invocation still raises the `mail.send` approval, from
Shell and CodeMode alike, and a denial leaves nothing queued. Use
`--delivery-id` to retain an idempotency key across a deliberate retry;
otherwise the command derives one from the outer request and the invocation's
ordinal.

## Mail: `mail.send`

`mail.send` is the explicit managed-email send primitive. It accepts a
non-empty text body of at most 1 MiB. `to` and `cc` each take one address or a
list; together they reach at most 10 people, each listed once. It does not accept HTML, BCC, or attachments other than a calendar `invite`. Write the body as in chat:
recipients get an HTML part rendered from its Markdown and a plain-text part
without the marks. Raw HTML stays visible text, only web and mail links
survive, and images become links. The From line carries the owner's display
name, and a reply quotes the original's plain text below it while the owner
keeps that message.
New messages require `to` and `subject`. A reply
instead supplies `replyToMessageId`; the Kernel looks up that message in the
caller's mailbox, derives its recipient and threading headers, and derives a
`Re:` subject unless the caller supplies one. A reply cannot override `to`, but
may add `cc`. `replyAll: true` also copies everyone else the original was sent
to or copied, except this Ship under any of its addresses. The approval request
names the resolved recipients and subject, so a reply's approval shows who
gets it.

`invite` sends a calendar invitation with the message: the iCalendar text of
one event, at most 32 KiB, such as a file the `cal` command writes. Its
`METHOD` is `REQUEST` to invite or update, or `CANCEL` to withdraw the event;
the event needs a `UID`, `DTSTART` and `DTSTAMP`, gives any end as `DTEND`
rather than `DURATION`, and its `ORGANIZER` must be the sender's managed
address, so guests' answers come back as mail. The
message goes to exactly the event's guests, its attendees other than the
sender: without `to` they become the recipients, less any in `cc`; otherwise
`to` and `cc`, or a reply's derived recipients, must name the same people.
Every time names its zone: a `TZID` from the IANA database or UTC, never a
floating local time, which each guest would read in their own zone. A time a
clock change skips reads as RFC 5545 has it, with the offset before the change:
02:30 on a night the clocks go from 02:00 to 03:00 is 03:30.

A repeating event goes whole: one `RRULE` and the dates changed from it,
each a `VEVENT` with the same `UID` and the `RECURRENCE-ID` of the date it
changes, with the same organizer and guests and any end as `DTEND`. The rule
must be one the approval can say in words: `FREQ` of `DAILY`, `WEEKLY` with
plain `BYDAY` days, `MONTHLY` with `BYMONTHDAY` (`-1` the last day) or `BYDAY`
such as `4FR` or `-1FR`, or `YEARLY` with `BYMONTH` and `BYMONTHDAY`;
`INTERVAL`, and `COUNT` or `UNTIL`, which is a date beside an all-day start and
UTC otherwise. The approval counts weeks from Monday, so `WKST` must not change
the dates: on a rule for every other Saturday and Sunday, `WKST=SU` puts the two
days in different weekends, and the Kernel refuses it.
The start must be a date the rule includes, and each `EXDATE` and
`RECURRENCE-ID` must name a date it has, written the way `DTSTART` is. The
Kernel refuses `RDATE`, `EXRULE`, `RANGE`, and a `CANCEL` that holds changed
dates; to cancel one date, send a `REQUEST` that skips it.

The Kernel rewrites the event with CRLF lines and replaces its `VTIMEZONE`s
with ones written from the runtime's zone data, at most eight, before it
fingerprints and stores it; the result must still fit in 32 KiB and hold no
control character besides tabs and its line breaks. The approval request
replaces the iCalendar text with the event as the owner reads it:

```ts
type MailInviteApproval = {
  method: "REQUEST" | "CANCEL";
  title?: string;
  allDay: boolean;
  start: string; // "2026-11-27T21:15:00+01:00[Europe/Amsterdam]", or a date when allDay
  end?: string;  // an all-day event's last day
  timeZone?: string; // the zone every time is in, when it isn't the owner's
  location?: string;
  repeats?: MailInviteRepeat;
  skipped?: string[]; // each date the rule skips, by the start it would have had
  changed?: Array<{ from: string; start: string; end?: string }>; // a changed date, and when it happens now
};

// The rule with what it leaves to the start written out, such as a weekly rule's day; weeks start on Monday.
type MailInviteRepeat = {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  byDay?: string[];       // "MO", or within a month "4FR" or "-1FR"
  byMonthDay?: number[];  // -1 for the last day
  byMonth?: number[];
  count?: number;
  until?: string;         // as start reads
};
```

Times read in the owner's zone, except a repeating event's: its rule counts
days in the zone of its `DTSTART` (or UTC), so all its times are shown there and
`timeZone` names that zone when it isn't the owner's. A date changed with
`STATUS:CANCELLED` is listed as skipped.

The caller must have the `mail.send` capability and resolve to an active human
mailbox owner. The Kernel derives `from` from that owner's managed mailbox; the
caller cannot choose it. Operators may omit the mail service; this syscall
returns an unavailable operation result when its outbound queue is not bound.

`deliveryId` is the caller's required durable idempotency key. A direct protocol
or SDK caller must retain it before sending so a timeout or disconnect can be
reconciled without minting a duplicate. Reusing the same id for the same owner and exact message returns the existing outbound intent with
`replayed: true`; reusing it with different content, destination, or reply
context is rejected. CodeMode and the native shell derive deterministic ids
from their durable outer execution when the caller does not supply one.

The first successful call normally returns `queued`, which means only that the
canonical intent and body are durable and Queue publication is durably owned by
the Kernel. The Kernel retries publication until the Queue accepts the command.
Replaying the same call returns its current state. `accepted` means Cloudflare
Email Sending accepted the message and returned a provider id, not that the
recipient's mailbox has delivered it. `failed` is a known terminal failure:
nobody got the message, and `errorCode` names why, for example
`provider_rejected` (the mail service refused it, as it does when an address
bounced or complained before), `recipient_rejected` (every recipient's mail
server refused it), `recipient_suppressed`, `outbound_quota` (the owner's daily
allowance), `sender_unavailable` (this deployment can't send now) or
`invalid_draft`.
`unknown` means the provider call may have succeeded, so GSV will not replay it
and risk sending a duplicate. A rate-limited send stays `queued` and is retried.

Cancellation is effective until the Kernel durably admits the outbox wake. Once
that admission exists, delivery recovery continues even if the original request
disconnects; the caller must retain the delivery id and inspect `mail.status`
rather than assuming that cancellation recalled the message.

```ts
type MailSyscalls = {
  "mail.send": {
    args: {
      text: string;
      to?: string | string[];
      cc?: string | string[];
      subject?: string;
      replyToMessageId?: string;
      replyAll?: boolean;
      invite?: string; // iCalendar text of one event the sender organizes
      deliveryId: string;
    };
    result:
      | {
          ok: true;
          deliveryId: string;
          outboundId: string;
          state: "queued" | "accepted" | "failed" | "unknown";
          from: string;
          to: string; // addresses separated by ", "
          cc?: string; // the same form, absent without copies
          subject: string;
          errorCode?: string;
          replayed: boolean;
        }
      | {
          ok: false;
          error: string;
          retryable: boolean;
          deliveryId?: string;
          outboundId?: string;
        };
  };
  "mail.status": {
    args: { deliveryId: string };
    result: { outbound: MailOutboundStatus | null };
  };
  "mail.sent": {
    args: { limit?: number; before?: string };
    result: { outbound: MailOutboundStatus[]; next?: string };
  };
};

type MailOutboundStatus = {
  deliveryId: string;
  outboundId: string;
  state: "staging" | "queued" | "accepted" | "failed" | "unknown";
  from: string;
  to: string;
  cc?: string;
  subject: string;
  /** The message as written, in Markdown. */
  textPath: string;
  createdAt: number;
  queuedAt: number | null;
  completedAt: number | null;
  providerMessageId?: string;
  errorCode?: string;
};
```

`mail.status` is a pure owner-scoped lookup by exact `deliveryId`. It has its
own `mail.status` capability, remains available when sending is disabled or the
managed Queue is unavailable, and returns the same `null` result for missing
and foreign-owned deliveries. It does not re-enter compose, body storage, or
Queue publication. This is the normal way to observe the eventual outcome of a
send that returned `queued`.

`mail.sent` pages the caller's own sent mail, newest first, under its own
`mail.sent` capability; the native `mail sent` command uses it. It takes the
same `limit` (1 to 200, 50 by default) and `before` cursor as `mail.list`, and
returns `next` while older mail remains. Each entry is the status `mail.status`
returns, so a failed send keeps its `errorCode`.

## Received mail: `mail.list`, `mail.search`, `mail.read`

These read the caller's own inbox, each under its own capability, and the
native `mail list`, `mail search` and `mail show` commands use them.

```ts
type MailMessageSummary = {
  messageId: string;
  receivedAt: number;
  sentAt: number | null;
  from: string;
  subject: string | null;
  summary: string | null; // filled in shortly after arrival
  category: ManagedMailSummaryCategory | null;
  requiresAttention: boolean | null;
  attachmentCount: number;
};
type MailPage = { messages: MailMessageSummary[]; next?: string };

type MailSyscalls = {
  "mail.list": { args: { limit?: number; before?: string }; result: MailPage };
  "mail.search": { args: { query: string; limit?: number; before?: string }; result: MailPage };
  "mail.read": {
    args: { messageId: string }; // or an unambiguous prefix
    result: {
      message: MailMessageSummary & {
        to: string[];
        cc: string[];
        replyTo: string[];
        attachments: { filename?: string; mimeType: string; size: number }[];
        text: string;
        truncated: boolean;
        textPath: string;
        rawPath: string;
      };
    };
  };
};
```

Pages run newest first, with up to 200 messages each (50 by default). To get
the next older page, pass `next` as `before`. A cursor stays valid while new
mail arrives, so paging neither skips nor repeats messages.

`mail.search` returns messages that contain every word of the query, each
matched as a word prefix. It looks in the sender, the recipients, the subject,
the summary and the first 16,384 characters of the plain text. Mail that
arrived before this index existed is searchable by its headers and summary
only.

`mail.read` returns the plain-text rendering with its headers. A message longer
than 100,000 characters comes back cut short, with `truncated` set; the whole
message stays readable at `textPath`.

## Custom events: `event.source.*`, `event.emit`, `event.list`

A source is somewhere an owner's events come from. Each event takes one path, whichever
way it arrived: the shell's `event emit`, `gsv event`, a routine, or a delivery to the
source's public address. The Kernel records who sent it from the caller, never from
the event.

```ts
type EventInput = { id?: string; title: string; preview?: string; body?: string };
type EventSourceWebhook = "none" | "url" | "standard" | "hmac";
type WebhookHmac = {
  header: string; encoding: "hex" | "base64"; prefix?: string;
  pairs?: { timestamp: string; signature: string };
  idHeader?: string; typeHeader?: string;
};

interface EventSyscalls {
  "event.source.list": { args: {}; result: { sources: EventSource[] } };
  "event.source.add": {
    args: { name: string; label?: string; notify?: NoticeDelivery; ship?: ShipOutcome;
      webhook?: EventSourceWebhook; hmac?: WebhookHmac; senderSecret?: boolean; secret?: string;
      expectEveryMs?: number };
    result: { source: EventSource; secret?: string; webhookUrl?: string };
  };
  "event.source.update": {
    args: { name: string; label?: string; notify?: NoticeDelivery; ship?: ShipOutcome;
      enabled?: boolean; expectEveryMs?: number | null };
    result: { source: EventSource };
  };
  "event.source.rotate": { args: { name: string; secret?: string }; result: { source: EventSource; secret?: string; webhookUrl?: string } };
  "event.source.remove": { args: { name: string }; result: { removed: boolean } };
  "event.emit": { args: { source: string; events: EventInput[] }; result: { accepted: number; duplicates: number } };
  "event.list": { args: { source?: string; limit?: number }; result: { events: EventRecord[] } };
}
```

Only a signed-in person or their Ship manages sources, under the `event.*` capability;
any of the owner's processes and routines may emit. A new source tells its owner and leaves
Ship out, and it has no public address unless `webhook` asks for one. Ship setting a source to
`wake` needs approval (`event.source.update`), and Ship turning off telling or starting
to act tells its owner.

While the owner is active in a client, or has no messenger, an event appears as a card in their
conversation rather than on the messenger, and stays out of model context unless the source's `ship` says otherwise. A source going quiet still goes to the messenger.

An `id` already seen for a source is a duplicate and does nothing, for 180 days, and doesn't count against the source's rate limit. Bodies are
kept for 30 days. Each source accepts 60 events a minute with bursts of 120, and each
owner 600 a minute. With `expectEveryMs`, the owner is told once when that long passes
without an event.

An event's words are untrusted wherever they end up. An event from a running process
never wakes Ship.

A source with a webhook takes a `POST` at `/hooks/<sourceId>`, with a body of up to 256 KiB.
A webhook names how a delivery proves its sender, never who the sender is. `standard` checks
the [Standard Webhooks](https://www.standardwebhooks.com/) signature. `hmac` checks an
HMAC-SHA256 with the source's secret, in `hmac.header`, encoded as `hmac.encoding` after an
optional `hmac.prefix`. It covers the body, or, with `hmac.pairs`, the header holds
comma-separated `KEY=VALUE` pairs with a Unix timestamp under `pairs.timestamp`, within five
minutes, and signatures under `pairs.signature`, each covering `TIMESTAMP.BODY`. One scheme
covers many senders: GitHub, Shopify and Linear sign the body; Stripe uses the pairs. Clients
offer such senders as presets that fill in `hmac`.

An event's id comes from `hmac.idHeader`, Standard Webhooks' `webhook-id`, or the body's `id`.
Its title is `hmac.typeHeader` with the body's `action`, or else the body's `title`, `subject`,
`type` or `event`.

A rotated secret keeps working for 24 hours. With `senderSecret`, the sender issues the secret:
`secret` gives it when adding, or `event.source.rotate`'s `secret` gives it later, and until
then the source shows `awaitingSecret` and refuses every delivery. A sender-issued secret is
never returned. `url` is for senders that can't sign: the address `/hooks/<sourceId>/<token>`
is the only proof, only its hash is stored, and such a source can't be set to `wake`.
Request logs on the way may record that address, so treat it as a low-trust channel. A secret
or secret address is returned once.

## Notification settings: `notify.rule.list`, `notify.rule.set`, `notify.rule.reset`

Each person decides, for each kind of thing that happens, whether their messenger
hears about it and what their Ship does. The signed-in person or their Ship may
call these, under the `notify.rule.*` capability; any other process is refused.

```ts
type NoticeKind =
  | "contact.request" | "contact.message"
  | "mail.received" | "machine.added" | "adapter.connected" | "adapter.auth_required";
type NoticeDelivery = "none" | "messenger";
type ShipOutcome = "none" | "context" | "wake"; // context records it without starting a run
type NoticeRule = {
  kind: NoticeKind;
  notify: NoticeDelivery;
  ship: ShipOutcome;
  defaultNotify: NoticeDelivery;
  defaultShip: ShipOutcome;
  shipChoices: ShipOutcome[]; // contact kinds never allow wake
  changedBy?: "person" | "ship"; // absent while the kind is at its default
  updatedAtMs?: number;
};

type NotifySyscalls = {
  "notify.rule.list": { args: {}; result: { rules: NoticeRule[] } };
  "notify.rule.set": { args: { kind: NoticeKind; notify?: NoticeDelivery; ship?: ShipOutcome }; result: { rule: NoticeRule } };
  "notify.rule.reset": { args: { kind: NoticeKind }; result: { rule: NoticeRule } };
};
```

`notify.rule.list` returns every kind, including those still at their default.
Contact kinds default to `messenger` and `context`; the others default to `none`
and `wake`. `notify.rule.set` changes only what it names and refuses an outcome the
kind's `shipChoices` doesn't include. A notice change applies when a notice is about
to be sent, so turning a kind off also holds back notices already waiting.
`notify.rule.reset` returns a kind to its default.

`wake` for the four non-contact kinds is the same setting as their configurable
responsibility source, so `r12y source enable|disable` and these rules can't disagree.
When Ship itself turns off `notify` or sets `wake`, the owner's messenger is told,
whatever their rules say and even while a client is active. An owner with no
messenger sees the change marked on that rule in Settings.

## Web search: `web.search`

Indexed web search uses the targetable `web.search` syscall, exposed as the
model's `Search` tool, native `web search` command, and CodeMode `web.search(args)`.
It requires the `web.search` capability. The default `gsv` target uses the optional
`WEB_SEARCH` service; other accessible targets can advertise `web.search` directly.
See [Web search](web-search.md) for arguments and the operator contract. Filesystem
`fs.search` remains available through CodeMode.

```ts
interface WebSearchSyscalls {
  "web.search": {
    args: { query: string; target?: string; limit?: number; includeDomains?: string[]; excludeDomains?: string[] };
    result: { provider: string; results: { title: string; url: string; snippet: string; publishedAt?: string }[] };
  };
}
```

## CodeMode: `codemode.exec`, `codemode.run`

`codemode.exec` runs one sandboxed async JavaScript block in the Process DO
using Cloudflare Worker Loader. It is exposed to models as the `CodeMode` tool
for multi-step workflows that are easier to express as code than as repeated
direct tool calls.

`codemode.run` is the manual/user-facing execution path used by the native
`codemode` shell command. It forwards to the target Process DO and runs the same
Worker Loader executor, but is not exposed as a model tool.

`codemode.exec` is process-local and internal-only. It is not handled by the
Kernel dispatcher and is not itself target-routed. `codemode.run` is public and
kernel-forwarded to a process, defaulting to the calling process. External
callers must supply a PID. In both
cases, the sandboxed block receives wrappers for the existing filesystem and
shell tools, plus generated async functions for connected MCP tools:

```ts
const res = await shell("npm test", { target: "macbook", cwd: "~/projects/gsv" });
const file = await fs.read({ target: "macbook", path: "package.json" });
const response = await fetch("https://example.com", { target: "macbook" });
const toolResult = await lookup_record({ query: "gsv" });
```

Nested tool calls are dispatched back through the Process DO and Kernel as
ordinary `shell.exec`, `fs.*`, `net.fetch`, `mail.send`, and `sys.mcp.*`
request frames. They keep the same capability, approval, target routing, async
device response, and shell session behavior as direct model tool calls.

`mail.send` is deliberately available through the CodeMode wrapper rather than
as another fixed model-facing tool. Each nested call is checked independently
against the Process approval policy; the default interactive policy asks for
approval. The wrapper derives an ordinal idempotency key from the durable run
and CodeMode dispatch unless the script supplies `deliveryId` explicitly.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `codemode.exec` | Process DO `executeCodeModeTool`; `executeCodeMode` | Runs code in an isolated Worker Loader worker with outbound network disabled. Provides `shell(input, options)`, `shell.cancel({sessionId, target?})`, `fs.read/write/edit/delete/search`, `mail.send`, `mcpTools` metadata, and connected MCP tools as generated async functions. Returns a structured `completed` or `failed` CodeMode result. |
| `codemode.run` | Kernel `forwardToProcess`; Process DO `handleCodeModeRun`; `executeCodeMode` | Manual CodeMode execution for shell/CLI surfaces. Accepts code plus optional wrapper defaults and script arguments. Nested tools route through normal `shell.exec`, `fs.*`, `net.fetch`, `mail.send`, and `sys.mcp.*` syscalls. |

```ts
type CodeModeSyscalls = {
  "codemode.exec": {
    args: {
      code: string;
    };
    result:
      | { status: "completed"; result: unknown; logs?: string[] }
      | { status: "failed"; error: string; logs?: string[] };
  };
  "codemode.run": {
    args: {
      pid?: string;
      code: string;
      target?: string;
      cwd?: string;
      argv?: string[];
      args?: unknown;
    };
    result:
      | { status: "completed"; result: unknown; logs?: string[] }
      | { status: "failed"; error: string; logs?: string[] };
  };
};
```

Native shell usage:

```bash
codemode ./script.js --target macbook --cwd ~/projects/gsv -- arg1 arg2
codemode run ./script.js --target macbook --cwd ~/projects/gsv -- arg1 arg2
codemode -e 'return await shell("pwd")'
```

Script files and `-e` code are treated as async function bodies. Top-level
`await` is valid, but the returned value should use an explicit `return`
statement:

```js
const pwd = await shell("pwd");
const packageJson = await fs.read({ path: "package.json" });
const found = await lookup_record({ query: "gsv" });
return { pwd: pwd.output, packageJson: packageJson.content, found };
```

Connected MCP tools are generated as direct async functions. A unique MCP tool
name such as `lookup-record` becomes `lookup_record(args)`, and a
server-qualified alias such as `Search_lookup_record(args)` is also generated
for clarity and collision handling. The fixed `CodeMode` tool description shows
how to discover these functions on demand. `mcpTools` lists the generated
function names, server ids, original tool names, input schemas, and output
schemas. Return a compact index first, then return the selected entry to inspect
its schemas before calling the generated function in a follow-up run. Generated
functions unwrap MCP result envelopes: structured content is returned directly,
text-only content is parsed as JSON when possible or returned as a string, and
MCP tool errors throw.

Inside manual CodeMode runs, `argv` contains positional arguments after `--` and
`args` contains values from `--arg key=value` or `--args-json`.

Without `--json`, the native shell command prints only the completed result.
With `--json`, it prints the full CodeMode envelope. Failed runs exit with code
`1` and, with `--json`, still print `{ status: "failed", error, logs? }`.

Shell calls inside CodeMode expose the direct `shell.exec` result shape. Code
that wants completion must handle `status: "running"` by polling the returned
session:

```ts
let res = await shell("npm run test", { target: "macbook", cwd: "~/projects/gsv" });
let output = res.output;

while (res.status === "running") {
  res = await shell("", { sessionId: res.sessionId });
  output += res.output;
}

if (res.status === "failed") {
  throw new Error(`${res.error}\n${output}`);
}

return { exitCode: res.exitCode, output };
```

## Conversations: `conversation.*`

`conversation.*` is the direct-client interface for canonical user-visible messages. It is
separate from raw `proc.history` activity. Mutations require an authenticated direct user client;
Process and adapter service callers use private Kernel-owned admission paths. History and search
also admit the caller's canonical Ship, with their respective syscall capabilities and the same
conversation ownership checks. Delegated processes do not inherit this read authority.

| Syscall | Handler | Behavior |
|---|---|---|
| `conversation.ship` | Kernel | Ensures and returns the caller's stable Ship conversation and current personal Process handler. |
| `conversation.forProcess` | Kernel | Returns Ship for the personal Process or ensures a Work conversation for an owned interactive Process. |
| `conversation.list` | Kernel | Lists the caller's canonical Ship, Work, and Group conversations. |
| `conversation.history` | Conversation DO | Returns a page in chronological order, paging transparently across hot SQLite messages and immutable R2 segments. `beforeSequence` reads earlier messages; `afterSequence` reads later messages. For a contact conversation, it then checks whether the contact's Ship is gone, at most once an hour for each contact. |
| `conversation.search` | Conversation DO | Searches retained message indexes, newest matches first. Defaults to the caller's Ship. Only new messages are indexed; older search entries are pruned under storage pressure without deleting their original history. Archival alone does not remove a search entry. |
| `conversation.send` | Kernel | Idempotently commits user input, preinstalls the originating connection's directed run route, and admits the interaction to the conversation handler. The returned run id is deterministically bound to the canonical input message. |
| `conversation.media.read` | Conversation DO through Kernel | Compatibility reader for media copied by older conversation records. New messages carry resource blocks and resolve them with `fs.transfer.send`. |

```ts
type ConversationKind = "ship" | "work" | "group" | "contact";
type ConversationSummary = {
  id: string;
  kind: ConversationKind;
  ownerUid: number;
  title: string | null;
  handlerPid: string;
  latestSequence: number;
  createdAt: number;
  updatedAt: number;
};
type ConversationMessage = {
  id: string;
  conversationId: string;
  sequence: number;
  author:
    | { kind: "user"; uid: number }
    | { kind: "process"; pid: string; uid: number }
    | { kind: "contact"; contactId: string; displayName: string };
  text: string;
  selectedTarget?: string;
  media?: MessageAttachment[];
  /**
   * Replies a Process message offers; tapping one sends its text as the person's next message.
   * `messageChoiceTaken` in the protocol package tells which one a reply takes, counted from 1:
   * the choice's own words, or its number where a messenger wrote the choices as a list.
   */
  choices?: string[];
  origin: ConversationMessageOrigin;
  processId?: string;
  runId?: string;
  createdAt: number;
};
type ConversationSyscalls = {
  "conversation.ship": {
    args: Record<string, never>;
    result: { conversation: ConversationSummary };
  };
  "conversation.forProcess": {
    args: { pid: string };
    result: { conversation: ConversationSummary };
  };
  "conversation.list": {
    args: Record<string, never>;
    result: { conversations: ConversationSummary[] };
  };
  "conversation.history": {
    args: { conversationId: string; beforeSequence?: number; afterSequence?: number; limit?: number };
    result: { conversation: ConversationSummary; messages: ConversationMessage[]; hasMore: boolean };
  };
  "conversation.search": {
    args: { conversationId?: string; query: string; beforeSequence?: number; limit?: number };
    result: {
      conversation: ConversationSummary;
      hits: { id: string; sequence: number; author: ConversationMessage["author"]; createdAt: number; snippet: string }[];
      nextBeforeSequence: number | null;
    };
  };
  "conversation.send": {
    args: { conversationId: string; text: string; selectedTarget?: string; media?: ResourceBlock[]; idempotencyKey?: string };
    result: { message: ConversationMessage; handlerPid: string; runId: string; queued?: boolean };
  };
  "conversation.media.read": {
    args: { conversationId: string; key: string };
    result: { ok: true; conversationId: string; key: string; mimeType: string; size: number } | OperationError;
  };
};
```

`conversation.send` and `proc.send` accept optional `selectedTarget` message context.
The Kernel checks the caller's target visibility, including offline targets. The
selection is stored with that message and rendered as `[Selected target: ID]` for
the model. It does not change the message origin, reply endpoint, process defaults,
or syscall permissions. Omission does not inherit an earlier message's selection.
Changing the selection changes the conversation message's idempotency payload.

## Contacts And Cross-GSV Requests: `contact.*`

`contact.*` connects an owner on one GSV installation to an owner on another.
The relationship works between spaces served by the same or different operators without a
shared account system. Each installation keeps its own conversation, request,
resource grants, delivery receipts, and Process state.

Pairing is explicit and human-controlled. One person sends a message request with
`approach.create` to a Ship whose published profile takes requests, and the other
person accepts it with `approach.decide`; see [Public profiles and first
messages](#public-profiles-and-first-messages). Acceptance is a Ship
call signed with the accepting Ship's key, so each Ship makes the Ship that signed
it the contact, whatever name it gives. Callers never choose a remote local uid,
Process, conversation, filesystem path, or installation id.

An owner's invitation link carries no secret. With a signup site configured, it is
the operator's signup address with `?invite=` naming the Ship: its handle on the
operator's domain, or its full hostname otherwise. Someone new creates a Ship and
lands in People with a request to the inviter ready to send; someone with a Ship
signs in and gets the same. Without a signup site, the link is the Ship's
address, which shows its profile. Either way the request works only once the inviter's profile is
published and while it takes requests. `contact invite` in Shell prints the link.

Trust changes may be initiated by the signed-in human or by that owner's exact
canonical Ship Process, except that accepting a request stays with the signed-in
human. Delegated work Processes and remote callers cannot change Contact trust.

`approach.create` and an `approach.decide` acceptance accept an optional
`shipHandlesMessages` boolean for the local owner's new contact. Setting it
requires the signed-in owner or their canonical Ship with `contact.preferences.update`.
The Kernel retains it through asynchronous pairing and retries and applies it when
that contact generation activates. Replaying a completed acceptance does not
overwrite later preference changes. It is never supplied by the remote person,
and activation admits no Ship work itself.

| Syscall | Behavior |
|---|---|
| `contact.list` | Lists the caller's active contacts; `includeRevoked` includes terminal relationships. It first ends any contact whose DID the directory cache already knows was deactivated, without a lookup. |
| `contact.alias.set` | Sets or clears the owner's local name for a Contact without changing or federating its authenticated remote identity. |
| `contact.preferences.update` | Owner or canonical Ship, revision-checked changes to saved, muted and standing Ship handling preferences. |
| `contact.block.set` | Human-only block or unblock of one person, named by their DID; blocking also ends their active connection and pending message requests. |
| `contact.block.list` | Reads private blocks, optionally filtered by `did`, with cursor paging. |
| `contact.notice.dismiss` | Dismisses the one-time notice that global contact auto-wake has been retired. |
| `contact.revoke` | Revokes the local relationship immediately, withdraws its resource grants, terminates pending deliveries, and durably notifies the other Ship. |
| `contact.send` | Commits one local Contact message and queues an authenticated delivery. Reusing an `idempotencyKey` with the same input returns the same logical delivery; changed input is rejected. |
| `contact.delivery.get` | Reads the owner-scoped queued, delivered, or failed state of one retained Contact delivery. |
| `contact.delivery.list` | Reads retained delivery status for selected messages in a contact conversation. After answering, it checks whether the contact's Ship is gone, at most once an hour for each contact. |
| `contact.delivery.retry` | Resumes the original recoverable delivery without appending a second message. |
| `contact.request.list` | Lists structured incoming and outgoing cross-GSV requests. |
| `contact.request.create` | Offers a typed request with a title and optional JSON details. |
| `contact.request.update` | Applies a participant-authorized state transition using an optional expected revision. The requester may withdraw an unaccepted offer; the performer accepts, rejects, starts, completes, or confirms cancellation. |

`contact.send` reports `queued` when the sender has durably accepted the work
and `delivered` only after the receiving Kernel has durably committed it. A
replay of a retained terminal delivery reports `failed`; inspect
`contact.delivery.get` for its attempt count and last error. A receipt does not
mean that the remote human or intelligence has completed any resulting work.
One send intent owns one `idempotencyKey`; retry an uncertain result with that
same key and unchanged input. The remote Ship deduplicates the resulting
delivery id and does not receive this local key.

Federation delivery payloads do not synchronize Message, request, update, or
revocation timestamps. Each Ship timestamps its own durable records, and the
receiving Ship uses its inbox receipt time. The authenticated envelope time is
only a freshness check for the current HTTP attempt.

Message resources are immutable references. The sender grants the exact
contact generation access to the exact retained revision; the receiver stores
a contact-local reference and streams bytes only when they are opened through
`fs.read`, copied from the Contact target, or opened through
`fs.transfer.send`. Revocation makes those grants unavailable.

```ts
type ContactDeliveryStatus = {
  deliveryId: string;
  contactId: string;
  conversationId: string;
  state: "queued" | "delivered" | "failed";
  attemptCount: number;
  createdAtMs: number;
  updatedAtMs: number;
  deliveredAtMs?: number;
  lastError?: string;
};
type ContactSummary = {
  id: string;
  ownerUid: number;
  state: "active" | "revoked";
  generation: string;
  remoteDid?: string; // absent only for a contact that ended before DIDs
  remoteName: string;
  remoteHandle?: string;
  localAlias?: string;
  preferences?: { revision: number; saved: boolean; muted: boolean; shipHandlesMessages: boolean };
  blocked?: boolean;
  conversationId: string;
  createdAtMs: number;
  updatedAtMs: number;
  revokedAtMs?: number;
  lastReceivedAtMs?: number;
  lastDeliveredAtMs?: number;
};
type ContactRequestRecord = {
  id: string;
  remoteId?: string;
  contactId: string;
  contactGeneration: string;
  direction: "incoming" | "outgoing";
  kind: string;
  title: string;
  details?: JsonObject;
  state: "offered" | "accepted" | "rejected" | "active" | "completed" | "cancelled";
  revision: number;
  exchange?: {
    state: "pending" | "acknowledged" | "failed" | "unconfirmed";
    source?: "local" | "remote";
    deliveryId?: string;
    lastError?: string;
  };
  createdAtMs: number;
  updatedAtMs: number;
};
type ContactSyscalls = {
  "contact.list": {
    args: { includeRevoked?: boolean };
    result: { contacts: ContactSummary[] };
  };
  "contact.alias.set": {
    args: { contactId: string; alias: string | null };
    result: { contact: ContactSummary };
  };
  "contact.revoke": {
    args: { contactId: string };
    result: { contact: ContactSummary };
  };
  "contact.send": {
    args: {
      contactId: string;
      text: string;
      media?: ResourceBlock[];
      idempotencyKey?: string;
      replyTo?: { did: string; messageId: string };
      responsibilityId?: string;
    };
    result: {
      deliveryId: string;
      conversationId: string;
      state: "queued" | "delivered" | "failed";
    };
  };
  "contact.delivery.list": {
    args: { contactId: string; deliveryIds?: string[]; messageSequences?: number[] };
    result: { deliveries: ContactDeliveryStatus[] };
  };
  "contact.delivery.retry": {
    args: { deliveryId: string; expectedUpdatedAtMs: number };
    result: { deliveryId: string; conversationId: string; state: "queued" | "delivered" | "failed" };
  };
  "contact.delivery.get": {
    args: { deliveryId: string };
    result: { delivery: ContactDeliveryStatus | null };
  };
  "contact.request.list": {
    args: { contactId?: string; includeTerminal?: boolean };
    result: { requests: ContactRequestRecord[] };
  };
  "contact.request.create": {
    args: {
      contactId: string;
      kind: string;
      title: string;
      details?: JsonObject;
      idempotencyKey?: string;
    };
    result: { request: ContactRequestRecord; deliveryId: string };
  };
  "contact.request.update": {
    args: {
      requestId: string;
      expectedRevision?: number;
      state: "accepted" | "rejected" | "active" | "completed" | "cancelled";
      details?: JsonObject;
      idempotencyKey?: string;
    };
    result: { request: ContactRequestRecord; deliveryId: string };
  };
  "contact.preferences.update": {
    args: {
      contactId: string;
      expectedRevision: number;
      patch: { saved?: boolean; muted?: boolean; shipHandlesMessages?: boolean };
    };
    result: { contact: ContactSummary };
  };
  "contact.block.set": {
    args: { did: string; blocked: boolean };
    result: { block: ContactBlock | null };
  };
  "contact.block.list": {
    args: { did?: string; cursor?: string; limit?: number };
    result: { blocks: ContactBlock[]; nextCursor?: string };
  };
  "contact.notice.dismiss": {
    args: Record<string, never>;
    result: Record<string, never>;
  };
};
```

`contact.delivery.list` reads up to 100 selected delivery IDs or local message
sequences for one owned contact. Status includes `messageId`, `messageSequence`
and `retryable` when available. A missing retained receipt does not prove delivery.

`contact.delivery.retry` lets the signed-in human or their canonical Ship resume
the same stored message after a recoverable failure. It preserves the original
message, idempotency key and contact generation. `expectedUpdatedAtMs` prevents
retrying an outdated status; a retry epoch fences outcomes from earlier attempts.
The original seven-day delivery window, backlog limits and rate limits still
apply. Permanent refusal, revocation and expired delivery cannot be bypassed.

Setting `patch.shipHandlesMessages` to `true` through `contact.preferences.update` allows Ship to handle new incoming
messages. The preference change itself creates no responsibility, wakes no Process and does
not replay existing history. Disabling it cancels ongoing standing handling.

`contact.send.responsibilityId` binds replies to an existing, nonterminal Ship responsibility
owned by the caller. Only the signed-in human or canonical Ship can bind that work. It does not
enable standing `shipHandlesMessages`. An exact `replyTo` selects its existing association;
without one, a reply may continue only one unambiguous active responsibility for that contact.
Completed responsibilities, old contact generations, duplicates and delivery receipts never
admit fresh agent work. New conversation messages alone do not create commitments.

Federation v2 messages preserve human/Process authorship and immutable origin/reply references.
Private pairing also supports v1 peers; old messages have no fabricated authorship or reply
metadata. Each queued delivery retains the wire version chosen when it was created.

### Public profiles and first messages

Each space has one owner-authenticated profile, published as the Ship's `space.ship.profile` record
(record key `self`) in its [open-network repository](#open-network-atproto). The Gateway renders that
record as the page at the Ship's address, `https://SPACE`, which `profile.get` and `profile.resolve` return as
`url`; `/profile` shows the same page, and older `/@name` links redirect to the address. Every profile is
public. With the `PDS` service, the owner's first sign-in, or the first message reaching their Ship from any
surface, publishes a starting profile: the Ship's handle as its name, no bio or picture, and
`contactPolicy: "requests"`. That first publish creates the Ship's DID, and a failed one is retried at the next
use. Every later change publishes at once, writing the record together with the profile as Bluesky shows it, an
`app.bsky.actor.profile` record (record key `self`); a change the repository refuses leaves the profile as it
was. There are no drafts and no unpublishing: an owner who wants no new message requests sets
`contactPolicy: "closed"`. Without the `PDS` service, `profile.get` returns the starting profile and changes
are refused. Profile changes and first-contact decisions require the direct signed-in human. The owner's canonical Ship
may resolve a profile and create, read, list and retry outgoing message requests (`approach.create`,
`approach.get`, `approach.list`, `approach.retry`) on their behalf. A Ship's `approach.create` asks the
owner first unless an approval rule matches it, and a replay of a request already sent does not ask again. Its optional
`saveContact` keeps the person in the sender's contacts once the request is accepted; without it they stay unsaved. Like
`shipHandlesMessages`, it is the sender's own choice, retained with the request and never sent to the other Ship; a replay
must repeat both. The person who accepts a request decides separately and starts unsaved. Incoming requests, changing the
profile and every decision stay with the signed-in human; a process reading or listing an incoming
request is rejected.

```ts
type ProfileAndApproachSyscalls = {
  "profile.get": {
    args: Record<string, never>;
    result: { profile: ProfileState };
  };
  "profile.update": {
    args: { expectedRevision: number; fields: ProfileFields };
    result: { profile: ProfileState };
  };
  "profile.resolve": {
    args: { address: string };
    result: { profile: PublicProfile };
  };
  "profile.avatar.set": {
    args: { expectedRevision: number; mimeType: "image/png" | "image/jpeg" | "image/webp" };
    result: { profile: ProfileState };
  };
  "profile.avatar.remove": {
    args: { expectedRevision: number };
    result: { profile: ProfileState };
  };
  "profile.avatar.read": {
    args: { cid: string };
    result: ProfileAvatar;
  };
  "approach.create": {
    args: {
      did: string;
      profileCid: string;
      displayName: string;
      text: string;
      idempotencyKey: string;
      shipHandlesMessages?: boolean;
      saveContact?: boolean;
    };
    result: { approach: ApproachSummary };
  };
  "approach.list": {
    args: {
      direction: "incoming" | "outgoing";
      status?: "active" | "history";
      before?: { createdAtMs: number; id: string };
      limit?: number;
    };
    result: { approaches: ApproachSummary[]; next?: { createdAtMs: number; id: string } };
  };
  "approach.get": {
    args: { approachId: string };
    result: { approach: ApproachSummary };
  };
  "approach.decide": {
    args: { approachId: string; expectedRevision: number; decision: "accept" | "decline" | "withdraw"; shipHandlesMessages?: boolean };
    result: { approach: ApproachSummary };
  };
  "approach.retry": {
    args: { approachId: string; expectedRevision: number };
    result: { approach: ApproachSummary };
  };
  "approach.report": {
    args: { approachId: string; category: "spam" | "harassment" | "impersonation" | "sexual" | "other"; includeMessage: boolean };
    result: { approach: ApproachSummary };
  };
};
```

`ProfileFields` contains `displayName` (1 to 80 characters), `about` (up to 2,048) and
`contactPolicy` (`requests` or `closed`; a Ship reads any other value as `closed`). `ProfileState` returns those fields as
`fields`, the picture as `avatar` (`{ cid, mimeType, size }`), its canonical `url`, a `revision`, the
record's `cid` once the repository holds it, and the space's recorded `handle` when the installation has
one. Clients name the profile by that handle rather than parsing it from the URL. Revision 0 is the
starting profile before it is published; each change publishes and moves the revision on, and a change
made against an older revision is refused.

`profile.update` publishes `fields`. `profile.avatar.set` publishes its request body as the picture: a
PNG, JPEG or WebP of at most 1 MB, of declared length, whose bytes match its type.
`profile.avatar.remove` publishes the profile without a picture. A change that keeps the picture
doesn't upload it again. `profile.avatar.read` returns the profile's picture as the response body, for
the owner's editor.

```ts
type ShipProfileRecord = {
  $type: "space.ship.profile";
  displayName: string; // 1 to 80 graphemes, at most 640 bytes
  about?: string; // up to 2,048 graphemes and 20,480 bytes; absent when empty
  avatar?: { $type: "blob"; ref: { $link: string }; mimeType: "image/png" | "image/jpeg" | "image/webp"; size: number };
  contactPolicy: string; // requests or closed; anything else reads as closed
};
```

`lexicons/space/ship/profile.json` defines the record; [Lexicons](../architecture/open-network.md#lexicons)
describes how Ship's lexicons become the SDK's validators.
Readers ignore record fields they don't know and read an unknown `contactPolicy` as `closed`.
The page shows the record's picture from the Ship's own host at `/profile/avatar`, served as a
sandboxed image, and asks search engines not to index either. The page has no JSON form; other
Ships read the record.

```ts
type BlueskyProfileRecord = {
  $type: "app.bsky.actor.profile";
  displayName: string; // the record's, within 64 graphemes and 640 bytes
  description?: string; // its about, within 256 graphemes and 2,560 bytes; absent when empty
  avatar?: { $type: "blob"; ref: { $link: string }; mimeType: "image/png" | "image/jpeg"; size: number };
  website: string; // the profile page
};
```

The Bluesky copy shows the same profile, linking to its page. A name or bio over Bluesky's limits is
cut between graphemes and ends with an ellipsis. It shares the record's picture unless that is a
WebP, which Bluesky doesn't show, or a file the operator took down. While the operator has the
account, the profile record or the copy down, publishing deletes the copy instead of writing it. When
the repository holds another copy than the published record makes, including none for a profile
published before Ships kept one, the owner's next sign-in writes it once the takedowns allow, as
does the Kernel's next reconciliation of their personal agent when a message reaches their Ship from
any surface.

`profile.resolve` takes a handle, with or without its `@`, or a profile link. A bare handle is on
the Ship's own domain, and one on the operator's older domain names the same Ship on its primary
domain. The Kernel resolves the handle to a DID, checks that the DID document claims the handle,
and reads the record from the repository the document names. `PublicProfile` returns the `did`,
`handle`, record `cid`, `displayName`, `about`, `contactPolicy` and page `url`. A 404 means no public
profile is available at that address; it does not establish whether the Ship exists. A 503 means the host the document names doesn't serve repositories right now,
so the profile can't be read yet. A profile published as a signed document before profiles were records keeps its
published fields and is written as a record at its owner's next sign-in or the next reconciliation
of their personal agent.
A message request names the recipient's `did` and the `profileCid` of the record its sender read.
The sender's Ship refuses to send it if that record has changed or no longer takes requests, and the
recipient's Ship refuses it on arrival for the same reasons, so a person never receives a request
against a profile they have since changed. The approval a Ship asks for names the recipient's handle.

Message requests expire after 30 days and accept text only, up to 32,768 UTF-16 code units. Ships exchange them
with Ship-to-Ship calls signed by each Ship's DID: only the DID a request went to can accept it, and
only its sender can withdraw it. Acceptance makes the contact on the sender's Ship, then on the
recipient's, and promotes the same conversation and first message; the recipient's Ship asks again
until both hold the same connection. Neither arrival nor acceptance starts Ship. Declining is private.
Blocking denies future requests from that DID whether or not a contact was ever accepted, and a
blocked sender hears the same refusal as a profile closed to requests. Unblocking does not revive an
old request.

`approach.report` sends a request the signed-in human received, and did not accept, to the
operator's queue, and declines it privately if it is still waiting. The report names the sender by
DID and verified handle, with the category and when the request arrived. With `includeMessage`, it
also carries the sender's display name and first message exactly as the person read them; the
Kernel reads them from the request itself, never from the caller. A request is reported once:
reporting it again returns it unchanged, and `ApproachSummary.reportedAtMs` records when. Each person
can report 20 requests a day. Without the deployment's `REQUEST_REPORTS` binding the call fails
closed, and nothing changes until the operator's queue has the report. The sender's Ship is not told.

### Private conversation inbox

```ts
type ConversationInboxSyscalls = {
  "conversation.inbox": {
    args: { archived?: boolean; attentionOnly?: boolean; before?: { updatedAt: number; conversationId: string }; limit?: number };
    result: { entries: ConversationInboxEntry[]; next?: { updatedAt: number; conversationId: string } };
  };
  "conversation.view.get": {
    args: { conversationId: string };
    result: { entry: ConversationInboxEntry };
  };
  "conversation.view.update": {
    args: { conversationId: string; readThroughSequence?: number; archived?: boolean; expectedRevision?: number };
    result: { entry: ConversationInboxEntry };
  };
};
```

`conversation.inbox` lists accepted contact conversations, optionally filtered by `archived`, with
`before` and `limit` paging. `attentionOnly: true` selects unread conversations with active,
unmuted, unblocked contacts before pagination. This uses the same owner-private read state
as the ordinary inbox. Entries contain the contact ID, conversation, latest preview, unread
state and private view state. `conversation.view.get` reads one entry; `conversation.view.update`
advances `readThroughSequence` monotonically or sets `archived`. Both use `conversationId`.
Changing `archived` requires `expectedRevision` from the current view to avoid overwriting a newer change.
The read sequence cannot pass the latest committed message. New incoming messages unarchive a
conversation unless muted. These states and preview changes never send a read receipt to the peer.

People reuses `conversation.history` and `conversation.search`; no separate social search index
or archive backfill exists. Contact conversations have no `handlerPid`. Other conversation kinds
retain their ordinary handler requirement.

## Open network: `atproto.*`

A Ship can publish public records and files on the open network, the
[AT Protocol](https://atproto.com) network that Bluesky and other apps read.
The deployment's optional `PDS` service hosts one public repository per Ship;
see [The open network](../architecture/open-network.md). Only what the person
chooses to make public goes there. Messages, contacts and the rest of the Ship
never do. Without the binding, these calls fail as unavailable.

A Ship's account is a `did:plc` whose handle is the Ship's hostname, for
example `alice.ship.space`. The Ship's first outward act creates it: a publish,
a message request or another call to a Ship.
`atproto.identity` returns `null` until then. While
the profile is private, writes and uploads are refused with a message naming
People.

`atproto.identity` also lists what the operator has taken down on the PDS,
oldest first, with the reason the operator gave; readers on the open network no
longer see those. While the whole account is down, its `status` is
`takendown`, and writes, uploads and calls to other Ships fail. See
[takedowns](../architecture/open-network.md#takedowns).

Only the signed-in person and their Ship may publish. Other processes, Crew
included, other accounts and machines are refused whatever their capabilities.
When the Ship calls `atproto.write`, the person approves it first unless an
approval rule allows it. The approval shows the handle the publish speaks as,
the full address, every change and the files its records carry. The person
writing directly is not asked. After approval the Kernel checks the profile
again, so a profile made private meanwhile stops the publish.

```ts
type AtprotoSyscalls = {
  "atproto.identity": {
    args: Record<string, never>;
    result: { identity: PublicRepositoryAccount | null; takedowns: PublicTakedown[] };
  };
  "atproto.write": {
    args: { writes: PublicRecordWrite[] };
    result: {
      commit: { cid: string; rev: string };
      results: Array<{ uri: string; cid: string | null }>;
    };
  };
  "atproto.blob.upload": {
    args: { mimeType: string };
    result: { blob: PublicBlobRef };
  };
  "atproto.blob.read": {
    args: { cid: string };
    result: { mimeType: string; size: number };
  };
};

type PublicRepositoryAccount = { did: string; handle: string; host: string; status?: "takendown" };
type PublicTakedown = {
  subject:
    | { $type: "com.atproto.admin.defs#repoRef"; did: string }
    | { $type: "com.atproto.repo.strongRef"; uri: string; cid: string }
    | { $type: "com.atproto.admin.defs#repoBlobRef"; did: string; cid: string; recordUri?: string };
  ref: string;            // the operator's reference, such as an audit event ID
  reason: string | null;
  at: number;             // milliseconds since the epoch
};
type PublicRecordWrite =
  | { action: "create"; collection: string; rkey?: string; record: JsonObject }
  | { action: "put"; collection: string; rkey: string; record: JsonObject }
  | { action: "delete"; collection: string; rkey: string };
type PublicBlobRef = { $type: "blob"; ref: { $link: string }; mimeType: string; size: number };
```

`atproto.write` commits one to ten changes together, up to 64 KiB of JSON, and
returns one result per change in order; a delete has no record CID. A
collection is any valid NSID except one a Ship feature owns. Today those are
`space.ship.profile`, the profile, and `app.bsky.actor.profile`, the profile
as Bluesky shows it, which change only in People. Ship's own
lexicons use the `space.ship.*` namespace and live in `lexicons/space/ship/`.

`atproto.blob.upload` takes a file of any type, up to 48 MiB, as a request body
of declared length, and streams it to the repository. Uploading does not ask:
nothing serves the file until a published record references it, so put the
returned `blob` in a record and publish that. An upload that no record
references within six hours expires. `atproto.blob.read` returns one of the
Ship's own files, including one no record references yet, as the response body.
Approval previews use it.

## Processes: `proc.*`

Requests forwarded to a Process preserve its protocol error code and retryability.
A missing Process returns `404` with `retryable: false`; invalid targets and
authorization failures return terminal `400` and `403` errors. In particular, an
approval callback for a deleted Process must not be retried as a server failure.

`proc.*` controls GSV AI processes. These are long-lived agent processes, not shell commands.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `proc.list` | `handleProcList` | Reads the kernel process registry. Each entry reports whether it occupies its owner's one personal-process slot. Root defaults to all processes and may filter by `uid`; non-root is always scoped to its owning human. |
| `proc.observe` | Kernel | Adds an owned Process to the current user connection's raw-activity observation set. Reasoning, output, tool, retry, HIL, and finish signals then reach that connection even when it does not own the run route. |
| `proc.unobserve` | Kernel | Removes an owned Process from the current connection's observation set. |
| `proc.spawn` | `handleProcSpawn` | Resolves the run-as identity (the personal agent for a parentless default, the parent for an inherited child, or explicit `runAs`), registers a process, sends kernel-only `proc.setidentity`, and optionally admits the initial prompt. |
| `proc.send` | Process DO `handleProcSend` | Admits work into the target process history. A direct user message supersedes the active run; process and scheduler messages remain FIFO queued. Attachments are revision-bound resource blocks. The Process validates and retains any non-owned source before generation. Kernel-owned paths can preallocate a run id, which the Process reconciles against active, queued, and recorded admissions. |
| `proc.ipc.send` | `handleProcIpcSend` | Process-callable same-owner IPC. Validates that the caller is a registered process, the target exists, and source/target owners match, then sends kernel-only `proc.ipc.deliver` to the target Process DO. The target receives a visible user message envelope and starts or queues a run. |
| `proc.ipc.call` | `handleProcIpcCall` | Process-callable same-owner IPC. Ordinary calls are bounded: they create a call id and deadline, then later send either `ipc.reply` or `ipc.timeout` to the source process. Kernel-owned delegation may supervise the call instead: each checkpoint renews the result route and sends `ipc.overdue` without cancelling the worker. The worker's ordinary final assistant output is its durable caller result and does not require human-facing message or yield commands. The syscall returns after acceptance, not after the target replies. |
| `proc.abort` | Process DO | Cancels the active run. Converts outstanding tool calls to error results, sends `request.cancel` for active tool, CodeMode, and routed provider requests, clears pending HIL and current run, emits `proc.run.finished` with `status: "aborted"`, and may promote the next queued run. Cancellation is nonblocking and late results cannot mutate the successor run. An optional `runId` prevents a stale abort from stopping a successor. |
| `proc.hil` | Process DO | Resolves a pending human-in-the-loop request. `approve` dispatches the original syscall; `deny` appends a synthetic error tool result. `remember: true` with `approve` adds an allow rule for the syscall and its target to the owner's approval policy, which every process of that owner follows; `remembered` reports whether the rule was added. A request without one target adds none. |
| `proc.kill` | Process DO | Optionally archives the process history under the run-as agent's home, promotes referenced media into immutable archive objects, clears live process media, and wipes Process DO state. After success the Kernel removes the process registry entry. |
| `proc.history` | Process DO | Returns paged Process activity, message count, pending HIL, and context pressure. `format: 2` adds typed records and durable revision/reset metadata; `since` returns complete changed groups from an opaque cursor. Unexpected run or scheduling failures persist a `runtime.failed` event with reason `tick.error` or `schedule.error`, including failures before any model response. Offset paging reads from the beginning; `tail`, `beforeMessageId`, and `afterMessageId` select bounded pages. `includeMessages: false` returns status only. Historical/status pages never advance a synchronization cursor. The original `messages` projection remains available for older clients. See [Process History](../architecture/process-history.md). |
| `proc.trace` | Process DO | Returns the bounded wall-clock span tree for recent runs. Run, context assembly, inference, reasoning, model output, tool execution, approval, and Message delivery spans carry timing plus references into `proc.history`; the trace does not duplicate private payloads. Trace state is cleared with Process history and removed by `proc.kill`. |
| `proc.history.policy.get` | Process DO | Returns the process context-overflow policy. The default is `auto-compact` at 90% pressure with a 40% post-compaction target. |
| `proc.history.policy.set` | Process DO | Sets the process context-overflow policy. Supported `overflow` values are `auto-compact` and `fail`; the policy is applied during run preflight and after a provider-confirmed overflow. Provider overflow does not advance the main generation fallback chain. |
| `proc.history.compact` | Process DO | Archives an old history prefix, inserts a typed `history.compacted` summary event, and records a `compaction` segment. Idle calls require a supplied or generated summary and exactly one of `keepLast`, `throughMessageId`, or `targetPressure`. An active process may submit its own `summary` without a selector: the Kernel supplies its owning tool identity, and `{ ok: true, pid, pending: true }` acknowledges a handover queued for installation after current tools finish. |
| `proc.history.segment.read` | Process DO | Reads a compacted segment without restoring active history. `format: 2` adds typed records with stable segment ordinals and explicit unknown historical timestamps/linkage. Pages do not have a live synchronization cursor. |
| `proc.history.segments` | Process DO | Lists compacted segments and context epochs, including immutable archive paths for closed records. |
| `proc.fork` | `handleProcFork` | Creates a new process from committed source history through a raw `throughMessageId`, a canonical Conversation message's `throughRunId`, or a compacted `segmentId`. Run selection resolves to the corresponding Process input boundary. Its label defaults to `Branch of <source label>` and the canonical label is returned. Segment restore includes the live suffix present at the compaction boundary unless `includeLiveSuffix: false`. Active work, queued input, tools, and HIL are not copied. |
| `proc.reset` | Process DO | Archives the non-empty history, clears active execution state, queues, process media, and messages, then increments the history generation. |
| `proc.ipc.deliver` | Process DO direct path | Kernel-only through public dispatch. Delivers a Kernel-validated IPC envelope to the target process. A bounded call marks the run as returning to its caller, omits terminal human-delivery instructions, and completes the Kernel call from `proc.run.finished.result` rather than `delivery`. |
| `proc.history.export` | Process DO direct path | Kernel-only syscall used by `proc.fork` to materialize committed history as archive paths. |
| `proc.history.import` | Process DO direct path | Kernel-only syscall used by `proc.fork` to initialize an empty target process from exported archives. |
| `proc.setidentity` | Process DO direct path | Kernel-only through public dispatch. Stores pid, identity, interaction mode, initial label, and auto-title policy. |

```ts
type ProcAiConfig = { version: 2; modelId?: string; reasoning?: string; updatedAt: number };
type ProcHilRequest = {
  pid: string;
  requestId: string;
  runId: string;
  conversationId?: string;
  callId: string;
  toolName: string;
  syscall: string;
  // Process-resolved approval scope (for example `gsv` or a connected target).
  target: string;
  args: Record<string, unknown>;
  // The model's one-sentence purpose for the person: what this call does for them.
  purpose?: string;
  createdAt: number;
};

type ProcToolResultOutcome = "completed" | "failed" | "cancelled" | "denied";
type ProcHistoryToolResultContent = {
  toolName: string;
  isError: boolean;
  outcome: ProcToolResultOutcome;
  toolCallId: string | null;
  output: unknown;
};
type ProcHistoryMessageBase = {
  id?: number;
  runId?: string;
  timestamp?: number;
  origin?: InteractionOrigin;
  metadata?: ProcMessageMetadata;
};
type ProcHistoryMessage = ProcHistoryMessageBase & {
  role: "user" | "assistant" | "system" | "toolResult";
  content: unknown; // ProcHistoryToolResultContent when role is "toolResult"
};

type ProcArchiveEntry = {
  generation: number;
  messages: number;
  path: string;
};

type ProcHistorySegment = {
  id: string;
  generation: number;
  kind: "compaction";
  fromMessageId: number;
  toMessageId: number;
  archivePath: string;
  summaryMessageId: number | null;
  createdAt: number;
};

type ProcContextEpoch = {
  id: string;
  generation: number;
  state: "live" | "closed";
  r12yRevision: number;
  r12yCount: number;
  observedR12yRevision: number;
  createdAt: number;
  closedAt?: number;
  closeReason?: string;
  archivePath?: string;
};

type ProcHistoryContextPolicy = {
  overflow: "auto-compact" | "fail";
  compactAtPressure: number;
  compactToPressure: number;
  updatedAt: number;
};

type ProcIpcSendArgs = {
  pid: string;
  message: string;
  metadata?: Record<string, unknown>;
};

type ProcIpcDeliverArgs = {
  runId: string;
  sourcePid: string;
  source: ProcessIdentity;
  message: string;
  metadata?: Record<string, unknown>;
  sentAt: number;
  call?: {
    callId: string;
    deadlineAt: number;
  };
};

type ProcIpcSendResult =
  | { ok: true; status: "started"; pid: string; sourcePid: string; runId: string; queued?: boolean }
  | OperationError;

type ProcIpcCallArgs = ProcIpcSendArgs & {
  timeoutMs?: number;
};

type ProcIpcCallResult =
  | { ok: true; status: "started"; callId: string; pid: string; sourcePid: string; runId: string; deadlineAt: number; queued?: boolean }
  | OperationError;

type ProcessSyscalls = {
  "proc.list": {
    args: { uid?: number };
    result: { processes: Array<{ pid: string; uid: number; username: string; interactive: boolean; personal: boolean; parentPid: string | null; state: string; activeRunId: string | null; queuedCount: number; lastActiveAt: number | null; label: string | null; createdAt: number; cwd: string }> };
  };

  "proc.spawn": {
    args: { runAs?: string; interactive?: boolean; label?: string; prompt?: string; parentPid?: string; cwd?: string; ai?: { modelId?: string; reasoning?: string } };
    result: { ok: true; pid: string; label?: string; cwd: string } | OperationError;
  };

  "proc.observe": {
    args: { pid: string };
    result: { ok: true; pid: string };
  };

  "proc.unobserve": {
    args: { pid: string };
    result: { ok: true; pid: string };
  };

  "proc.send": {
    args: { pid?: string; message: string; selectedTarget?: string; media?: ResourceBlock[] };
    result: { ok: true; status: "started"; runId: string; queued?: boolean; replayed?: "active" | "queued" | "recorded" } | OperationError;
  };

  "proc.ipc.send": {
    args: ProcIpcSendArgs;
    result: ProcIpcSendResult;
  };

  "proc.ipc.call": {
    args: ProcIpcCallArgs;
    result: ProcIpcCallResult;
  };

  "proc.ipc.deliver": {
    args: ProcIpcDeliverArgs;
    result: ProcIpcSendResult;
  };

  "proc.abort": {
    args: { pid?: string; runId?: string };
    result: { ok: true; pid: string; aborted: boolean; runId?: string; interruptedToolCalls?: number; continuedQueuedRunId?: string } | OperationError;
  };

  "proc.hil": {
    args: { pid?: string; requestId: string; decision: "approve" | "deny"; remember?: boolean };
    result: { ok: true; pid: string; requestId: string; decision: "approve" | "deny"; resumed: boolean; remembered?: boolean; pendingHil?: ProcHilRequest | null } | OperationError;
  };

  "proc.kill": {
    args: { pid: string; archive?: boolean };
    result: { ok: true; pid: string; archivedMessages: number; archivedTo?: string; archives: ProcArchiveEntry[]; contextEpochArchives?: string[] } | OperationError;
  };

  "proc.history": {
    args: { pid?: string; format?: 2; since?: string; includeMessages?: boolean; limit?: number; offset?: number; beforeMessageId?: number; afterMessageId?: number; tail?: boolean };
    result: ProcHistoryResult; // format 2 adds ProcHistoryRecord[], cursor, historyRevision, historyGeneration, historyResetRevision, reset, hasMore
  };

  "proc.trace": {
    args: { pid?: string; runId?: string; limit?: number };
    result: { ok: true; pid: string; spans: ProcTraceSpan[]; spanCount: number; truncated: boolean; activeRunId: string | null } | OperationError;
  };

  "proc.history.policy.get": {
    args: { pid?: string };
    result: { ok: true; pid: string; policy: ProcHistoryContextPolicy } | OperationError;
  };

  "proc.history.policy.set": {
    args: { pid?: string; overflow?: "auto-compact" | "fail"; compactAtPressure?: number; compactToPressure?: number };
    result: { ok: true; pid: string; policy: ProcHistoryContextPolicy } | OperationError;
  };

  "proc.history.compact": {
    args: { pid?: string; summary?: string; generateSummary?: boolean; keepLast?: number; throughMessageId?: number; targetPressure?: number };
    result: { ok: true; pid: string; pending: true } | { ok: true; pid: string; segment: ProcHistorySegment; archivedMessages: number; archivedTo: string; summaryMessageId: number } | OperationError;
  };

  "proc.history.segment.read": {
    args: { pid?: string; segmentId: string; format?: 2; limit?: number; offset?: number };
    result: ProcHistorySegmentReadResult; // format 2 adds ProcHistoryArchivedRecord[]
  };

  "proc.history.segments": {
    args: { pid?: string };
    result: { ok: true; pid: string; segments: ProcHistorySegment[]; epochs: ProcContextEpoch[] } | OperationError;
  };

  "proc.fork": {
    args: { pid?: string; segmentId?: string; throughMessageId?: number; throughRunId?: string; label?: string; includeLiveSuffix?: boolean };
    result: { ok: true; pid: string; label: string; sourcePid: string; segment?: ProcHistorySegment; throughMessageId?: number; restoredMessages: number; includedLiveSuffix: boolean } | OperationError;
  };

  "proc.history.export": {
    args: { segmentId?: string; throughMessageId?: number; throughRunId?: string; includeLiveSuffix?: boolean };
    result: { ok: true; sourcePid: string; archivePaths: string[]; temporaryArchivePaths: string[]; segment?: ProcHistorySegment; throughMessageId?: number; includedLiveSuffix: boolean } | OperationError;
  };

  "proc.history.import": {
    args: { archivePaths: string[] };
    result: { ok: true; pid: string; restoredMessages: number } | OperationError;
  };

  "proc.reset": {
    args: { pid?: string };
    result: { ok: true; pid: string; archivedMessages: number; archivedTo?: string; archives: ProcArchiveEntry[]; contextEpochArchives?: string[] } | OperationError;
  };

  "proc.setidentity": {
    args: { pid: string; identity: ProcessIdentity; interactive?: boolean; title?: string; autoTitle?: boolean };
    result: { ok: true };
  };

  "proc.ai.config.get": {
    args: { pid?: string };
    result: { ok: true; pid: string; config: ProcAiConfig | null } | OperationError;
  };

  "proc.ai.config.set": {
    args: { pid?: string; clear: true } | { pid?: string; modelId?: string | null; reasoning?: string | null };
    result: { ok: true; pid: string; config: ProcAiConfig | null } | OperationError;
  };
};
```

`proc.ai.config.get` and `proc.ai.config.set` read and update process-local model
and reasoning preferences for the next run. `modelId` names an entry in the owning
human's layered model stack and puts it first; ordinary fallbacks still apply.
If that model is later removed, the next Process configuration resolution
clears the missing model preference and inherits the owner's remaining stack.
Reasoning preferences and conversation history are retained. Explicitly setting
an unknown model is still rejected.
`clear: true` returns both preferences to the agent/account defaults. The optional
`proc.spawn.ai` object uses the same preferences, validated by the Kernel and
stored with the Process identity before an initial prompt can start. Omitting
`ai` inherits account defaults and does not copy a parent's process-local choices.

`proc.ipc.deliver`, `proc.history.export`, `proc.history.import`, and
`proc.setidentity` are kernel-only. User and device callers receive a forbidden
response. Export and import use normal syscall frames; their Process Durable
Object methods are routing details rather than a second semantic API.

## Responsibilities: `r12y.*`

`r12y.*` is the Kernel-owned ledger for unresolved work that must survive the
current Process run. The Kernel derives the owner from the authenticated caller.
Ship can inspect the owner's ledger; a child Process sees its own assignments
and their ancestor records, and may update only its own assignment.

| Syscall | Behavior |
|---|---|
| `r12y.list` | Lists current records, optionally filtered by exact ids, state, assignee, or parent. Terminal records are hidden unless requested. |
| `r12y.get` | Reads one visible record and the owner's current ledger revision. Ids are `r12y:<uuid>`; every `r12y.*` id argument also accepts the bare UUID and restores the prefix. |
| `r12y.create` | Creates an open responsibility, or returns the existing record for the same stable dedupe key. |
| `r12y.update` | Applies an optimistic revision-checked state or metadata transition and appends it to the ordered journal. |
| `r12y.changes` | Pages ordered transitions after a known revision for context recovery. |
| `r12y.source.list` | Lists Kernel-defined required contracts and configurable responsibility sources for the caller owner. |
| `r12y.source.update` | Enables or disables one configurable source for the caller owner. Required contracts are immutable, and source payload storage remains owned by its subsystem. |

Setting a Ship-assigned responsibility to `waiting` defaults `nextCheckAtMs` to
24 hours later, or an earlier future deadline, when no future check exists. The
same applies when explicitly returning a waiting assignment to Ship. An explicit
`patch.nextCheckAtMs` is respected; `null` clears the check. Other metadata edits
do not renew it. At the check, Ship must review the work before yielding, even if
its blocker is unchanged. Reasserting `waiting` renews an elapsed default check.

```ts
type ResponsibilityState = "open" | "active" | "waiting" | "resolved" | "cancelled";
type ResponsibilityAssignee =
  | { kind: "ship" }
  | { kind: "process"; processId: string };

type ResponsibilitySourcePolicy =
  | {
      id: "interaction.response" | "process.delegation" | "schedule.due";
      name: string;
      description: string;
      control: "required";
      enabled: true;
      defaultEnabled: true;
    }
  | {
      id:
        | "memory.review"
        | "mail.received"
        | "machine.added"
        | "adapter.connected"
        | "adapter.auth_required";
      name: string;
      description: string;
      control: "configurable";
      enabled: boolean;
      defaultEnabled: boolean;
      updatedAtMs?: number;
    };

type ResponsibilityRecord = {
  id: string;
  ownerUid: number;
  parentId?: string;
  title: string;
  details?: Record<string, unknown>;
  source:
    | { kind: "account"; uid: number; username: string }
    | { kind: "process"; processId: string; runId?: string }
    | { kind: "event"; eventType: string; eventId: string }
    | { kind: "schedule"; scheduleId: string }
    | { kind: "system"; component: string };
  audience?: { conversationIds: string[] };
  assignee: ResponsibilityAssignee;
  state: ResponsibilityState;
  priority: "low" | "normal" | "high" | "critical";
  dueAtMs?: number;
  nextCheckAtMs?: number;
  blocker?: string;
  leaseExpiresAtMs?: number;
  dedupeKey?: string;
  resolution?: Record<string, unknown>;
  revision: number;
  createdAtMs: number;
  updatedAtMs: number;
  resolvedAtMs?: number;
};

type ResponsibilitySyscalls = {
  "r12y.list": {
    args: { ids?: string[]; states?: ResponsibilityState[]; assigneeProcessId?: string; parentId?: string; includeTerminal?: boolean; limit?: number; offset?: number };
    result: { responsibilities: ResponsibilityRecord[]; count: number; revision: number };
  };
  "r12y.get": {
    args: { id: string };
    result: { responsibility: ResponsibilityRecord; revision: number };
  };
  "r12y.create": {
    args: { title: string; details?: Record<string, unknown>; parentId?: string; audience?: { conversationIds: string[] }; assignee?: ResponsibilityAssignee; priority?: ResponsibilityRecord["priority"]; dueAtMs?: number; nextCheckAtMs?: number; blocker?: string; leaseExpiresAtMs?: number; dedupeKey?: string };
    result: { responsibility: ResponsibilityRecord; created: boolean; revision: number };
  };
  "r12y.update": {
    args: { id: string; expectedRevision?: number; patch: Partial<Omit<ResponsibilityRecord, "id" | "ownerUid" | "source" | "revision" | "createdAtMs" | "updatedAtMs" | "resolvedAtMs">> };
    result: { responsibility: ResponsibilityRecord; revision: number };
  };
  "r12y.changes": {
    args: { afterRevision: number; limit?: number };
    result: { transitions: Array<{ revision: number; responsibilityId: string; record: ResponsibilityRecord }>; revision: number; hasMore: boolean };
  };
  "r12y.source.list": {
    args: Record<string, never>;
    result: { sources: ResponsibilitySourcePolicy[] };
  };
  "r12y.source.update": {
    args: {
      id:
        | "memory.review"
        | "mail.received"
        | "machine.added"
        | "adapter.connected"
        | "adapter.auth_required";
      enabled: boolean;
    };
    result: { source: ResponsibilitySourcePolicy };
  };
};
```

## Repositories: `repo.*`

`repo.*` is the kernel-level interface to ripgit repositories. It exposes versioned content, history, diffs, imports, and atomic commits without modeling a Git index or separate `add` step. In the native GSV shell, each filesystem mutation under a writable `/src/repos/{owner}/{repo}` path commits immediately to that repo's configured ref. Direct `repo.apply` callers submit one explicit atomic commit that may contain multiple operations.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `repo.list` | `handleRepoList` | Lists home, workspace, public, and registered user repositories visible to the caller, including each registered repo's configured ref. Optional `owner` filters by repo owner. |
| `repo.create` | `handleRepoCreate` | Creates a repository by writing an empty initial commit to `ref`, default `main`, and records that ref for the `/src/repos` mount. Existing refs return `created: false`. Only root, wildcard, or the username owner can write. |
| `repo.refs` | `handleRepoRefs` | Reads heads and tags. Allows owned and public repositories. |
| `repo.read` | `handleRepoRead` | Reads a tree or file at `repo`, `ref`, and `path`. Defaults `ref` to `main` and `path` to root. Binary files return `content: null`. |
| `repo.search` | `handleRepoSearch` | Searches text in a repo, optionally under `prefix`. Requires a non-empty query. |
| `repo.log` | `handleRepoLog` | Reads first-parent commit history. `limit` defaults to 30 and clamps to 1-100; `offset` defaults to 0. |
| `repo.diff` | `handleRepoDiff` | Reads one commit diff. Requires `commit`; `context` defaults to 3 and clamps to 0-20. |
| `repo.compare` | `handleRepoCompare` | Compares `base` and `head` refs or hashes. `stat: true` omits hunks from ripgit. |
| `repo.apply` | `handleRepoApply` | Atomically commits `put`, `delete`, and `move` operations to one ref and records that ref for the `/src/repos` mount. `expectedHead` enables optimistic concurrency. `allowEmpty` permits an empty commit. |
| `repo.import` | `handleRepoImport` | Imports or refreshes a repo from an upstream Git URL/ref into a local ripgit repo and records the local ref for the `/src/repos` mount. Omit `remoteUrl` to pull from the repo's stored upstream. |
| `repo.delete` | `handleRepoDelete` | Deletes a writable ripgit repository and unregisters its repo metadata. |

Write access is intentionally narrower than read access. Non-root users can write repos owned by their username. Public repos are readable but not writable unless ownership also matches. Native filesystem writes have no separate index or working tree: each write commits directly to the repo ref exposed at `/src/repos/{owner}/{repo}`.

```ts
type RepoDiffFile = {
  path: string;
  status: "added" | "deleted" | "modified";
  oldHash?: string;
  newHash?: string;
  hunks?: Array<{
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: Array<{ tag: "context" | "add" | "delete" | "binary"; content: string }>;
  }>;
};

type RepoSyscalls = {
  "repo.list": {
    args: { owner?: string };
    result: { repos: Array<{ repo: string; owner: string; name: string; kind: "home" | "workspace" | "user"; writable: boolean; public: boolean; ref?: string; baseRef?: string; description?: string; updatedAt?: number }> };
  };

  "repo.create": {
    args: { repo: string; ref?: string; description?: string };
    result: { repo: string; ref: string; head: string | null; created: boolean };
  };

  "repo.refs": {
    args: { repo: string };
    result: { repo: string; heads: Record<string, string>; tags: Record<string, string>; remotes?: Record<string, string> };
  };

  "repo.read": {
    args: { repo: string; ref?: string; path?: string };
    result:
      | { repo: string; ref: string; path: string; kind: "tree"; entries: Array<{ name: string; path: string; mode: string; hash: string; type: "tree" | "blob" | "symlink" }> }
      | { repo: string; ref: string; path: string; kind: "file"; size: number; isBinary: boolean; content: string | null };
  };

  "repo.search": {
    args: { repo: string; ref?: string; query: string; prefix?: string };
    result: { repo: string; ref: string; query: string; prefix?: string; truncated?: boolean; matches: Array<{ path: string; line: number; content: string }> };
  };

  "repo.log": {
    args: { repo: string; ref?: string; limit?: number; offset?: number };
    result: { repo: string; ref: string; limit: number; offset: number; entries: Array<{ hash: string; treeHash: string; author: string; authorEmail: string; authorTime: number; committer: string; committerEmail: string; commitTime: number; message: string; parents: string[] }> };
  };

  "repo.diff": {
    args: { repo: string; commit: string; context?: number };
    result: { repo: string; commitHash: string; parentHash?: string | null; stats: { filesChanged: number; additions: number; deletions: number }; files: RepoDiffFile[] };
  };

  "repo.compare": {
    args: { repo: string; base: string; head: string; context?: number; stat?: boolean };
    result: { repo: string; base: string; head: string; stats: { filesChanged: number; additions: number; deletions: number }; files: RepoDiffFile[] };
  };

  "repo.apply": {
    args: { repo: string; ref?: string; message: string; expectedHead?: string; allowEmpty?: boolean; ops: Array<{ type: "put"; path: string; content?: string; contentBase64?: string } | { type: "delete"; path: string; recursive?: boolean } | { type: "move"; from: string; to: string }> };
    result: { ok: true; repo: string; ref: string; head: string | null };
  };

  "repo.import": {
    args: { repo: string; ref?: string; remoteUrl?: string; remoteRef?: string; message?: string };
    result: { repo: string; ref: string; head: string | null; changed: boolean; remoteUrl: string; remoteRef: string; trackingRef?: string; upstreamHead?: string; upstreamChanged?: boolean; localChanged?: boolean; diverged?: boolean };
  };

  "repo.delete": {
    args: { repo: string };
    result: { deleted: boolean; repo: string };
  };

  "repo.visibility.set": {
    args: { repo: string; public: boolean };
    result: { changed: boolean; repo: string; public: boolean };
  };
};
```

## Cloud instances and browser control

The optional instance service owns browser starts, deadlines, stop, profiles and
usage. Kernel derives installation and human owner scope. Management calls are
available through native `instance` and `browser` shell commands; ordinary browser
commands run on the returned target. See [cloud browsers](/how-to/cloud-browsers).

The `computer` template adds temporary Linux targets using the same machine
syscalls, streamed bodies, shell sessions and cancellation. A new request ID
creates a new computer; profile and fresh-browser options are rejected.
Computers have independent concurrency and time allowances. Catalog and list
responses include `usageByKind.browser` and `usageByKind.linux`; `usage` retains
the browser allowance for existing clients. See [cloud computers](/how-to/cloud-computers).
The service verifies each machine boot before admitting requests and never
starts a replacement for a lost instance. Detached shell sessions survive
connection loss within that instance's lifetime; physical stop terminates them.
A computer's `expiresAt` moves later while it is in use: each request, and each
shell session still running within its own timeout (none with `timeout: 0`),
keeps it up for 30 more minutes, within the template's `maxLifetimeSeconds` from admission and the
remaining allowance. `lifetimeSeconds` sets the first expiry. Each extension
reserves its added time.
When a computer's lifetime expires, the service saves `/workspace`, up to 1 GiB
compressed, before destroying the computer; an earlier stop saves nothing. The
instance's `workspace` reports `saving`, then `saved` with `bytes` and the save's
`expiresAt` 7 days later, or `failed`, and `deleted` once the save is gone.
`fromInstanceId` on `sys.instance.start` names one of the owner's computers, by
instance or target ID, whose save is still kept. The new computer reports
`restore.status` `pending`, becomes ready only after the restore, and then
reports `restored`. A restore that fails fails the start.

A start requires a persisted request ID. Repeating the same ID and arguments
returns the same instance, including after it becomes terminal. With a new request
ID, ordinary starts reuse the owner's ready or starting automatic browser without
extending its lifetime or reserving more usage. `fresh: true` explicitly creates
a separate temporary browser. Ordinary new browsers automatically use the
account's automatic saved-login profile. Its durable `automatic` marker
distinguishes it from explicitly created profiles. Ordinary starts only reuse a
browser attached to that automatic profile; deleting it never selects another
explicit profile. Every start request retains its own receipt, including
when it reused an instance. The start result is `{ instance, disposition }`,
where `disposition` is `created` or `reused` and remains stable on replay.
Instance selectors accept the full instance ID, its exact displayed target ID,
or the original start request ID. Unknown instance IDs fail; an unknown request
ID returns `instance: null`, and stopping it fences any future admission of that
request. Instance reservations and concurrency are space-wide, while
access to instances, profiles and human requests is owner-scoped.

`sys.instance.list` returns active instances. `includeTerminal: true` also
includes the owner's 64 most recently created terminal instances. Inventory
omits `persistence.issues`; use `sys.instance.get` for recent details. Older
terminal records retain compact identity/status receipts for exact selectors
and start-request replay, but discard `persistence`, `reason` and `diagnosticRef`.
The private runtime is discarded at termination. Monthly usage and saved
profiles have independent lifetimes.

Usage starts at readiness and ends at the earlier of fixed `expiresAt` or
confirmed termination. Settlement rounds up once to seconds, caps by the
reservation, and assigns each started second to its UTC month. Cleanup retains
the reservation until termination is confirmed but cannot add usage past expiry.

`sys.browser.profile.list` accepts an optional nonnegative `offset` and returns
`{ profiles, total, nextOffset? }`. Each page contains at most 32 summaries in
creation order, excluding storage `usage` and `issues`; `sys.browser.profile.get`
retrieves those details for one profile. Usage metadata has a 64 KiB aggregate
budget; `siteCount` and `sitesTruncated` identify omitted site breakdowns while
byte totals remain exact. These metadata limits never truncate saved state.

Instance `persistence` and browser-profile results distinguish `saved`, `partial`
and `failed` saves. A partial save commits supported sites and retains the failed
origins' previous storage and matching cookies. Its `issues` list contains each
origin, `unsupported` or `unavailable` reason, message, diagnostic reference and
optional `retainedAt` timestamp. Snapshot `savedAt` does not imply those sites
were updated. Partial saves allow ordinary stop; a whole-save failure preserves
the previous snapshot and keeps the browser running. `force: true` explicitly
discards unsaved changes.

`handoff.open`, `handoff.finish`, `browser.watch`,
and `browser.input` require a directly signed-in human.
Processes cannot use them. A process's handoff request requires a writable
responsibility ID. Only a pending or active handoff puts that work into waiting;
retrying a terminal request reconciles completion without blocking the work again.
Cancelling or resolving the linked responsibility commits locally even if the
instances service is unavailable. Kernel-owned links and scheduled reconciliation
retry human-control cleanup independently of editable work details and survive
restart. Live links are checked every five seconds; provider-side stop, expiry,
profile deletion or failure reopens the matching waiting work. Service failures
retain a private diagnostic and back off retries to at most one minute.
`input` accepts a
bounded JSON body describing a click, key, text, scroll or tab selection. Viewing
does not create a handoff or pause automation. Input names the displayed tab and
document, and rejects a changed document before dispatch. Human and agent input
actions are serialized; recent human activity gets priority automatically. Images
and typed input are not syscall arguments or agent history. Automation on the
instance is fenced while a human request is pending or active. Completion closes
input admission and waits for accepted input before resuming automation.

`browser.watch({ instanceId, tabId? })` returns `{ watchId, version: 1 }` and an
open binary body containing image and state records. Omit `tabId` to follow the
active tab. Clients drain frames as they display them; a small binary receive
window and replacement of unsent images keep slow viewers from building an
unbounded backlog. Cancelling the body closes only that viewer. Four viewers
may share an instance; their capture producer is shared per page.
See [browser view records](/reference/websocket-protocol#browser-view-records).

The following argument and result types are exported from
`@humansandmachines/gsv/protocol`:

```ts
type InstanceSyscalls = {
  "sys.instance.catalog": { args: SysInstanceCatalogArgs; result: SysInstanceCatalogResult };
  "sys.instance.start": { args: SysInstanceStartArgs; result: SysInstanceStartResult };
  "sys.instance.list": { args: SysInstanceListArgs; result: SysInstanceListResult };
  "sys.instance.get": { args: SysInstanceGetArgs; result: SysInstanceGetResult };
  "sys.instance.stop": { args: SysInstanceStopArgs; result: SysInstanceStopResult };
  "sys.browser.profile.create": { args: SysBrowserProfileCreateArgs; result: SysBrowserProfileCreateResult };
  "sys.browser.profile.list": { args: SysBrowserProfileListArgs; result: SysBrowserProfileListResult };
  "sys.browser.profile.get": { args: SysBrowserProfileGetArgs; result: SysBrowserProfileGetResult };
  "sys.browser.profile.save": { args: SysBrowserProfileSaveArgs; result: SysBrowserProfileSaveResult };
  "sys.browser.profile.delete": { args: SysBrowserProfileDeleteArgs; result: SysBrowserProfileDeleteResult };
  "sys.browser.handoff.request": { args: SysBrowserHandoffRequestArgs; result: SysBrowserHandoffRequestResult };
  "sys.browser.handoff.get": { args: SysBrowserHandoffGetArgs; result: SysBrowserHandoffGetResult };
  "sys.browser.handoff.cancel": { args: SysBrowserHandoffCancelArgs; result: SysBrowserHandoffCancelResult };
  "sys.browser.handoff.open": { args: SysBrowserHandoffOpenArgs; result: SysBrowserHandoffOpenResult };
  "sys.browser.handoff.finish": { args: SysBrowserHandoffFinishArgs; result: SysBrowserHandoffFinishResult };
  "sys.browser.watch": { args: SysBrowserWatchArgs; result: SysBrowserWatchResult };
  "sys.browser.input": { args: SysBrowserInputArgs; result: SysBrowserInputResult };
};
```

## System: `sys.*`

`sys.*` covers setup, configuration, devices, workspaces, tokens, and account links.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `sys.connect` | `handleConnect` | First request on a WebSocket connection. Authenticates the credential, derives the principal kind, returns independent call/signal/implementation grants, registers peers that implement syscalls as route targets, closes older sessions for the same logical peer, and ensures a human user's personal intelligence exists. A human owner's sign-in starts their pending welcome in the background; later sign-ins recover its wake without reopening handled work. Setup mode rejects with `425` and `next: "sys.setup"`. |
| `sys.setup.assist` | `handleSysSetupAssist` | Pre-connect setup helper. Uses app AI config to guide onboarding, redacts secrets from drafts, and only accepts whitelisted non-secret patches from model output. Rejected if already connected or initialized. |
| `sys.setup` | `handleSysSetup` | Pre-connect setup-mode bootstrap. Creates first user, root password, groups/home, personal agent and owned Crew account, optional timezone and owner language preference, optional profile choice, optional AI config, optional machine token, home layout, and imports the manual. Built-in skills are served from `/sys/skills.d` rather than copied into homes. Username, password, timezone, and BCP 47 language are validated. The Kernel prepares onboarding outside the model-visible ledger until the owner first signs in or sends their first Ship message, then creates an open responsibility with no blocker. Retries preserve handled work. Setup recovery identifies the human separately from locked agent accounts. On a managed installation, a step that fails after the request is accepted answers `503` with a diagnostic ID, and the person can retry with the same credentials; a refused request answers `400` with its reason. That retry's password check is paced like `sys.connect`'s, and refuses with the same wait message while the account waits. Where setup advertises the `email-sign-in` feature (a managed Ship whose owner verified their email at signup), `password` may be omitted for a `gsv_human_` `credential` the client keeps: the person and root get no password, the credential becomes a 30-day session returned as `session`, and a retry proves itself with that session instead of a password. |
| `sys.bootstrap` | `handleSysBootstrap` | Imports `root/gsv-manual` and registers it as a public system repository. The gateway's bundled skills are served read-only at `/sys/skills.d`, not copied into homes. `GSV_MANUAL_BOOTSTRAP_UPSTREAM` accepts `owner/repo`, a git URL, or either form with `#ref`; `GSV_MANUAL_BOOTSTRAP_REF` overrides its ref. The default is the compatible immutable revision in `workers/gateway/src/kernel/sys/manual-version.json`. Existing installations refresh on authenticated activity when that revision changes; failures retain the installed copy and local edits are preserved. `wiki refresh gsv-manual` refreshes only the Manual. Requires `RIPGIT`. |
| `sys.config.get` | `handleSysConfigGet` | Reads exact config key or visible prefix. Root sees all; non-root sees own `users/<uid>/` keys and non-sensitive `config/` keys. Sensitive names such as password, token, secret, and api key are hidden from non-root. |
| `sys.config.set` | `handleSysConfigSet` | Writes a config value. Root can write any key; non-root can write permitted user-overridable keys for their own account and delegated agents, including `users/<uid>/ai/` and `users/<uid>/ui/`. Values are coerced with `String(value)`. |
| `sys.feedback` | `handleSysFeedback` | Sends an explicit report to the optional operator `FEEDBACK` service. Requires authentication and `sys.feedback`. Arguments contain an optional UUID `id` for retry correlation and optional `context` with `view`, `platform`, and app `version`. A required UTF-8 JSON body carries `message` (1–8,000 characters) and optional `activity` (at most 20 message groups and 64,000 characters); the body is limited to 512 KiB. Report content stays out of syscall ledger arguments, and service exceptions become a generic delivery error. Kernel attaches the trusted installation, space origin, caller's human owner and server version. Returns `{ id }` after the service accepts it. Delivery has a ten-second deadline; timeout or caller cancellation disposes the remote call. Reuse the report ID when retrying an uncertain delivery. |
| `sys.target.list` | `handleSysTargetList` | Lists targets accessible by owner uid or group ACL. Root sees all. Defaults to online devices only unless `includeOffline` is true. |
| `sys.target.get` | `handleSysTargetGet` | Reads one target descriptor. Missing or inaccessible targets return `target: null` rather than a permission error. |
| `sys.target.update` | `handleSysTargetUpdate` | Updates owner-managed target metadata. Root or the device owner may update the process-visible `description`; group-only device access can use the device but cannot edit its metadata. Missing or inaccessible targets return `target: null`. |
| `sys.target.delete` | `handleSysTargetDelete` | Forgets an owned physical target, disconnects any live socket for it, and revokes active machine tokens bound to that peer id. Group-only access cannot forget. For an instance target, invokes `sys.instance.stop` with its capability and agent approval checks; the instance record remains and `deleted` is false. Missing or inaccessible devices return `deleted: false`. |
| `sys.ledger.list` | `handleSysLedgerList` | Lists the ledger of dispatched syscalls, newest first, paged by `cursor`. Each line carries who, where, the call, its arguments as sent (JSON text, cut at 16 KB), the outcome, and duration; ai calls add tokens and cost. Failed responses retain their reported `error` message, capped at 4,096 characters; older entries may omit it. Provider metadata and response bodies are not copied into that field. Non-root sees the lines of its owning human; root sees all. Filters: `pid`, `target`, `callPrefix`, `since`, `until`. |
| `sys.oauth.start` | `handleSysOAuthStart` | Starts an OAuth authorization-code + PKCE flow for an AI provider, MCP server, or generic integration. Returns an authorization URL and pending flow summary. Redirects must target `/oauth/callback` on the deployed GSV origin. Non-root is scoped to self. |
| `sys.oauth.list` | `handleSysOAuthList` | Lists OAuth account summaries without access or refresh tokens. Non-root is scoped to self; root can list all or one uid. `includePending: true` also returns unexpired pending flows. |
| `sys.oauth.forget` | `handleSysOAuthForget` | Deletes a stored OAuth account. Non-root can delete only own accounts. Missing or inaccessible accounts return `forgotten: false`. |
| `sys.mcp.add` | `handleSysMcpAdd` | Connects a user-owned HTTP MCP server through the Kernel MCP client manager. Server URLs and callback hosts must use HTTPS except localhost development URLs. Returns the server summary, including `authUrl` when OAuth sign-in is required. Uses `/oauth/callback` and client metadata when possible. Non-root is scoped to self. |
| `sys.mcp.list` | `handleSysMcpList` | Lists caller-owned MCP servers with connection state, OAuth URL, discovered tools, resource count, and prompt count. Root may pass `uid`; non-root is scoped to self. |
| `sys.mcp.remove` | `handleSysMcpRemove` | Removes a caller-owned MCP server from GSV ownership metadata and the underlying MCP client manager. Missing or inaccessible servers return `removed: false`. |
| `sys.mcp.refresh` | `handleSysMcpRefresh` | Reconnects and rediscovers a caller-owned MCP server when possible. Returns the latest summary or `server: null` when inaccessible. |
| `sys.mcp.call` | `handleSysMcpCall` | Calls a tool on a caller-owned MCP server. Generated CodeMode MCP functions and the native shell `mcp call` command use this path. Native `mcp status/tools/describe/search/codemode` provide discovery around the same summaries returned by `sys.mcp.list`. |
| `sys.token.create` | `handleSysTokenCreate` | Creates a hashed human, machine, or service token; the kind is the principal kind the token authenticates as. Root may target any uid. Machine tokens must bind to one `peerId`. Raw token is returned only once. |
| `sys.token.list` | `handleSysTokenList` | Lists token metadata, including revoked tokens, never raw token values. Non-root is scoped to self; root can list all or one uid. |
| `sys.token.revoke` | `handleSysTokenRevoke` | Revokes a token by id with optional reason. Non-root can revoke only own tokens. Missing or inaccessible token returns `revoked: false`. |
| `sys.pair.create` | `handleSysPairCreate` | A signed-in human or permitted process creates an idempotent, ten-minute device invitation for a free target ID. Processes act for their human owner. The Kernel retains its secret hashed and creates no device credential yet. |
| `sys.pair.list` | `handleSysPairList` | Lists the caller's recent invitations and their pending, paired, cancelled or expired state, without secrets. An invitation is paired only while the machine credential it issued is live; forgetting the machine makes it cancelled. |
| `sys.pair.cancel` | `handleSysPairCancel` | Cancels an unused caller-owned invitation; an already-paired device and its credential remain intact. |
| `sys.pair.redeem` | `handleSysPairRedeem` | Pre-connect enrollment. Consumes one invitation and atomically registers the receiving client's persisted random machine credential for the invitation's account and target. The same credential may recover an acknowledgement; another cannot reuse the invitation. |
| `sys.link.list` | `handleSysLinkList` | User-role only. Lists identity links newest-first. Non-root is implicitly scoped to self; root may list all or filter by uid. A link made through a shared messenger also carries the name and handle that messenger reported and when it connected. |

`sys.connect`, `sys.setup`, `sys.setup.assist`, and `sys.pair.redeem` are special-cased before normal auth/capability dispatch, as are the account recovery and email sign-in calls below. Pairing redemption requires a valid human-issued invitation and retains the managed installation work gate. Other `sys.*` calls require a connected identity and are denied in setup mode.

Pairing creation uses a client-persisted UUID and 32 random bytes encoded as 64
lowercase hex characters. The receiving client persists a separate random
`gsv_machine_` credential with a 64-character hex suffix before redemption.
Its durable machine token has no automatic expiry; explicit device removal or
token revocation disconnects it. Creation and redemption secrets are excluded
from ledger arguments. The device-pairing design notes in the repository describe the invitation flow.

OAuth callbacks are handled by the Gateway HTTP route `GET /oauth/callback`.
Gateway forwards that route to the Kernel, where its composed MCP client
manager gets first chance to consume MCP OAuth callbacks before the generic
`sys.oauth.*` callback handler runs. `sys.oauth.start` callers must pass the
exact redirect URI they registered with the remote provider, normally
`https://<gsv-origin>/oauth/callback`. The Gateway also serves client metadata
at `/.well-known/oauth-client/gsv.json` for providers that accept client
metadata URLs; in those cases the `clientId` can be that metadata URL, and the
metadata document advertises the same URL as its `client_id`.

In `sys.feedback`, the existing `"zen"` context value identifies the Chat view.
It is metadata; the browser route is `/chat`.

```ts
type SystemSyscalls = {
  "sys.feedback": {
    args: {
      id?: string;
      context?: { view?: "zen" | "fleet" | "memory" | "people" | "settings"; platform?: "web" | "desktop"; version?: string };
    };
    // Required UTF-8 JSON request body:
    body: { message: string; activity?: { pid: string; messageCount: number; text: string; truncated: boolean } };
    result: { id: string };
  };

  "sys.pair.create": {
    args: { id: string; secret: string; targetId: string; label: string; replace?: boolean };
    result: { pairing: DevicePairing };
  };
  "sys.pair.list": {
    args: {};
    result: { pairings: DevicePairing[] };
  };
  "sys.pair.cancel": {
    args: { id: string };
    result: { pairing: DevicePairing };
  };
  "sys.pair.redeem": {
    args: { id: string; secret: string; credential: string };
    result: { pairing: DevicePairing; tokenId: string };
  };

  "sys.connect": {
    args: {
      protocol: 4;
      peer: { id: string; version: string; platform: string; implements?: string[] };
      auth?: { username?: string; password?: string; token?: string };
    };
    result: {
      protocol: 4;
      server: { version: string; release: string; features?: string[]; connectionId: string };
      peer: {
        id: string;
        sessionId: string;
        principal: { kind: "human" | "machine" | "service"; account: ProcessIdentity };
        grant: { calls: string[]; signals: string[]; implements: string[] };
      };
    };
  };

  "sys.setup.assist": {
    args: { lane: "quick" | "customize" | "advanced"; draft: OnboardingDraft; messages: Array<{ role: "user" | "assistant"; content: string }> };
    result: { message: string; patches: OnboardingAssistPatch[]; reviewReady: boolean; focus?: string };
  };

  "sys.setup": {
    args: { username?: string; password?: string; credential?: string; rootPassword?: string; timezone?: string; language?: string; ai?: { provider?: string; model?: string; apiKey?: string }; machine?: { peerId: string; label?: string; expiresAt?: number } };
    result: { server: { version: string; release: string; features?: string[]; deployment?: PublicDeploymentConfig }; user: ProcessIdentity; rootLocked: boolean; bootstrap?: SystemSyscalls["sys.bootstrap"]["result"]; machineToken?: { tokenId: string; token: string; tokenPrefix: string; uid: number; kind: "machine"; label: string | null; peerId: string; createdAt: number; expiresAt: number | null }; session?: { tokenId: string; expiresAt: number } };
  };

  "sys.bootstrap": {
    args: Record<string, never>;
    result: { repo: string; remoteUrl: string; ref: string; head: string | null; changed: boolean };
  };

  "sys.config.get": {
    args: { key?: string };
    result: { entries: Array<{ key: string; value: string }> };
  };

  "sys.config.set": {
    args: { key: string; value: string };
    result: { ok: true };
  };

  "sys.target.list": {
    args: { includeOffline?: boolean };
    result: { targets: Array<{ targetId: string; ownerUid: number; description: string; platform: string; version: string; online: boolean; lastSeenAt: number }> };
  };

  "sys.target.get": {
    args: { targetId: string };
    result: { target: ({ targetId: string; ownerUid: number; description: string; platform: string; version: string; online: boolean; lastSeenAt: number; implements: string[]; firstSeenAt: number; connectedAt: number | null; disconnectedAt: number | null }) | null };
  };

  "sys.target.update": {
    args: { targetId: string; description: string };
    result: { target: ({ targetId: string; ownerUid: number; description: string; platform: string; version: string; online: boolean; lastSeenAt: number; implements: string[]; firstSeenAt: number; connectedAt: number | null; disconnectedAt: number | null }) | null };
  };

  "sys.target.delete": {
    args: { targetId: string };
    result: { deleted: boolean; targetId: string; revokedTokens: number };
  };

  "sys.ledger.list": {
    args: { pid?: string; target?: string; callPrefix?: string; since?: number; until?: number; limit?: number; cursor?: string };
    result: { lines: Array<{ seq: number; timestamp: number; principalKind: string; uid: number; pid: string | null; runId: string | null; target: string; call: string; args: string; purpose?: string | null; outcome: ("ok" | "failed" | "denied" | "cancelled") | null; durationMs: number | null; tokens?: number | null; costNanoUsd?: number | null }>; nextCursor: string | null };
  };

  "sys.oauth.start": {
    args: { uid?: number; kind: OAuthConnectionKind; provider: string; accountKey?: string; label?: string; authorizationEndpoint: string; tokenEndpoint: string; clientId: string; redirectUri: string; scope?: string; resource?: string; extraAuthParams?: Record<string, string> };
    result: { authorizationUrl: string; flow: OAuthFlowSummary };
  };

  "sys.oauth.list": {
    args: { uid?: number; includePending?: boolean };
    result: { accounts: OAuthAccountSummary[]; flows?: OAuthFlowSummary[] };
  };

  "sys.oauth.forget": {
    args: { accountId: string; uid?: number };
    result: { forgotten: boolean };
  };

  "sys.oauth.device.start": {
    args: { uid?: number; kind: "ai-provider"; provider: "openai-codex"; accountKey?: string; label?: string };
    result: { flow: OAuthFlowSummary; provider: string; userCode: string; verificationUrl: string; intervalSeconds: number; expiresAt: number };
  };

  "sys.oauth.device.poll": {
    args: { uid?: number; flowId: string };
    result:
      | { status: "pending"; flow: OAuthFlowSummary; intervalSeconds: number; expiresAt: number }
      | { status: "complete"; account: OAuthAccountSummary };
  };

  "sys.mcp.add": {
    args: { uid?: number; name: string; url: string; callbackHost?: string; transport?: { type?: McpTransportType; headers?: Record<string, string> } };
    result: { server: McpServerSummary };
  };

  "sys.mcp.list": {
    args: { uid?: number };
    result: { servers: McpServerSummary[] };
  };

  "sys.mcp.remove": {
    args: { uid?: number; serverId: string };
    result: { removed: boolean };
  };

  "sys.mcp.refresh": {
    args: { uid?: number; serverId: string };
    result: { server: McpServerSummary | null };
  };

  "sys.mcp.call": {
    args: { uid?: number; serverId: string; name: string; arguments?: Record<string, unknown> };
    result: { content?: unknown; structuredContent?: unknown; isError?: boolean };
  };

  "sys.token.create": {
    args: { uid?: number; kind: "human" | "machine" | "service"; label?: string; peerId?: string; expiresAt?: number };
    result: { token: { tokenId: string; token: string; tokenPrefix: string; uid: number; kind: "human" | "machine" | "service"; label: string | null; peerId: string | null; createdAt: number; expiresAt: number | null } };
  };

  "sys.token.list": {
    args: { uid?: number };
    result: { tokens: Array<{ tokenId: string; uid: number; kind: "human" | "machine" | "service"; label: string | null; tokenPrefix: string; peerId: string | null; createdAt: number; lastUsedAt: number | null; expiresAt: number | null; revokedAt: number | null; revokedReason: string | null }> };
  };

  "sys.token.revoke": {
    args: { tokenId: string; reason?: string; uid?: number };
    result: { revoked: boolean };
  };

  "sys.link.list": {
    args: { uid?: number };
    result: { links: Array<{ adapter: string; accountId: string; actorId: string; uid: number; createdAt: number; linkedByUid: number; actorName?: string; actorHandle?: string; linkedAt?: number }> };
  };

  "account.create": {
    args: { kind: "agent"; username: string; gecos?: string; persona?: string; contextFiles?: Array<{ name: string; text: string }> };
    result: { account: ProcessIdentity; kind: "agent" };
  };

  "account.list": {
    args: { uid?: number };
    result: { accounts: Array<{ uid: number; username: string; displayName: string; relation: "self" | "personal-agent" | "agent" | "human"; runnable: boolean; capabilities?: string[]; gecos?: string }> };
  };
  "account.owner.link": {
    args: { id: string; secret: string };
    result: { url: string; expiresAt: number };
  };
  "account.recovery.options": { args: Record<string, never>; result: { emailUrl?: string; emailSignIn?: true } };
  "account.recovery.redeem": {
    args: { id: string; secret: string; proof: string; password: string; account?: "personal" | "administrator" };
    result: { username: string };
  };
  "account.recovery.code.start": { args: { id: string; username?: string; proof: string }; result: { accepted: true; expiresAt: number } };
  "account.recovery.code.redeem": { args: { id: string; proof: string; code: string; password: string }; result: { username: string } };
  "account.signin.start": { args: { id: string; secret: string; email: string; resend?: boolean }; result: { accepted: true } };
  "account.signin.redeem": {
    args: { id: string; secret: string; code: string; credential: string; label?: string };
    result: { username: string; tokenId: string; expiresAt: number };
  };
  "account.password.set": { args: { uid?: number; password: string }; result: { updated: true } };
  "account.password.status": { args: Record<string, never>; result: { set: boolean } };
};
```

`sys.oauth.device.start` and `sys.oauth.device.poll` run the device
authorization flow for providers that sign in with a code shown to the person,
currently the OpenAI Codex account. `account.create` and `account.list` manage
the personal account and its agents. Setup creates the sole human, with Ship and
Crew execution accounts. `account.create` creates only non-login agents.
`sys.setup.username` is optional: new spaces derive the internal account name from
the trusted space handle (or `owner` when that name is reserved or invalid).
Existing callers may retain an explicit setup username. `sys.connect` without
`auth.username` selects the personal account; root sign-in must name `root`.
Existing account UIDs, homes and credentials are preserved.

`account.owner.link` requires a signed-in root human and attests the Kernel's
immutable installation identity to Accounts. The browser then verifies the
external owner through the configured identity provider. `account.recovery.redeem`
is available before connection authentication, behind the ordinary installation
work gate. Accounts authorizes only a short-lived claim for the verified owner
through its deployment-granted recovery binding; redemption atomically consumes
the claim, updates the password of the chosen `account`, and revokes that account's
earlier credentials and sessions. `account` is `personal` or `administrator`;
omitting it means `administrator`. A personal account that is locked, disabled or
absent answers with `details.recovery: "personal-unavailable"` and leaves the claim
usable. The receiving browser persists its random proof before redemption.
Identical retries recover the receipt without rewriting the password; another
proof, password or account cannot reuse a consumed claim. Secrets are excluded from
the ledger.

`account.recovery.options` is available before connection authentication and
returns the operator's owner recovery page for this Ship, when one is configured,
and `emailSignIn: true` when the Ship also takes email sign-in. Neither says
anything about who owns the Ship.

Email sign-in opens a session for the personal account from a code sent to the
owner's verified email. `account.signin.start` and `account.signin.redeem` are
available before connection authentication. The client generates a UUID, a
64-hex secret and a `gsv_human_` session credential and keeps them before it
calls. `start` answers `accepted` whatever email it is given; Accounts mails a
six-digit code, valid for ten minutes, only when the email is the Ship's owner,
under the same limits as owner recovery, and `resend: true` asks again for the
same attempt. `redeem` asks Accounts to verify the code for this installation,
records the resulting one-time owner claim, and spends it on a 30-day human
session whose token is the client's credential. The claim fences the personal
account's credential generation, so a password reset or revocation since the
code was verified wins. An identical retry returns the same session without
asking Accounts again; another credential cannot reuse the claim. A refused
code answers with `details.signIn`: `invalid`, `expired`, `locked` (429) or
`unavailable`. Signing in revokes nothing. Secrets and credentials are excluded
from the ledger.

Member recovery is available before authentication through `account.recovery.code.start`
and `account.recovery.code.redeem`. The browser persists its UUID and 32-byte proof
before requesting a code. The optional legacy username must match the personal
account; new callers omit it. The Kernel resolves a previously direct-human-confirmed
private messenger link for that member; callers cannot select the recipient, uid,
or space. Manual, process-created, and legacy links without that confirmation are ineligible. Root
uses verified owner recovery instead. The start response does not disclose whether
an account or eligible link exists. At most one code is sent per member per minute;
the eight hexadecimal digits expire after five minutes and permit five incorrect
attempts with the matching browser proof. Delivery is a direct adapter request and
never creates a Process event or wakes a model. A lost response retains the browser
proof; lost delivery requires a new code after the cooldown or a root password reset.
Redemption rechecks the exact link generation and account credential epoch, then
atomically replaces the member password, revokes existing credentials and messenger
links, and commits the receipt. Identical retries cannot overwrite later credentials.

`account.password.set` from a root human session with credential provenance
resets the sole personal account; a Process acting as root cannot invoke it.
The optional legacy `uid` must match that account. Reset revokes its earlier
credentials and messenger links, retaining its UID, groups, data and admitted
Processes. Contacts connect separate spaces. From the personal account's own
credential session, it sets that account's first password when it has none, as
after setup without a password; it revokes nothing and leaves root unchanged.
An account that already has a password is reset by owner email recovery instead.
`account.password.status` tells a signed-in person whether their own account has
a password.

## AI: `ai.*`

`ai.tools` and `ai.config` are internal Process bootstrap calls. `ai.models`
and the media syscalls below are public, capability-gated operations. Their binary media uses
top-level frame bodies rather than JSON/base64 fields.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `ai.tools` | `handleAiTools` | Process-internal. Lists online accessible devices and filters built-in tool definitions by caller capabilities. Routable filesystem and shell tools are wrapped with required `target`; CodeMode is exposed as a process-local programmable tool. MCP tools are used through CodeMode or shell, not expanded into this direct tool list. |
| `ai.config` | `handleAiConfig` | Process-internal. Resolves one ordered owner model stack, optionally moves one stable model ID to the front, and hydrates each entry's own credential. A request-local validation model is a complete replacement rather than a field overlay. Reasoning and runtime limits remain orthogonal settings. |
| `ai.models` | `handleAiModels` | Lists the caller's effective text-model stack in layered order: the owner's own entries, then the system list, then the deployment base, each in its stored order. `preferredModelId` names the entry generation runs first; the listing keeps the stored order so clients can edit a layer without baking the preference into it. Each entry carries its `source` layer and `hasCredential`; credentials are never returned. |
| `ai.transcription.create` | `handleAiTranscriptionCreate` | Requires audio metadata plus an audio request body. An optional `pid` selects an accessible Process account for capability configuration and authorization. Transcription uses that account's complete provider/model/credential configuration or the complete system configuration; it does not borrow text-model fields. Returns transcription text and model metadata in JSON. |
| `ai.image.read` | `handleAiImageRead` | Requires image metadata plus an image request body. Uses Moondream 3.1 exclusively for caption, query, OCR, point, and detect modes. Query reasoning may include normalized grounding coordinates. Query and OCR can request prompt-driven JSON, XML, Markdown, or CSV; JSON is parsed and optionally checked against the supplied schema. Caption, query, and OCR may stream decoded UTF-8 output in the response body. The shell `img2txt` command may acquire that body from a target-qualified filesystem path, but the AI syscall remains byte-oriented and does not route or resolve paths. |
| `ai.image.generate` | `handleAiImageGenerate` | Accepts a text prompt. The model `default` is the operator's image model; `size` and `aspect` take the values that model supports. Images the operator pays for count against a monthly allowance. Inline generated image bytes use a response body; `data.image` contains MIME type and size, and providers may instead return `url`. |
| `ai.speech.create` | `handleAiSpeechCreate` | Accepts text and voice options. Synthesized audio uses a response body with MIME type and size in `data.audio`; skipped or empty results have no body. |

```ts
type AiSyscalls = {
  "ai.tools": {
    args: Empty;
    result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>; targets: Array<{ id: string; implements: string[]; label?: string; description?: string; platform?: string; }> };
  };

  "ai.models": {
    args: Empty;
    result: { models: Array<{ id: string; name: string; provider: string; model: string; baseUrl?: string; providerStyle?: string; transportTarget?: string; maxTokens?: number; contextWindowTokens?: number; source: "personal" | "system" | "base"; hasCredential: boolean }>; preferredModelId: string | null };
  };

  "ai.config": {
    args: { modelConfig?: { provider: string; model: string; apiKey?: string; baseUrl?: string; providerStyle?: string; transportTarget?: string; maxTokens?: number; contextWindowTokens?: number }; modelId?: string; reasoning?: string };
    result: { provider: string; model: string; apiKey: string; reasoning?: string; maxTokens: number; contextWindowTokens: number | null; contextWindowSource: "model" | "config" | "unknown"; fallbacks?: Array<{ modelId: string; modelName: string; provider: string; model: string; apiKey: string }>; systemContextFiles?: Array<{ name: string; text: string }>; maxContextBytes: number };
  };

  "ai.transcription.create": {
    args: { pid?: string; audio: { mimeType: string; filename?: string }; language?: string; prompt?: string; mode?: "transcribe" | "translate" };
    result: { text: string; language?: string; duration?: number; segments?: unknown[]; provider: string; model: string };
  };

  "ai.image.read": {
    args:
      | ({ image: { mimeType: string; filename?: string }; maxTokens?: number; temperature?: number; topP?: number } & { mode?: "caption"; captionLength?: "short" | "normal" | "long"; stream?: boolean })
      | ({ image: { mimeType: string; filename?: string }; maxTokens?: number; temperature?: number; topP?: number } & { mode: "query"; prompt: string; reasoning?: boolean; responseFormat?: "text" | "json" | "xml" | "markdown" | "csv"; schema?: Record<string, unknown>; stream?: boolean })
      | ({ image: { mimeType: string; filename?: string }; maxTokens?: number; temperature?: number; topP?: number } & { mode: "ocr"; prompt?: string; responseFormat?: "text" | "json" | "xml" | "markdown" | "csv"; schema?: Record<string, unknown>; stream?: boolean })
      | { image: { mimeType: string; filename?: string }; mode: "point" | "detect"; target: string; maxObjects?: number };
    result:
      | { mode: "caption"; text: string; caption: string; captionLength: "short" | "normal" | "long"; provider: string; model: string; finishReason?: string; metrics?: object }
      | { mode: "query" | "ocr"; text: string; answer: string; responseFormat: "text" | "json" | "xml" | "markdown" | "csv"; structured?: unknown; reasoning?: { text: string; grounding: Array<{ startIndex: number; endIndex: number; points: Array<{ x: number; y: number }> }> }; provider: string; model: string; finishReason?: string; metrics?: object }
      | { mode: "point"; points: Array<{ x: number; y: number }>; provider: string; model: string }
      | { mode: "detect"; objects: Array<{ xMin: number; yMin: number; xMax: number; yMax: number }>; provider: string; model: string }
      | { mode: "caption" | "query" | "ocr"; streamed: true; contentType: "text/plain; charset=utf-8"; provider: string; model: string };
  };

  "ai.image.generate": {
    args: { prompt: string; model?: string; size?: string; aspect?: string; quality?: string; format?: string; timeoutMs?: number };
    result: { image: { mimeType: string; size: number }; provider: string; model: string; revisedPrompt?: string; url?: string };
  };

  "ai.speech.create": {
    args: { text: string; textFormat?: "markdown" | "plain"; model?: string; voice?: string; language?: string; encoding?: string; container?: string; sampleRate?: number; bitRate?: number };
    result: { audio: { mimeType: string; size: number }; provider: string; model: string; voice?: string; encoding?: string; container?: string; skipped?: boolean };
  };

  "ai.context": {
    args: Empty;
    result: { targets?: Array<{ id: string; implements: string[]; label?: string; description?: string; platform?: string }>; mcpServers: string[]; systemContextFiles?: Array<{ name: string; text: string }>; system: { timezone: string; language?: string }; skillIndex?: Array<{ id: string; name: string; description: string; source: { kind: "system" | "home"; label: string; writable: boolean } }>; skillIndexPartial?: true; skillIndexMode: "summary" | "names" | "off" }; ship: { handle: string; origin: string; domain: string } | null; mailbox: { address: string } | null };
  };

  "ai.text.generate": {
    args: { target?: string; systemPrompt?: string; messages: AiTextMessage[]; tools?: Array<{ name: string; description: string; parameters: Record<string, unknown> }>; config?: { modelConfig?: { provider: string; model: string; apiKey?: string; baseUrl?: string; providerStyle?: string; transportTarget?: string; maxTokens?: number; contextWindowTokens?: number }; modelId?: string; reasoning?: string }; options?: { maxTokens?: number; reasoning?: AiTextGenerationReasoning; timeoutMs?: number }; sessionAffinityKey?: string };
    result: { message: AiAssistantMessage; provider: string; model: string; text?: string };
  };
};
```

`ai.context` is the process-facing projection of everything a run needs
besides the model: reachable targets, ready MCP servers, system context files,
the skill index, the Ship's address, and the managed mailbox. An omitted `targets` or `skillIndex` means that catalog
could not be refreshed; Process retains its last observed projection. An empty
array is an authoritative catalog with no entries. `skillIndexPartial` means a home
could not be read: `skillIndex` then holds only the built-in skills, and Process
keeps the home skills it last observed. `ship` is the Ship's handle,
its address on the operator's primary domain (or its canonical origin when none is
configured), and the domain every Ship's handle address shares; it is `null` for an
installation without a handle. `mailbox` is the address the
caller's owner reads and sends as through `mail`, or `null` when the
installation has no managed mailbox for that owner; Process renders it as a
runtime fact and reports a change as a context event. `ai.text.generate` runs one model turn through the
gateway's provider stack; `AiTextMessage`, `AiAssistantMessage`, and
`AiTextGenerationReasoning` are the message and reasoning records in
`packages/gsv/src/protocol/syscalls/ai.ts`.

## Adapters: `adapter.*`

`adapter.*` is the control plane for external chat or channel connectors.
Gateway-to-adapter service bindings implement `AdapterService` from
`@humansandmachines/gsv/services/adapters`. Its descriptor makes discovery
independent of any fixed messenger list; optional operations include
`adapterFrame`, `adapterConnect`, `adapterDisconnect`, `adapterSetActivity`,
and `adapterStatus`. A `working` activity names the inbound `messageId` that
started a run and is sent only for a run a message from that surface started;
its `runId` lets an adapter ignore a late stop from a run a newer message
superseded. A `typing` activity is sent just before a reply or approval request
is delivered, never at run start. Adapters call the Gateway's single
`serviceFrame` entrypoint for `adapter.inbound` and
`adapter.state.update`. The Gateway calls `adapterFrame` with canonical frames:
every explicit or routed delivery is a correlated `adapter.send` request sent
only to the exact adapter destination. User-state signals remain broadcast to
clients independently. `adapterFrame` is the only Gateway-to-adapter carrier.

Adapter media metadata stays in JSON. Inline bytes are concatenated into the
request's single top-level binary body, and each media item identifies its
exact `{ offset, length }` range. Body ranges must be contiguous and ordered by
the media array, start at zero, and cover the complete body without trailing
bytes. A media item may use a body range or `url`, but not both. The Gateway
accepts at most 20 items, 48 MiB per body-backed item, and 48 MiB total. The
consumer owns one top-level reader, exposes bounded parts sequentially, and
consumes or cancels the complete body on every terminal path.

```ts
type AdapterMedia = {
  type: "image" | "audio" | "video" | "document";
  mimeType: string;
  body?: { offset: number; length: number };
  url?: string;
  filename?: string;
  size?: number;
  duration?: number;
  transcription?: string;
};

type AdapterConnectChallenge = {
  type: string;
  message?: string;
  data?: string;
  format?: "raw" | "data-url";
  /** Absolute Unix time in milliseconds. */
  expiresAt?: number;
  extra?: Record<string, unknown>;
};
```

For a QR challenge, `data` is required and is a private, short-lived
authentication credential. `format: "raw"` means the caller renders the QR
locally from provider text; `format: "data-url"` means `data` is an already
rendered image. Callers must not log the value, echo it in malformed-response
errors, or print it when safe rendering is unavailable. `expiresAt` lets a
client discard and refresh a stale challenge without attempting to reuse it.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `adapter.list` | `handleAdapterList` | Lists arbitrary configured `CHANNEL_*` bindings, their validated descriptors, caller-visible account status, operator readiness (`enabled`), and linking authority (`canLink`). Shared pairing requires the advertised capability, configured application, and an active signed-in human or an authorized process owned by one. |
| `adapter.connect` | `handleAdapterConnect` | User-role only. Rejects foreign-owned accounts, serializes lifecycle operations per account, durably assigns new accounts to the caller's owning human, and calls `CHANNEL_<ADAPTER>.adapterConnect({ installationId }, accountId, config)`. Ownership survives failed provisioning so the owner can retry safely. |
| `adapter.disconnect` | `handleAdapterDisconnect` | Owner-or-root only. Serializes with connect, calls adapter disconnect, upserts local status as disconnected and unauthenticated, then best-effort refreshes live status. |
| `adapter.pair.info` | `handleAdapterPairInfo` | Signed-in human or authorized owned process. Returns adapter-owned public setup information: official bot username, install link, optional instructions, and the calling codes the provider keeps the account from messaging. `pairingLinks: true` means the messenger connects from a link made with `adapter.pair.create`; `setupUrl` is the Settings page where the owner makes one, which a process sends instead of collecting a code. |
| `adapter.pair.create` | `handleAdapterPairCreate` | Direct signed-in human only, for an adapter that advertises `pairingLinks`. Mints a single-use 12-character code, keeps only its hash with the owner and credential epoch for ten minutes, and asks the adapter to hold the code and return the link that sends it: a prefilled WhatsApp message, or a Telegram Start link. The link is an `https:` address, or an `sms:` link to one number in E.164 where only Messages opens the chat; the Kernel refuses any other. Returns the link and the dashed code for typing by hand. A sixth unused code retires the owner's oldest for that messenger, connecting one retires the rest, and a credential change cancels them all. When the code arrives, the adapter redeems it through its Gateway binding; the Kernel takes the owner from its own record of the code and runs the same confirmation as `adapter.pair.confirm`. |
| `adapter.pair.inspect` | `handleAdapterPairInspect` | Signed-in human or authorized owned process. Resolves a short-lived code to the external identity that requested it. It does not create or move a link. Refused for an adapter that advertises `pairingLinks`. |
| `adapter.pair.confirm` | `handleAdapterPairConfirm` | Signed-in human or authorized owned process. The Kernel derives the active human owner from the authenticated session or process registry and honors process tool policy. Binds the external identity to that owner and the current installation, activates a fresh route generation, writes the Kernel identity link, and finalizes retryable cleanup of any previous installation. The caller cannot choose the destination uid or installation. Refused for an adapter that advertises `pairingLinks`. |
| `adapter.pair.disconnect` | `handleAdapterPairDisconnect` | Direct signed-in human only. Generation-fences and disables the managed peer route before removing the matching Kernel identity link. |
| `adapter.inbound` | `handleAdapterInbound` | Service-role only. Requires a stable account-scoped ingress `deliveryId`, derived from the provider's complete event identity, and claims its durable receipt before link, command, route, media, or Process side effects. Actor and surface remain authorization metadata rather than receipt-key components, so alias normalization cannot bypass replay protection and equal provider stanza ids from different participants remain distinct. A platform-owned adapter also supplies its peer-route generation; the Kernel requires the exact currently linked generation and retains it on the run route. Completed replays return the persisted disposition; a concurrent live claim reports `replayed: "in_progress"`, while an abandoned or post-restart claim is fenced and reclaimed. Optional media bytes are cancelled before staging on any replay. New ingress resolves the exact identity link, drops an unlinked DM as `pairing_required` so the adapter answers with its own pairing reply, and drops unlinked non-DM messages. A linked non-DM message is admitted only when the adapter sets `wasMentioned: true`. Normal messages resolve the canonical Ship, Work, or Group conversation, append the user Message idempotently, derive an opaque run id, install its exact directed endpoint, and reconcile through kernel-only `proc.adapter.deliver`. Immediate replies carry deterministic outbound `deliveryId` values and use the adapter's ordinary outbound ledger. Persistent first-party adapters retain the provider payload before this call, then replace it with any terminal response state before provider delivery; transport failures and `in_progress` retry through their existing account alarm. |
| `adapter.state.update` | `handleAdapterStateUpdate` | Service-role only. Updates status without changing ownership and broadcasts a minimal `adapter.status` invalidation to root, the account owner, and linked users. |
| `adapter.send` | `handleAdapterSend` | Accepts optional concatenated media bytes, validates the caller's identity link or exact observed surface route, allocates or validates a stable `deliveryId`, and forwards outbound text, an optional `action` to open (a label of at most 20 characters and an http or https URL, shown as a link button where the messenger supports one and as a line of text otherwise), optional `choices` (up to ten distinct one-line replies of at most 80 characters, shown as buttons where the adapter declares them and as a numbered list otherwise; an answer arrives as an ordinary inbound message), media, reply id, and body to the adapter service. During a process run, a separate send to the current directed endpoint is rejected unless `also: true` acknowledges the additional message. Returns the delivery id, provider message id when available, and `sent`, `deduplicated`, or `ambiguous` delivery state. A failed result is retryable only when replaying the same delivery id is safe. A definite refusal the sender can act on carries a `reason`: `reply-required` when nothing reaches the person until they write again, `attachments-need-reply` when text alone can go now, `recipient-unreachable` when they blocked the messenger account or the chat is gone, `recipient-opted-out` when they turned off messages from the account, as by sending STOP, or `quota-exhausted` when the operator's plan allows no more messages for now, such as for the month or the day; its `error` is then the Kernel's own guidance. Failed and ambiguous results may include bounded, redacted `diagnostics` (exception name/message/stack/cause, provider status, error code/subcode and request ID). |
| `adapter.status` | `handleAdapterStatus` | Attempts live status refresh, swallowing live errors, then returns last known local statuses sorted newest first and optionally filtered by account id. |

For explicit sends, the Kernel resolves the authorized linked actor for the
requested surface and supplies its current route generation to the adapter.
Neither value is a public `adapter.send` argument. Multiple matching actors,
disabled owners, and missing generations on shared routes are rejected before
provider dispatch. The adapter rechecks that generation before sending to the
provider, rejecting a delayed send if the link has since moved.

Adapter status intentionally remains useful when a live adapter service is unavailable; stale local state may be returned.
Every private adapter-worker RPC result is validated before the gateway persists
or publishes it. In particular, a successful `adapterConnect` response must state
both `connected` and `authenticated` explicitly; the gateway never infers
authentication from a missing field. Malformed worker results are rejected or
ignored with payload-free diagnostics.

```ts
type AdapterSyscalls = {
  "adapter.list": {
    args: Record<string, never>;
    result: { adapters: Array<{ adapter: string; available: boolean; enabled: boolean; canLink: boolean; supportsConnect: boolean; supportsDisconnect: boolean; supportsSend: boolean; supportsStatus: boolean; supportsActivity: boolean; supportsPairing: boolean; accounts: AdapterAccountStatus[] }> };
  };

  "adapter.connect": {
    args: { adapter: string; accountId: string; config?: Record<string, unknown> };
    result:
      | { ok: true; adapter: string; accountId: string; connected: boolean; authenticated: boolean; message?: string; challenge?: AdapterConnectChallenge }
      | { ok: false; error: string; challenge?: AdapterConnectChallenge };
  };

  "adapter.disconnect": {
    args: { adapter: string; accountId: string };
    result: { ok: true; adapter: string; accountId: string; message?: string } | OperationError;
  };

  "adapter.pair.info": {
    args: { adapter: string };
    result: { adapter: string; accountId: string; configured: boolean; botUsername?: string; installUrl?: string; instructions?: string; unreachableCallingCodes?: string[]; pairingLinks?: boolean; setupUrl?: string };
  };

  "adapter.pair.create": {
    args: { adapter: string };
    result: { adapter: string; code: string; url: string; createdAt: number; expiresAt: number };
  };

  "adapter.pair.inspect": {
    args: { adapter: string; code: string };
    result: { adapter: string; accountId: string; actorId: string; surfaceId: string; actorName?: string; actorHandle?: string; expiresAt: number; linked: boolean };
  };

  "adapter.pair.confirm": {
    args: { adapter: string; code: string };
    result: { paired: true; adapter: string; accountId: string; actorId: string; surfaceId: string; uid: number };
  };

  "adapter.pair.disconnect": {
    args: { adapter: string; accountId: string; actorId: string };
    result: { disconnected: boolean; adapter: string; accountId: string; actorId: string };
  };

  "adapter.inbound": {
    args: { adapter: string; accountId: string; deliveryId: string; message: { messageId: string; surface: AdapterSurface; actor?: { id: string; name?: string; handle?: string }; text: string; media?: AdapterMedia[]; replyToId?: string; timestamp?: number; wasMentioned?: boolean } };
    result: { ok: boolean; delivered?: { uid: number; pid: string; runId: string; queued: boolean }; reply?: { deliveryId: string; text: string; replyToId?: string }; challenge?: { deliveryId: string; code: string; prompt: string; expiresAt: number }; replayed?: "in_progress" | "completed"; droppedReason?: string; error?: string };
  };

  "adapter.state.update": {
    args: { adapter: string; accountId: string; status: AdapterAccountStatus };
    result: { ok: true };
  };

  "adapter.send": {
    args: { adapter: string; accountId: string; deliveryId?: string; surface: AdapterSurface; text: string; action?: { kind: "open"; label: string; url: string }; replyToId?: string; media?: AdapterMedia[]; also?: boolean };
    result:
      | { ok: true; adapter: string; accountId: string; surfaceId: string; deliveryId: string; messageId?: string; messageIds?: string[]; deliveryState?: "sent" | "deduplicated" | "ambiguous" }
      | { ok: false; error: string; deliveryId?: string; retryable?: boolean };
  };

  "adapter.status": {
    args: { adapter: string; accountId?: string };
    result: { adapter: string; accounts: AdapterAccountStatus[] };
  };
};
```

### Reply and destination routing

Client- and adapter-originated admitted process runs receive one automatic
route. Client-originated runs route to that client connection. Adapter-originated
runs route to the linked actor's exact adapter, account, surface, and optional
thread. Other runs can be route-less. HIL and terminal run signals use the exact
route when one exists; agents normally return their answer without calling
`adapter.send`.

Every user-visible process signal is still broadcast to the owner's connected
clients. If a route-less HIL request or terminal result comes from the owner's
canonical personal process, the Kernel may also deliver it to that owner's
last-active linked private DM. An exact connection or adapter route always wins,
the live identity link is rechecked before delivery, and no other process uses
this fallback.

Web, Desktop, and CLI receive `proc.run.hil.requested`; an exact routed adapter
receives the same structured request in `adapter.send`. Adapters use native
controls when they can securely correlate callbacks; otherwise they show the
action and direct the user to Chat. Opaque request identities are never rendered
or parsed from free-form adapter messages. A native callback invokes ordinary
`proc.hil` with the exact `requestId` through a Kernel-derived linked-human peer;
actor, surface, route generation, provider-message correlation, human capability,
and pending state are all rechecked. `replyToId` is the provider id of a message
the person quoted. It is not authorization: the Kernel resolves it only within the
same owner, adapter account and surface, as described in
[quoted replies](/architecture/adapter-model#quoted-replies). An adapter sets it only
for a real quote. `messageId` is the first provider message of a delivery; a delivery
split into several provider messages also reports all of them in `messageIds`.

Routed adapter notifications and final replies are retained as Kernel-scheduled
work under the stable delivery id. The exact adapter receives one correlated
`adapter.send` request and classifies its provider outcome. The Kernel retries
only safe failures, removes final routes on success or after a non-success
terminal notice is accepted by the Process, and leaves HIL state independent of
adapter notification delivery.

Observed adapter surface routes are keyed by adapter, account, actor, surface
kind, surface id, and thread id. They record the owner uid and selected process.
A private DM has no route row while it uses Ship. The canonical
personal process can open an explicit work override from the exact latest run
on that DM; `/ship` clears it and sends the personal process a typed return
event containing the selected work PID but no transcript. Groups, channels,
and threads use actor-scoped shared-surface routes. The actor dimension allows multiple linked
GSV users to use one shared external surface without overwriting one another.
Userland destination enumeration joins these rows back to the caller's live
identity links; raw platform ids do not become authorized merely because an
adapter account exists.

Durable delayed destinations use this minimum stable address:

```ts
type AdapterMessageDestination = {
  kind: "adapter";
  adapter: string;
  accountId: string;
  actorId: string;
  surface: AdapterSurface;
};
```

It deliberately omits display labels and the triggering message id. Delivery
rechecks that the exact linked actor and surface still belong to the schedule or
run owner.

### Adapter route hard cutover

Kernel schema migrations v009 and v010 reject ambiguous legacy authority rather
than guessing it. V009 adds process and actor identity to run reply routes and
deletes existing short-lived run routes. V010 recreates surface routes with
actor and thread scope and adds `reply_to_id` to run routes. Existing
per-surface process selections are cleared during this upgrade and are observed
again on the next authorized inbound message. In-flight legacy replies may lose
their route during deployment; this is an intentional security hard cutover.

## Signal Watches

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `signal.watch` | `handleSignalWatch` | Process-originated only. Creates or upserts a durable watch for an accessible `targetId` with the registered `target.status` signal. Events default to audience `person`; `model` or `both` may be selected explicitly. TTL defaults to 24 hours and clamps to 1 second through 30 days; `once` defaults true. |
| `signal.unwatch` | `handleSignalUnwatch` | Process-originated only. Removes watches owned by the calling process using `watchId` or `key`. Returns number removed. |

Target watch delivery is handled by the Kernel when the target connects or disconnects. Once-watches are deleted after a matching acknowledgment that the event was accepted; stale events ignored after reset do not consume them. Temporary lifecycle conflicts, service errors, and RPC failures leave the watch active for later transitions without replaying the missed event. Authorization failures, a gone Process, and invalid acknowledgments mark it failed. Generic process signal watches are retired: `processId` registrations are rejected and existing registrations are removed during upgrade. Historical `signal.watched` records remain readable, but delayed watched-signal envelopes do not admit new Process work.

Target connection events use the registered `target.connection` payload. The Kernel derives target identity and connection state from its authenticated connection lifecycle and rechecks the watching process's capability and target access before delivery. A `person` event enters typed Process history and notifies observing surfaces without starting a model run. `model` and `both` events use the ordinary Process event wake path. Machine peers cannot inject these internal event deliveries or claim another target's identity.

The Kernel also records each notice it sends to the owner's messenger as an `owner.notified` event in their Ship's history: the topic (`contact.message` or `contact.request`; events recorded before contact invitations were retired may also carry `contact.invite.accepted`), the channel, and who the notice is about as fields: the contact's name, handle and, for messages, how many there were and the start of the newest, which is the contact's untrusted text. It carries no rendered line; each client and the model render it from those fields, and only the messenger copy is text the Kernel writes. The event's `link` names what the notice is about (`{ kind: "contact", contactId }` or `{ kind: "contact.request", requestId }`); clients open it in their own interface, and only the messenger copy carries it as a URL. It is `both`-audience, so the owner sees it in their Ship conversation, and starts no run; an active run receives it as an ordinary runtime event. Only the Kernel produces it, through the same internal delivery.

```ts
type SignalSyscalls = {
  "signal.watch": {
    args: { signal: "target.status"; targetId: string; audience?: "model" | "person" | "both"; key?: string; state?: unknown; once?: boolean; ttlMs?: number };
    result: { watchId: string; created: boolean; createdAt: number; expiresAt: number | null };
  };

  "signal.unwatch": {
    args: { watchId: string; key?: never } | { watchId?: never; key: string };
    result: { removed: number };
  };
};
```

Signal frames themselves are described in [WebSocket Protocol Reference](/reference/websocket-protocol#signals).

## Scheduler: `sched.*`

Scheduler syscalls are Kernel-owned. Schedule records live in Kernel SQLite,
GSV computes timezone-aware next fire times, and Cloudflare Agent schedules are
used only as concrete wake-ups.

The user-facing interface depends on the delivery contract. Use the following
form when every occurrence should become durable Ship work:

```bash
sched add --ship --name NAME (--every DURATION | --cron EXPR [--timezone ZONE] | --after DURATION | --at ISO_TIMESTAMP) --message MESSAGE
```

From a process-backed shell, use the following form when each firing should
enter the resolved current process:

```bash
sched add --here --name NAME (--every DURATION | --cron EXPR [--timezone ZONE] | --after DURATION | --at ISO_TIMESTAMP) --message MESSAGE
```

The shell resolves `--here` against its current Process, or the calling Process
inside a pending IPC call. A non-Ship Process remains a `process.event` target.
Ship always becomes a `responsibility` target, so each occurrence creates one
deduplicated `schedule.due` record and survives Ship Process replacement. Its
future work is not bound to the adapter or client route active when the schedule
was created. Low-level `sched.add` and `sched.update` calls receive the same
normalization at the Kernel boundary.

For direct scheduled text that must not run the agent, use:

```bash
sched add --to DESTINATION --name NAME (--every DURATION | --cron EXPR [--timezone ZONE] | --after DURATION | --at ISO_TIMESTAMP) --message MESSAGE
```

The shell resolves `--to` against known authorized destinations, including an
offline adapter account, and creates an `adapter.send` scheduled action. It
does not run an agent.

`--at` requires a future ISO timestamp with `Z` or an explicit numeric UTC
offset. Use `crontab` or `/var/spool/cron/<user>` for recurring background
shell commands. Cron files
are desired state: installing or rewriting a crontab removes and recreates the
linked `sched.*` records, so crontab-backed schedule ids are operational ids,
not stable cron identifiers.
Installing one takes `sched.add`, `sched.remove` and, when it has jobs,
`shell.exec`, whichever way the file arrives; removing one takes `sched.remove`.
An agent's install goes through the `sched.add` approval rule as one request for
the whole file, and a refusal leaves the previous crontab in place. A shell `>`
empties the file when it opens it, before the new contents arrive; `crontab FILE`
replaces the file in one step.
Cron commands have no process-backed caller, so `proc delegate` is not valid in
a crontab. Use `sched.list` for status, last result, source, and control.

Runtime behavior:

| Syscall | Handler | Behavior |
|---|---|---|
| `sched.list` | `handleSchedulerList` | Lists schedules visible to the caller. Non-root callers see schedules for their owning user; root may pass `ownerUid`. |
| `sched.add` | `handleSchedulerAdd` | Creates a user-owned schedule, validates the expression and target, computes the next run, and arms a Kernel wake. |
| `sched.update` | `handleSchedulerUpdate` | Updates schedule metadata, expression, enabled state, or target, then re-arms the wake. |
| `sched.remove` | `handleSchedulerRemove` | Removes a schedule and cancels its pending wake when present. |
| `sched.run` | `handleSchedulerRun` | Runs due schedules or force-runs one schedule. `force` requires `id`. |

Schedule status reports completion of target dispatch, not an implied model-run
completion contract. For `responsibility`, `ok` means the occurrence's durable
record was created or recovered. For `process.event`, `ok` means the event was
accepted into the target process, not that a model turn or reply
completed. For `adapter.send`, `ok` means the adapter accepted the direct
delivery. For `process.spawn`, or a
`command.exec` target that invokes `proc spawn`, `ok` means the spawn was
accepted; it does not mean the child completed or delivered its answer. Child
answers remain in the child process history unless another mechanism consumes
them.

```ts
type ScheduleExpression =
  | { kind: "at"; atMs: number }
  | { kind: "after"; afterMs: number }
  | { kind: "every"; everyMs: number; anchorMs?: number }
  | { kind: "cron"; expr: string; timezone: string };

// sched.add and sched.update also accept a local one-shot. The Kernel resolves it
// to { kind: "at"; atMs } with the offset in force on that date, using the owner's
// timezone unless one is given. A time skipped by a clock change resolves to the
// first valid minute after the gap; a time that happens twice, to its first occurrence.
type ScheduleExpressionInput =
  | ScheduleExpression
  | { kind: "at"; localTime: string; timezone?: string }; // 2026-10-26T10:00[:00]

type ScheduleTarget =
  | { kind: "command.exec"; command: string; cwd?: string; timeoutMs?: number }
  | { kind: "process.spawn"; runAs?: string; label?: string; prompt: string; parentPid?: string; cwd?: string }
  | { kind: "process.event"; pid: string; message: string; data?: Record<string, unknown>; replyTo?: AdapterMessageDestination }
  | { kind: "responsibility"; message: string; data?: Record<string, unknown>; priority?: "low" | "normal" | "high" | "critical" }
  | { kind: "adapter.send"; destination: AdapterMessageDestination; text: string };

type ScheduleRecord = {
  id: string;
  ownerUid: number;
  name: string;
  description?: string;
  enabled: boolean;
  expression: ScheduleExpression;
  target: ScheduleTarget;
  overlapPolicy: "skip";
  createdAtMs: number;
  updatedAtMs: number;
  state: {
    nextRunAtMs: number | null;
    runningAtMs: number | null;
    lastRunAtMs: number | null;
    lastStatus: "ok" | "error" | "skipped" | null;
    lastError: string | null;
    lastDurationMs: number | null;
    runCount: number;
  };
};

type SchedulerSyscalls = {
  "sched.list": {
    args: { ownerUid?: number; includeDisabled?: boolean; limit?: number; offset?: number };
    result: { schedules: ScheduleRecord[]; count: number };
  };

  "sched.add": {
    args: { name: string; description?: string; enabled?: boolean; expression: ScheduleExpressionInput; target: ScheduleTarget };
    result: { schedule: ScheduleRecord };
  };

  "sched.update": {
    args: { id: string; patch: { name?: string; description?: string | null; enabled?: boolean; expression?: ScheduleExpressionInput; target?: ScheduleTarget } };
    result: { schedule: ScheduleRecord };
  };

  "sched.remove": {
    args: { id: string };
    result: { removed: boolean };
  };

  "sched.run": {
    args: { id?: string; mode?: "due" | "force" };
    result: { ran: number; results: Array<{ scheduleId: string; status: "ok" | "error" | "skipped"; error?: string; summary?: string; durationMs: number; nextRunAtMs?: number | null }> };
  };
};
```

## See also

- [Routing Reference](./routing.md)
- [WebSocket Protocol](./websocket-protocol.md)
- [Architecture Overview](../architecture/)
