# GSV WhatsApp Adapter

WhatsApp integration for GSV Gateway on the WhatsApp Business Platform Cloud
API, using Meta's webhook flow.

GSV uses one operator-owned WhatsApp Business phone number. A signed-in person
makes a link in their space, which opens a chat with that number prefilled with a
single-use code; sending it connects the sender to that person's space. The
access token and app secret stay on the adapter Worker; individual spaces never
accept or store them.

The Worker is `src/managed.ts` with `wrangler.managed.jsonc`. It keeps one
peer Durable Object per person who writes to the platform number, named by
Meta's business-scoped user ID, and a separate short-lived pairing object per
code, which holds the installation that made the code until a sender claims it. Meta sends the user ID with every message, and instead of the number when
a person with a WhatsApp username keeps their number private. People paired by
number before Meta sent user IDs keep their number's peer; the user ID's peer
forwards to it. Use separate Meta apps and
phone numbers when staging and production run concurrently, so each stage has
its own webhook configuration and credentials.

## Availability

Before enabling this adapter, the operator must verify that its Meta account
and GSV's personal-assistant use are eligible under the current
[WhatsApp Business Platform Terms](https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-Platform)
and the Meta Terms for WhatsApp Business Platform they incorporate. Earlier research about regional
exceptions predates the September 23, 2026 terms and does not establish current
eligibility. The adapter does not enforce or assume a geographic exception.

## Inbound

- Text, images, documents, audio and voice notes, video, stickers, and shared
  locations. Media is looked up by id through the Graph media endpoint,
  downloaded with the access token, and relayed as a resource reference through
  the same binary body path the Telegram adapter uses.
- Reply buttons on approval prompts arrive as interactive replies and are
  correlated to the prompt through the adapter-owned token.
- A tapped choice, a reply button or list row whose id starts with `gsvc:`,
  is relayed as an ordinary message carrying the reply's title.
- Contact cards, other list replies, and other message types receive a short
  reply explaining they are not relayed. Reactions and Meta's system notices
  about a changed number or user ID are ignored without a reply.
- Each accepted message is marked read.

## Outbound

- Meta bills every message, so a reply goes out as a lead and the rest: the
  Markdown is split at blank lines by the shared splitter in
  `workers/adapters/shared/src/paragraph-messages.ts` (`lead` grouping), the
  first block is one message and the following blocks share a second, with each
  code block on its own so it copies whole. Headings stay with the following
  block, and lists, tables and quotations stay whole. A delivery records its
  partition, so a retry after an update resumes the messages it began with.
  Each message
  is rendered with WhatsApp's own markers and kept within Meta's 4096 character
  limit by splitting the Markdown further and rendering again. Only the first
  message quotes the inbound message; the typing indicator is refreshed between
  messages; an approval prompt keeps its reply buttons on the last message.
- A message offering choices sends its last paragraph as an interactive
  message: reply buttons for up to three choices of at most 20 characters, or
  a list behind a **Choose one** button for up to ten of at most 24. Longer
  choices, choices beside media or an action, and the out-of-window template
  list them in the text.
- Every accepted message is recorded in the delivery ledger before the next
  one is sent, so a retry after a retryable rejection resumes at the first
  message the person has not received; an interrupted delivery stays ambiguous
  and is never replayed.
  A successful Graph response must include a message id; an incomplete success
  response also stays ambiguous rather than being recorded as delivered.
  If the reply window closes after some parts were delivered, the remaining
  delivery fails without sending the original text again through a template.
- `image`, `video`, `audio`, and `document` attachments are sent one message
  each. Bytes from the request body are uploaded to the number's media store
  and referenced by id; a `url` attachment is passed as a link. The text becomes
  the caption of the first attachment when WhatsApp accepts a caption for it and
  it fits 1024 characters; otherwise it is sent as paragraph messages first.
- Meta accepts free-form messages, buttons included, only within 24 hours of
  the person's last message. Inside that window the adapter never uses a
  template. Outside it the adapter sends the operator's message template
  instead; see below.
- Typing is shown by attaching WhatsApp's typing indicator to the read receipt
  of the person's last message. Meta hides it after about 25 seconds, so while
  the window is open the adapter also reacts 👀 to that message when a run
  starts and removes the reaction when the run stops. The peer records the one
  message carrying 👀 and the run that owns it, and serializes moves, so a stop
  never overtakes its start and a superseded run's late stop cannot clear its
  successor's reaction. A failed removal stays recorded and is retried on the
  next start or stop. A relink or disconnect clears the reaction itself, since a
  run on the previous route can no longer stop it. Reactions are best effort and never block delivery.

## Message templates

Outside the 24-hour customer service window Meta accepts only a pre-approved
template, and a template does not reopen the window; only the person's reply
does. Meta bills each template sent outside the window at the category assigned
to it.

The adapter uses a template with one body parameter and nothing else. File it in
Meta's message template manager and wait for approval:

- Category: **Marketing** for this general update; do not assume a Utility rate
- Name: `gsv_message` (or `WHATSAPP_TEMPLATE_NAME`)
- Language: English (`en`, or `WHATSAPP_TEMPLATE_LANGUAGE`)
- Header, footer and buttons: none
- Body:

  ```text
  Your Ship sent you a message:

  {{1}}

  Reply to chat with Ship!
  ```

The adapter sends only the template's name, language and parameter; Meta fills
in the approved text. You may change that text, but keep it under 124 characters
around `{{1}}`: Meta caps the whole body at 1,024 characters and the message
takes up to 900. Meta rejects a send whose components differ from the approved
template with error 132018, so do not add a header, footer or button. Leave
`WHATSAPP_TEMPLATE_NAME` empty until your template is approved.

Templates sent by earlier releases carried a **Show me** quick-reply button; a
tap on one still reaches Ship as an ordinary reply.

When the local receipt says the window is closed, or Meta rejects the first
free-form part with error 131047, the template carries the actual message.
Paragraphs become a single line. If the message is too long, it carries a
preview ending with **Open GSV for the full message.** The complete original
remains in the canonical GSV conversation, with its formatting and attachments.
An approval notification directs the person to review the request in GSV;
templates do not carry approval controls.

There is no adapter outbox or automatic replay when the person replies. Each
new message uses its own template; the delivery ledger still deduplicates
retries and preserves ambiguous outcomes. **Show me** is an ordinary user
reply forwarded to Ship, as is a typed follow-up such as “What did you say?”.
Incoming replies do not wait for earlier outbound sends to finish.

On upgrade, the adapter discards old outbox copies and pending notification
markers; the canonical conversation retains the originals. Old internal
replay receipts complete without sending. Replies admitted before the upgrade
retain their original deduplication identity and route generation.

Attachments cannot be sent through this text template: out-of-window media
sends fail explicitly. Use another authorized destination or wait for a reply.
With an empty template name, out-of-window delivery fails with a configuration
error. A template Meta does not know or has paused fails with its 1320xx code.
Neither failure is silently treated as delivery.

## Configuration

The platform operator configures these Worker secrets and variables:

- `WHATSAPP_ACCESS_TOKEN` — a System User access token with the
  `whatsapp_business_messaging` and `whatsapp_business_management` permissions
- `WHATSAPP_APP_SECRET` — the Meta app secret used to verify webhook signatures
- `WHATSAPP_VERIFY_TOKEN` — the random token entered in the Meta webhook setup
- `WHATSAPP_PHONE_NUMBER_ID` — the Graph id of the business phone number
- `WHATSAPP_BUSINESS_ACCOUNT_ID` — the WhatsApp Business Account id
- `WHATSAPP_WEBHOOK_BASE_URL` — the adapter Worker's public origin
- `WHATSAPP_DISPLAY_NUMBER` — the number people message, in E.164, shown in GSV
- `WHATSAPP_UNREACHABLE_CALLING_CODES` — optional comma-separated calling codes
  Meta keeps the account from messaging; unset, Brazil (55) and Indonesia (62)
  follow from the display number's country, an empty value reports none once
  Meta has unlocked cross-border messaging for the account, and a malformed
  value keeps the default rule
- `WHATSAPP_SUPPORTED_COUNTRIES` — optional comma-separated `country:calling
  code` pairs, such as `ES:34,PT:351`. Messages from anyone else are dropped
  without a reply and nothing is sent to them, including people who connected
  before. Unset serves everyone, and a malformed value serves nobody
- `WHATSAPP_TEMPLATE_NAME` — the notification template sent outside the 24-hour
  window; defaults to `gsv_message`, and an empty value switches templates off
- `WHATSAPP_TEMPLATE_LANGUAGE` — that template's language code; defaults to `en`
- `WHATSAPP_ALLOWED_ACTOR_IDS` — optional comma-separated staging allowlist
- `GSV_SIGNUP_URL` — optional HTTPS signup page offered to a number with no
  link, tagged with `utm_source=whatsapp`; unset, the reply only says how to
  connect an existing Ship

The template values are declared with their defaults in
`wrangler.managed.jsonc`; the operator stack overrides them only when the
template was filed under another name or language.

In the Meta app, the WhatsApp product's webhook callback URL is
`<WHATSAPP_WEBHOOK_BASE_URL>/webhook` with the verify token, subscribed to the
`messages` field of the business account. Notifications for other phone
numbers on the same account are acknowledged and ignored.

## Usage

1. Open **GSV → Settings → Messengers → WhatsApp**. The space makes a link with
   a single-use code, which works for 10 minutes.
2. Choose **Open WhatsApp** and send the prefilled "Connect my Ship" message, or
   send the code shown to the number. The adapter redeems it through the Gateway,
   and the page names the account that connected.
3. Send another WhatsApp message. It enters the space's canonical Ship
   conversation.

A number with no link gets a reminder to ask its Ship to connect WhatsApp, at most
every ten minutes, and the signup page when `GSV_SIGNUP_URL` is set; a Ship created
from it opens its WhatsApp link first. A number linked to another space is asked to **Move it** or
**Keep it** before the code is redeemed. Making a link never suspends an
existing link. Connecting activates a new route with a fresh generation, and
cleanup of the previous installation is retried until it is complete. A queued
inbound message or outbound reply retains that generation and cannot cross a
relink.

## Webhook Endpoint

The Worker serves Meta on:

```text
GET  /webhook   subscription handshake (hub.mode, hub.verify_token, hub.challenge)
POST /webhook   notifications
```

Every notification must carry `X-Hub-Signature-256`, the HMAC-SHA256 of the
raw body with the app secret. The Worker checks the header shape before reading
a bounded body, verifies the signature over the exact bytes before parsing, and
drops statuses, other change fields, and group traffic. Accepted messages are
queued in the peer Durable Object before the webhook returns and retried with
its alarm. Stable WhatsApp message ids make Kernel replays idempotent.

Human-approval prompts use native reply buttons. Button correlation remains
opaque and adapter-owned; a selection invokes exact `proc.hil` through the
linked human's interaction-scoped peer. WhatsApp cannot edit a sent message, so
the decision is sent as a reply quoting the prompt.

## Supported surfaces

Only direct messages to the business number are admitted. Group messages and
notifications for other numbers on the account are rejected before they can
allocate a peer or select a space.
