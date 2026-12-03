# Conversations and Process Activity

GSV presents one personal intelligence while retaining inspectable agent processes. That requires
two related records with different jobs:

- A **conversation** is the canonical user-facing message stream.
- **Process activity** is the execution record: model reasoning, draft text, tool calls and results,
  errors, retries, and terminal choices.

Conversation messages do not belong to a Process. A Process handles an interaction and each
canonical message records the relevant PID and run ID, but killing that Process does not delete the
conversation. Users can inspect the referenced Process while it exists or read its archive later.

Web and Desktop render Ship's Markdown code blocks at a readable monospace size with a copy action.
Blocks without a language tag, and `text` blocks, wrap at every width; tagged code wraps when the Instrument column is narrow and scrolls inside the block on wide ones. Copy preserves
indentation and internal line breaks without adding the renderer's final newline to the clipboard.
Chat renders human messages as plain text with clickable web URLs. External web links in human
messages and Ship's Markdown replies open in a new tab.
A path in Ship's text, such as `~/notes/plan.md` or `/tmp/exports/`, opens over the chat
when you have file access: a file opens in its preview, rendered like Ship's own replies
(Markdown as a document, other text as a code block), and a path ending in `/` opens that
folder's file list. Paths inside code spans and code blocks stay plain text.
Human messages align right, with the timestamp before the sender's name, and balance line
lengths to avoid a short final line. Ship's messages align left.
The Chat transcript scrolls vertically. Long words, URLs and compaction notes wrap within the
reading column; wide tables scroll horizontally within their own bounds, as do code blocks on
wide viewports.
Ship replies use ordinary line wrapping rather than paragraph balancing, filling each line
with the words that fit. Explicit line breaks in a message remain intact.

On devices that support hover, pointing at an older message restores its full
brightness without changing the selected message or scroll position.
The latest message and consecutive messages from the same sender stay fully bright
when each adjacent pair is at most five minutes apart. A different sender or a longer
gap ends the group; work receipts and internal notes do not split it. The latest
owner message and its consecutive group remain bright after Ship replies.
New Ship replies open fully, including replies delivered whole without streaming.
Refreshing the loaded history keeps those replies open; fetching older messages
does not automatically expand them.


Chat and contact history mark the top scroll boundary with a lavender line only
while it intersects text, clearing the line in gaps between text and messages.
Chat's scroll boundary spans the full view width while its messages retain their reading column.
When the activity line appears above the composer, Chat marks its bottom scroll boundary with
the same lavender edge only while it cuts through text. Gaps and the end of the transcript stay clear.
Initial rendering, font loading and padding changes keep Chat at the bottom unless the
reader scrolls away. This includes content updates that briefly shrink and restore the
transcript before the browser delivers a scroll event.
When the reader scrolls above the latest chat message, a small button returns the transcript to
the bottom and resumes following new replies.
The Chat composer always uses "Message your ship" as its empty-field placeholder, across focus,
connection and approval states.
The composer shows connection problems, errors and an offline selected connection; ordinary model
and target readiness do not add a status line. Run activity remains visible in the transcript.
On phones, both the prompt and its attachment, connection and recording controls follow the visible
area as the browser toolbar or keyboard opens and closes. The star field keeps its full height.
Installed PWAs fill the screen, including the home-indicator area. The bottom safe-area inset
is padding inside each surface; it does not shorten the page or its star field.
In the composer, Enter sends; Shift+Enter or Alt+Enter inserts a new line, and Ctrl+Enter or Cmd+Enter
still sends. Contact replies and contact requests use the same keys, and Help lists them.
A touch keyboard has no Shift+Enter, so on a phone or tablet the return key inserts a new line and is labelled
as a return key; the Send button sends, and Ctrl+Enter or Cmd+Enter from an attached keyboard still does.
iOS owns the field-navigation and Done bar above its keyboard;
the web app cannot hide that bar through a supported browser API.
On phones the Chat and contact composers are one row: a bordered attach button, the boxed input and a filled
button at the right edge. In Chat that button records while the draft is empty and sends once there is something
to send, so the input keeps its width; a contact composer shows it only when there is something to send.
Wider layouts keep the text Send and Record controls.
Clicking or tapping a message selects it without scrolling. Scrolling selects the message nearest
the center of the visible transcript, or the first/latest message at either end, even while the composer has focus. The selection
stays visible while typing; after leaving the input, `j` and `k` continue from that same message.
On phones, the return-to-latest control is a down arrow at the right edge.
Each message has a quiet row of icon controls under it: copy and, when Ship worked before sending it,
the receipt. Hover, focus or selecting the message shows the row, and the selected message (the latest
by default) keeps it shown. The receipt's hint names the places the work touched; work that named no
place reads "worked on this". Opening it shows the work beneath the message, step by step. A receipt
says what Ship did, never how each step went: a command that ran is an ordinary step whatever its exit
code, which ends its output as a terminal would, and a step that could not finish shows its reason the
same way. Only a step the person declined or stopped says so. Running work, a pending approval and a run
that stopped on an error without sending anything stay in the conversation as a line that counts the
errors. A run that finished cleanly without sending anything leaves no trace in the conversation; action
records remain inspectable in Settings → Logs.
Direct `$` commands use a compact target header on phones, with running, unavailable or failed
states when relevant. Expand it to read the complete command, output and terminal controls.

A very long message in Chat folds behind **read more** once it has finished arriving, and **show
less** folds it again. Folding uses the rendered height at the current width:
messages up to eighteen line-heights remain whole; longer messages show twelve line-heights
with a short fade at the end. Newly received replies stay open, including messages delivered without streaming. Opening or folding
keeps the reading position, and the message text itself is unchanged. Selected text uses a solid
lavender highlight with contrasting text in both themes.
Inside the prompt, selected text stays light on a stronger purple highlight. Selecting a range
restores the native selection tint and handles on iOS; a collapsed selection uses the block cursor.

On a new owner's first visit, after the surface choice, the empty Ship chat shows centered,
muted privacy copy behind the transcript. It clears when the owner writes or
Ship starts replying. The notice is not a conversation message and is not sent
to the model. It does not appear in helpers, over existing messages, or while
history is loading or unavailable, and does not intercept pointer input.

## Conversation kinds

The Kernel owns the conversation directory and membership:

- **Ship** is the stable conversation with the user's personal intelligence. Web, Desktop, CLI,
  Telegram, Slack, and other private surfaces all contribute to the same Ship message stream.
  The current personal Process is replaceable; the Ship conversation is not. The owner's
  first sign-in, from any client, creates an open onboarding responsibility through the
  ordinary wake path. Ship sends a welcome in the owner's preferred language, initially
  detected from the browser at setup. The welcome is a canonical Message shared across
  clients. A first message that reaches the Kernel before that also activates onboarding,
  before the message reaches Ship. Until either, onboarding stays internal to the Kernel
  rather than appearing as a blocked responsibility.
  After greeting, Ship waits for a reply. Later sign-ins recover pending work without
  reopening a handled welcome.
- **Work** is a conversation handled by one explicit interactive work Process. Opening Work does not
  replace Ship or redefine the personal intelligence.
- **Group** is tied to one normalized adapter surface and can retain multiple account and Process
  members. Current authorization remains owner-scoped, while the membership schema can represent
  later multi-user and multi-Process conversations.
- **Contact** is a conversation with an authenticated person on another space. It has no mandatory
  Process handler. People owns its presentation; accepting a contact alone starts no agent work.

The Kernel separately admits contact messages to Ship attention. A human can enable standing
handling for one contact generation. Enabling it does not create work or wake Ship; the next
incoming message creates a responsibility and later messages reuse that active record. After
handling is disabled or completed, new work starts only on another incoming message while
the preference is enabled; terminal records stay terminal. An outgoing message
can instead bind to an existing owned Ship responsibility awaiting a reply. Exact reply references
select that responsibility; without a reference, only one active task can be selected unambiguously.
Both human and Process-authored replies may continue authorized work. A receipt or duplicate message
never creates another responsibility. Revocation ends standing handling and returns unfinished tasks
to Ship with the disconnection recorded. A replacement contact generation requires a fresh handoff.

A contact message the person handles, a message request and an accepted invitation instead
become owner notices. Kernel `owner_notices` rows are written in the same transaction as the
change that causes them. One row per contact collapses repeated messages, and a notice that
goes out once keeps its row as a receipt. Before sending, the Kernel rechecks the subject:
an unread conversation from an active, unblocked, unmuted contact Ship doesn't handle, or a
request still pending. It then sends through the owner's private messenger destination,
unless the owner's selected client is active, with an action that opens the contact or request
in People on the messenger (a link button where it has one). Request notices name the sender only; message
text from a stranger never leaves People. Each sent notice queues an `owner.notified` Ship
event, which Process records for the next generation without starting a run, so Ship can
answer a reply to it. The owner sees the same event in their Ship conversation as a card built from its fields
(who wrote, which messenger, the start of the message) with a link to the contact or request in People.

Rules (`notify.rule.*`) choose, per kind, whether the messenger is told and what Ship does. Received
mail, new computers and messenger changes use the same notices when a rule asks. Mail notices carry a
count only, and a messenger that needs signing in can't carry the notice about itself. With `context`,
an event the person turned off or wasn't sent still reaches Ship as a model-only `owner.notified`, without a
card or a run; a contact's event instead stays out of Ship while its owner simply wasn't reachable or was already
active, as their words should reach Ship unsent only by choice. `wake` stays with each kind's responsibility source, and contact kinds never allow it.

An owner's custom event sources (`event.source.*`) take a row in the same list and enter through one path, `event.emit`, however an event arrives: a script, a routine, `gsv event` or a webhook. Each source holds its own choices instead of a rule. A source's words are always untrusted. Its events follow the same rule as other notices, except that one left to an active client, or with no messenger to carry it, appears as a person-only card in the conversation, because nothing else in a client shows it. A source going quiet still goes to the messenger while a client is active. An event from a running process never wakes Ship, which keeps a source from looping on itself.

Delegated Process work is not copied into Ship. A child returns a typed Process event to its caller;
the personal intelligence decides whether the result should become a canonical Message, cause more
work, or remain silent.

## Explicit delivery

Ordinary assistant text is Process activity. It is never implicitly sent to a user. Human-facing
delivery and run completion are separate operations:

- The `Send` tool commits a canonical user-visible message without interpreting its contents. With
  `text` alone the run remains active, so the intelligence can update the user and then continue
  working; with `yield: true` the run finishes after the message, preserving its durable Process; with
  `yield: true` and no text it finishes without another user-visible message. `attach` names files to
  send, a path on the cloud home or `target:path` for a file on a place; each is referenced where it
  lives through `fs.read` in its `reference` representation, retained into the process archive, and sent with the message, or the send is
  refused naming the file that could not be read. Those reads obey the person's tool approval rules the
  way a Read does: a file that would need approval is refused until it has been read once.
- `choices` offers up to ten replies with a message that asks something, each one line of at most 80
  characters. They are stored with the canonical Message, so every client and messenger sees the
  same ones. Instrument shows them as buttons under Ship's latest message only; once anyone writes again,
  they are gone. Work Ship does after sending the message, such as a command it runs before it ends
  its turn, is not writing and leaves them in place. While they are on offer the composer's hint says the
  person can write their own answer instead. Tapping one sends its text as an ordinary message
  from the person, exactly as if they had typed it. Only a Process message with text can offer choices.
  A reply takes a choice when it is the choice's own words, however they are cased or spaced, or its
  number where a messenger wrote the choices as a list. The Conversation tells the Kernel which
  position a person's message took, which telemetry reports without the words.
- The same three actions exist as commands, so a person or a script can do what the model does. A
  literal block sends and leaves the run active, `yield` finishes it, and a final message composes both
  with ordinary shell success semantics:

  ```bash
  message send <<'GSV_MESSAGE'
  your user-visible response
  GSV_MESSAGE
  ```

  ```bash
  message send <<'GSV_MESSAGE' && yield
  your final user-visible response
  GSV_MESSAGE
  ```

The Process recognizes a `Send` call, and these exact commands inside a direct `Shell` call, before
normal shell dispatch. They do not require `shell.exec` capability or approval, cannot target a device, and cannot
be invoked indirectly through CodeMode. The model receives only the fixed Read, Write, Edit, Delete,
Search, Shell, CodeMode, and Send surface. A successful send returns a tool result and schedules the
next model turn unless it yielded. If a generation stops without yielding, the Process adds a
`[GSV EVENT]` correction naming `Send`, up to three times, with the tool set unchanged so the cached
prompt prefix survives. A further omission ends the run with an inspectable error instead of looping
indefinitely, and the person receives a short notice that a reply was written but not sent. A malformed message or run-control command has its own
five-attempt recovery budget. Delivery failures are tracked separately, so they cannot exhaust either
omission or command correction. Each send has a stable action id, allowing several exactly-once
Messages in one run and safe replay after an uncertain response.

An IPC call has no implicit human delivery. Ordinary final assistant text becomes the durable
Process result and returns to the caller as `ipc.reply`; it does not impersonate a user or append
to Ship. `proc.run.finished` records `result` and `delivery` independently, so silence or failed
human delivery cannot erase a caller result.

## Directed endpoints and synchronization

The run route controls immediate delivery, not conversation ownership. Explicit Work, group and
contact destinations remain fixed. Personal Ship replies follow the owner's current reply preference:

- The selected Web/Desktop/CLI connection receives `message.started` and `message.delta` while
  the model is still writing the message, then `message.committed`.
- A started stream stays on its original connection through its deltas and abort. Switching clients
  changes the committed reply's destination; it does not hand over a partial stream. A commit
  replaces that draft through the ordinary conversation synchronization.
- Other signed-in clients receive only the committed canonical message as synchronization. They do
  not play a notification or act as though the response was directed to them.
- Adapters buffer Process output and deliver only the committed message. Provider-specific reply
  threading remains transport metadata.
- A human message to Ship selects its originating endpoint. Clicking, scrolling and typing without
  sending never select a destination. Activity in the selected Web or Desktop client refreshes its
  idle timer, at most once every 30 seconds; connecting, focusing, history reads and keepalives do not.
  This preference survives the end of a run and Process replacement.
- When the selected client disconnects or has been inactive for five minutes, Ship uses the owner's
  last authorized linked private messenger destination. A new messenger message selects that
  messenger, and so does pairing one: the person has just written from that chat for the code.
  Sending a new message in the app selects that client again. Activity cannot revive an
  expired selection. Without a usable destination,
  the message remains in canonical history.
- Idle expiry includes 30 seconds of reporting grace so throttled input cannot cause an early
  fallback. Accepted inputs preserve their preference decision across retries without replacing
  newer messages. The Kernel orders input before asynchronous preparation, so overlapping sends
  select the newest input regardless of which preparation finishes first.
- Each outgoing message records its delivery decision before the canonical append. Retrying an
  uncertain append does not notify a different endpoint after the preference changes. Receipts expire after
  30 days, independently of the lifetime of canonical conversation history.

Streaming begins before the Send call is complete. As the model writes the call's arguments, the
Process reads the `text` string out of the partial JSON and appends each newly completed run of
characters to a message projection keyed by the tool call id, so the person watches the reply grow
word by word. Escape sequences and surrogate pairs are released only once whole, and members that
precede `text` are skipped. When the call completes, the committed text is reconciled against what
was streamed: a match sends the remainder as one last delta, a difference aborts the projection so
the client drops the preview and shows the committed message. A Send that fails validation, a
generation that fails or retries, and a run that is interrupted, superseded, reset or killed also abort
their projections, so no partial text outlives its message. Adapters never see the projection.

Sending a message and yielding remain separate even when requested in one call. If
outstanding responsibilities prevent a requested yield, the valid message still commits
and stays visible while the Process continues working. The tool result identifies the
remaining work and confirms that the message was sent, so Ship can finish or defer the
work and yield without sending the same reply again.

The Process holds Ship to that. A repeat of the message is not sent again; it only asks to
yield again. Each refused yield counts against the run's run-control attempts, the same
limit a refused bare yield uses, so a run that keeps failing to handle the work ends with an
error rather than looping.

New Ship approval notifications use the same reply preference and authorized messenger fallback.
Delegated Work retains its inherited approval route. An already queued adapter delivery keeps its
chosen destination through retries; changing activity does not replay old notifications.

In Web and Desktop, new approval requests scroll into view without moving the composer cursor or
changing its draft. Use **Allow once**, **Always allow** or **Block** to decide, or `y` / `n` when not typing. The request has its own
transcript row, independent of messages and runtime activity. Approvals from delegated work appear
above the composer. Ship, delegated work and Work share one approval card: the
action's purpose comes first, with command or request details folded underneath.
A mail request lists everyone who gets the message, including copies and the
recipients a reply derives. A message request names who it goes to and shows the
message itself.
The **full request** fold preserves every argument, including structured MCP
parameters, mail bodies and execution options. Requests without a readable
summary still expose their complete request in the details fold.
Approvals on a specific target also offer **Always allow**. Its tooltip names
what it covers: every request of that kind on that target, for Ship and every
helper, not just the displayed one. It adds a rule to the owner's approval
policy, shown in **Settings → Permissions**; see
[Always allow](../reference/configuration.md#always-allow). Ordinary approval
and denial never add a rule.

Web and Desktop present a failed run, and a failure reported above the composer, as a plain-language
summary with a recommended next step, such as trying again, waiting a few minutes or restarting the
process. The client derives that summary from the event kind and error text; the gateway's original
error stays under **details** for diagnosis.

Opening a Process activity inspector calls `proc.observe`. Raw Process signals then reach that
specific client in addition to any connection that owns the active run. Closing the inspector calls
`proc.unobserve`. Observation is explicit so every connected client does not receive every model
token, reasoning block, and tool event. Idle owner clients may receive a content-free `proc.changed`
invalidation so process inventories refresh; private activity fields remain routed or observed only.
The inspector combines `proc.history` values with the bounded `proc.trace` span tree: timing stays a
small Process-owned index, while reasoning, tool arguments, results, and messages retain one storage
owner and are resolved only when a user inspects a span.

## Storage and retention

The web app's People indicator and Chat activity strip read the ordinary owner-scoped
inbox with `attentionOnly: true` and the incoming request list. The Kernel filters
unread, active, unmuted, unblocked conversations before pagination; the caller selects
the usual archived state. Existing `conversation.changed`, `contact.changed` and
`approach.changed` signals invalidate those bounded reads, and reconnect refreshes
them. Attention survives reload through the private inbox projection. Chat and People
observe the same paginated conversation cache. Only unfinished reply drafts and
their submitted send identities remain local. A draft retains the read position where it began, so reads elsewhere do
not hide its context or pull older read history into the panel. Each send retains the
exact sequence it answers, so a later arrival stays unread when that reply completes.
A failed read update leaves the inbox authoritative
and surfaces the error without repeating the successful send.

The Kernel Durable Object stores the conversation directory, membership, optional handler, surface
mapping, latest sequence and private inbox projection. Contact previews, read positions and archive
state stay in that projection; canonical messages have one owner. Each conversation has its own installation-scoped Conversation Durable
Object:

- SQLite retains the newest 1,000 canonical messages for indexed, strongly consistent access.
- When the hot set grows past that limit, the oldest 500 messages become an immutable gzip JSON
  segment in installation-scoped R2.
- SQLite retains the segment index and idempotency receipts, so history paging and retried appends
  remain stable across the hot/archive boundary.
- Contact messages retain authenticated origin, authorship and reply references. The origin names
  the sending Ship by its DID, and the origin index maps that DID and the immutable remote message
  identity to the local sequence even after archival.
- Conversation messages store immutable resource references. The Process retains an exact source
  revision in the run-as agent archive before committing it, so the bytes remain readable after
  temporary Process cleanup without a second conversation-owned copy.

The archive operation uploads and verifies the immutable R2 object before a synchronous SQLite
commit records the segment and removes its hot rows. A failed upload or changed candidate leaves the
SQLite messages intact.

Process history keeps its existing lifecycle and archive policy. Conversation history and Process
activity can therefore rotate independently without conflating what the user saw with how the work
was performed.

Desktop keeps voice controls at the right edge beneath the prompt. Reconnect feedback
appears beside the attachment actions, without reserving blank space to the right of the input controls.
The outgoing-message spinner lasts until delivery is acknowledged. Ship's activity mark follows the
active run independently of its transcript, including context preparation and reasoning before any
visible work arrives. A streaming reply takes over that feedback; a run that continues after sending
shows activity again until it ends. The model label identifies the run's selected model, not whether
the provider has started returning tokens.

A paste of more than 400 characters or eight lines waits beside the prompt as a chip showing its
character count instead of filling the input; a paste into a `$` or `!` command stays inline. Tap
the chip to inspect its full text, or remove it before sending. Sending
joins the typed words and then each pasted block, in paste order and separated by blank lines, into
one message. Pasted text preserves its whitespace, with line endings normalized to match the textarea.

Instrument resolves attachment bytes through its authenticated gateway connection. Browser clients
use ordinary image links and downloads; Desktop opens raster images in an in-app preview and saves
files to the system Downloads folder. Audio and video retain their inline players. Documents and
active formats such as HTML and SVG remain downloads rather than executable previews. A Desktop
image preview retains its own temporary URL until it closes, so navigating away from the source
message cannot invalidate an open preview; closing it or signing out releases that URL.
Older messages may link directly to a remote file. Those links open separately in the browser;
native saves apply to the attachment blobs resolved by the authenticated frontend.

## Search

Chat opens conversation search through **Help → Keyboard shortcuts → Search Chat**, or with `Ctrl+K` from any view.
`/` in browse mode and `Ctrl/Cmd+F` in Chat remain available. The unmodified `w` key opens Work outside text fields; `f` is available for ordinary typing. People uses the same search
dialog and syscall for the selected contact conversation. Selecting a result shows the
original message and surrounding messages in the dialog, preserving the conversation position and
any draft when the dialog closes. The matched message starts open and in view; other very long
messages fold behind **read more**, as they do in Chat.

`conversation.search` searches canonical message text using the Conversation DO's SQLite FTS5 index.
Words are literal prefixes, combined with AND; punctuation is not a query language. Results contain
plain-text snippets, authors, dates, message IDs and sequences, newest first. Queries accept up to
256 characters and 32 words, with up to 50 results per page. `nextBeforeSequence` pages older hits.
Attachment contents and internal Process reasoning are not included.

Only messages committed after search is enabled are indexed. Existing messages remain readable
through history, with no archive backfill or indexing alarms. Each new message adds its terms and
sequence to a contentless FTS index in the same transaction as the message. Idempotent replays do not
add another index entry.

The index retains terms and positions when messages move to R2, without retaining another copy of
their text or metadata. Search resolves the returned matches from hot messages or the relevant R2
segments to produce previews; a segment containing several matches is read once per query.

Search retention uses a 6 GB pressure threshold for the entire Conversation database, including
message receipts and archive metadata. SQLite's live database size excludes reusable pages. Above
the threshold, each new message advances a bounded FTS merge or removes up to 128 oldest search
entries and advances the merge. Contentless-delete indexing permits eviction without reading old
message bodies from R2. Reclamation runs within normal message writes, with no alarms or backfill.

This is an incremental storage budget, with headroom below the 10 GB paid-plan limit, rather than a
synchronous hard ceiling: deleted postings are reclaimed as merges progress. Pruning always leaves
the incoming message searchable. Canonical messages, media, archive references and idempotency
receipts are never removed by search retention; an evicted result remains readable through history.
Those canonical records have their own storage lifetime, so this policy does not bound all
conversation metadata forever.

Ship uses the same syscall through `message search "words"`. `--with` selects an owned conversation or
Contact, `--before` pages older matches, and `--json` returns the structured result. A message sequence
can be read with `message history --with CONVERSATION --before NEXT_SEQUENCE --limit 1`.

Clients can use `conversation.history` with `afterSequence` to read forwards from a match. It cannot
be combined with `beforeSequence`. Both return messages in chronological order; `hasMore` continues
to describe earlier messages, while the conversation's `latestSequence` identifies newer messages.

## Authorization

Public conversation mutations require a direct authenticated user client. History and search also
admit that user's canonical Ship with the corresponding capabilities; other Process callers cannot
read the user's conversations. Processes cannot append user messages or recursively admit themselves.
Adapter ingress and Process message commits use private Kernel-owned paths after
the Kernel has resolved owner, route, Process, and conversation identity.

A quoted reply on a messenger does not change the canonical Message. The Kernel reads the quoted
Message for Process context under the [quoted reply](/architecture/adapter-model#quoted-replies)
scope, and the conversation stores only the text the person wrote.

Conversation IDs are opaque. Installation identity remains the outer physical boundary for the
Kernel, Conversation Durable Object names, and R2 keys.

Internal compaction handovers remain in Process history and its archives. Chat
does not present them as “Memory” messages or interrupt the composer when the
working context changes.


## Link previews in the web app

Chat shows a quiet card under a settled Ship message for each web link it contains, in order and
once per URL and at most ten per message, with the page's image, site name, title and description;
the card opens the link in a new tab. Links inside code, images and the person's own messages get no
card, and neither do links to a Ship on the deployment's domains, which need a session the preview
does not carry. Previews resolve lazily, and only for messages near the viewport, so opening a long
history fetches nothing for what it scrolled past.

The browser reads the page with an ordinary `net.fetch` on `gsv`, which relays the response as it
arrives, and parses the preview tags itself: it reads only up to the end of the page's head and then
cancels the body, which also stops the Kernel's request. The image comes through `net.fetch` too, so
the browser never contacts the linked site or its image host. A few previews are read at a time.
The device keeps what it read in IndexedDB for a week, at most 500 entries, so reopening a
conversation does not read its pages again. A page or image that answered with nothing to show, such as a page with neither a title nor an image, is
asked again after an hour, and a lost connection is not kept at all. Signing out deletes the store.
Until a preview resolves, or when it fails or offers neither a title nor an image, the message shows
no card and takes no extra room. A preview is presentation only: it is never part of the canonical
message, its history or its search index, and messengers present links in their own way.

## Contextual requests in the web app

Chat’s `+` menu offers **attach a file**, **open camera** and **message contact**.
Open camera appears on touch devices and adds the photo to the draft as an ordinary
attachment. Message contact finds a saved contact by name or handle, or looks up
someone new by handle or GSV address; a saved contact opens their People
conversation, and someone new gets a first-message request that the person reviews
and sends themselves. On phones the menu also holds **connected machines**: the same
places the connection selector lists on wider layouts. The current place is shown with
a count of the others, and pressing it opens them. Beneath is **connect new**, which opens the connect panel. The selector row is not shown on
phones. Panels and **ask Ship** controls stage requests that keep the
current text and attachments. The person can add details, remove the request, or send
it normally. No selection creates a schedule, connects a computer or contacts another person.

Requests are ordinary editable text in the composer, not hidden instructions or
structured message actions. The whole request, including object IDs, profile URLs
or file paths, can be changed or removed before sending. Sending uses the existing
`conversation.send` text/media contract and the normal text history renderer; no
request-specific gateway support or database migration is required.

One activity line above the prompt combines the ongoing responsibility count and
People activity. Its **N ongoing** button (or **plans** when none are active) opens
the contextual panel, with one level of tabs: **ongoing**, **routines** and **history**.
The `+` menu contains attachments and requests, without a second plans entry.
Responsibilities retain hierarchy and show blockers before ordinary follow-ups.
Rows use a short state label; the full blocker is readable prose in the inspector.
Standing policies are configured in **Settings → When things happen**. Details allow inspection, cancellation and asking Ship about the exact
record. Routines show their cadence and state, with pause/enable and edit controls;
creating one stages a request to Ship. These panels use the existing authorized
syscalls and signal-driven caches. Closing them preserves drafts and pauses hidden
reads. The shared file browser can move above the home directory using **../**,
stopping at the selected target’s root. Chat selects a file immediately into the
draft; Work retains its file inspector. Work retains connections, Ship and its helpers.

The shell locks document scrolling and sizes the visible content from
`VisualViewport`, keeping the header and composer outside the scrolling content.
The viewport requests `interactive-widget=resizes-content` where supported;
visual-viewport tracking also handles browsers that pan or resize only the visible
area. The shell accounts for its actual position when the browser scrolls the
document and briefly samples around input focus changes to catch delayed geometry.
Touch WebKit’s first tap focuses text inputs with `preventScroll`, preventing the
initial native page pan. Already-focused inputs, long presses and scroll gestures
keep their native behavior. Programmatic composer focus also prevents page scroll.
Position corrections apply immediately. A reported keyboard-height jump eases
over 180ms, while incremental browser updates and reduced motion apply directly.
Keyboard resizing uses the zoom present when an input gains or loses focus,
including Safari's retained fractional zoom. Pinching between focus transitions
magnifies the existing layout without reflowing it.
Safari controls when it exposes the keyboard’s viewport geometry, so the height
transition begins when that geometry is available. The star field keeps its
independent full-screen size.

### Withdrawing the local typed-request experiment

The unshipped `message_action` migration (conversation ID 7) is no longer run.
That ID remains reserved: subsequent migrations must start at 8. A local database
that already applied it keeps its nullable `action_json` column and migration
receipt untouched; ordinary text reads and inserts do not need either. Fresh
conversations use the existing v6 schema. No down migration, archive rewrite,
receipt deletion or database reset is part of this rollback.

Previously stored experimental messages already contain the complete readable
text. Archive reads omit the retired metadata field without changing the stored
bytes or checksum; Instrument displays the ordinary text.
Their old idempotency hashes may include the removed metadata, so retrying an
in-flight experimental send after changing versions can fail with a payload
conflict. Inspect canonical history before deciding whether to submit again;
do not delete receipts or automatically issue a new send identity.
