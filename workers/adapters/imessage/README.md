# GSV iMessage Adapter

iMessage integration for GSV Gateway on Sendblue.

GSV uses one operator-owned Sendblue line: a phone number that sends and receives
iMessages. A signed-in person makes a link in their space on an iPhone, iPad or
Mac, which opens Messages on that number with a single-use code prefilled;
sending it connects the sender to that person's space. The Sendblue API keys and
webhook secret stay on the adapter Worker; individual spaces never accept or
store them.

The Worker is `src/managed.ts` with `wrangler.managed.jsonc`. It keeps one peer
Durable Object per person, named by their iMessage handle: a number in E.164, or
the Apple Account email they send from, lowercased. A separate short-lived
pairing object per code holds the installation that made the code until a sender
claims it. Use separate lines when staging and production run concurrently.

## Who reaches a Ship

Only messages that arrive by iMessage are relayed. Sendblue falls back to SMS
for people without iMessage, and an SMS sender's number can be forged, so a
message that arrives by SMS or RCS never connects anyone and never reaches a
Ship, even from a connected number. The sender hears, at most once every ten
minutes, that Ship talks there only through iMessage.

Sendblue's webhooks belong to the account, so messages to its other lines arrive
too and are left alone. Group chats are not offered: a group message is dropped
before it is stored.

## Inbound

- Text, photos, video, voice messages, files and locations. A file is streamed
  from the CDN address Sendblue gives, which Sendblue keeps for 30 days, and
  relayed through the same binary body path the other adapters use, up to
  48 MiB. Its type comes from its extension, as Sendblue names files that way; a
  voice message is a Core Audio (`.caf`) file. While the CDN fails, the adapter
  tries again for up to ten minutes.
- A quote of a message carries the quoted message's handle.
- Tapbacks the person adds are not relayed. App cards and other message kinds
  get a short reply explaining they are not relayed.
- Once the person's Ship has their message, the chat is marked read.

## Outbound

- Markdown becomes plain text, as iMessage has no formatting Sendblue can send.
  The first paragraph is one message and the rest another, with a code block on
  its own, since a person reads the first lines first and every message counts
  toward the line's sending rate. Text is split by Sendblue's limit of 18,996
  characters, never inside a character.
- A reply quotes the message it answers only when the person has written again
  since. A line that refuses quotes gets the same words without one.
- Each attachment is uploaded to Sendblue's file store and sent as its own
  message after the words. Sendblue sends a file only from an address ending in
  its extension, so a name without one gets the extension its type implies.
  An uploaded file's address is an unguessable Google Cloud Storage link, so
  whoever holds it can most likely open it; Sendblue documents neither who can
  read it nor when it expires. An attachment Ship holds only a link to is sent
  as a line with its address.
- iMessage has no buttons. Choices become a numbered list the person answers with
  the number or the words, and an action a line with its address. An approval
  lists Allow once, Always allow and Block; the person's next message answers it
  within an hour, and anything else closes it.
- Each message carries an idempotency key derived from its space, delivery and
  place in it, so a retry after a definite refusal is the same request. Sendblue
  doesn't document how long it keeps a key, so a message whose outcome is unknown
  is never repeated; a delivery that failed partway resumes at the message that
  failed.
- Sendblue's request rate, and its sending rates, are retryable. A person who
  opted out fails with `recipient-opted-out`, a blocked number with
  `recipient-unreachable`, a file before the person has written with
  `reply-required`, and a line's hourly, daily or new-contact limit
  with `quota-exhausted`.

While Ship works on a message, it carries a 👀 tapback and the chat shows typing
dots, for up to five minutes or until Ship's message arrives. Both are best
effort: Sendblue shows typing only in a recent one-to-one iMessage chat.

## Configuration

The platform operator configures these Worker secrets and variables:

- `SENDBLUE_API_KEY_ID` and `SENDBLUE_API_SECRET_KEY` — the account's API keys
- `SENDBLUE_WEBHOOK_SECRET` — the secret Sendblue sends with every webhook, at
  least 32 characters; generate it, for example with `openssl rand -hex 32`
- `SENDBLUE_FROM_NUMBER` — the line's number in E.164, such as `+13055550100`
- `GSV_SIGNUP_URL` — optional HTTPS signup page offered to a person with no Ship,
  tagged with `utm_source=imessage`; unset, the reply only says how to connect one

In the Sendblue dashboard, add a `receive` webhook at `<adapter origin>/webhook`
with the same secret, and an `outbound` webhook at the same address to have
failed sends logged. `/health` reports whether the Worker is configured.

## What an operator sees

The Worker logs `api_call_failed` with the endpoint, HTTP status, and Sendblue's
error key and code, and `delivery_failed_after_acceptance` when Sendblue reports
that a message it accepted failed. A refusal of the API keys, and a line out of
messages, are logged as errors, so the operator's error tracking shows them. No log
carries a person's handle, words or files; Sendblue's own wording is logged without
numbers or addresses.

## Webhook Endpoint

Sendblue does not sign webhooks. Every notification must carry the configured
secret in `sb-signing-secret`, which the Worker compares in constant time before
it reads the body; a missing or wrong secret is a 403. The body is bounded, and
the event only names a person, never a Ship: the person's own link decides where
their message goes. Accepted messages are queued in the person's peer before the
webhook answers and are retried with its alarm. Sendblue sends a message again
after a 5xx, and the same handle is taken once. The Worker never answers 410,
which would make Sendblue delete the webhook.
