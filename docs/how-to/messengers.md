# Connect a messenger

Once a messenger is connected, you can talk to Ship from it just like you do on the desktop — anything you can ask Ship, you can ask from anywhere.

Messengers are extensible. This page documents the messengers bundled with the
current release; it is not a complete list of messaging apps Ship can connect.

Your deployment operator enables the Telegram, Slack, Discord, WhatsApp, and iMessage
apps offered in **Messengers**. You connect WhatsApp, Telegram, and iMessage by sending one
message from a link your Ship makes, and Slack and Discord with a short-lived code.
You do not need to create a bot or paste its token into your Ship.

When Ship asks something with a few likely answers, the messenger offers them
as buttons where it can, and as a numbered list everywhere else. Tapping one
sends it as your reply; you can always type the number, the words or something
else instead.

When Ship needs your approval, the messenger shows what it wants to do. A
request to publish on the [open network](/architecture/open-network) always
names the handle and full address it publishes as, such as
`@alice (alice.ship.space)`, whatever else Ship wrote. A request to install a
crontab likewise shows the file and its jobs, and a message request shows who
it goes to and the message itself. The messenger describes the action in words;
it never shows an internal tool name.

A request raised while Ship is already running a command waits up to 9 minutes
for your answer. If you answer a request that has ended, whether it timed out,
was interrupted by a new message or was answered elsewhere, the messenger says
your answer wasn't used; ask Ship to try again if it still needs doing.

## Start from a messenger

You can message the Ship number on WhatsApp or iMessage, or the Ship bot on Telegram,
before you have a Ship. When the operator offers signup, the reply
links to it. They answer in Spanish
or Portuguese when your Telegram app uses that language or your WhatsApp or
iMessage number is from a country that speaks it, and in English otherwise. Ship itself follows your language setting. Create
your Ship there, and the first screen it shows takes you back: tap **Continue to
WhatsApp** or **Continue to iMessage** and send the message it fills in, or **Continue
to Telegram** and tap Start. Ship says hello there once you are connected. **Other options** shows the
other messengers and the chat in the app.

## Ask Ship to connect

Ask Ship to connect WhatsApp, Telegram or iMessage, and it sends you a link to that
messenger's page in **Settings → Messengers**. Open it and follow the steps below;
the page makes your link, so Ship never sees its code. Because you connect it
yourself, the messenger also works for password recovery.

For Slack and Discord, Ship gets the current connection instructions from that
messenger and shares the link or bot name. Follow those instructions, then paste
the code back into your conversation. Ship redeems it for your account and tells
you when the connection succeeds. If the code expires, request a new one. To also
use that messenger for password recovery, connect it directly in Settings.
Only share a code from your own messenger account. If it is already connected
to another Ship, redeeming the code moves that connection to this Ship.

Send another message in the messenger after connecting to start talking to Ship.

You can also connect through **Settings → Messengers**, using the steps below.
WhatsApp appears first, followed by Telegram and, where the operator offers it,
iMessage. Slack and Discord carry a small
**Coming soon** label and their Connect and Reconnect controls are disabled,
even when the deployment enables pairing. Existing links can still be inspected
or disconnected. The Slack and Discord instructions below describe the adapter
flows used through Ship; they are not currently available in Settings.

## Quote a message

Reply to a message by quoting it, and Ship sees what you quoted and who wrote it, so "yes, that
one" is enough. This works in Telegram, Discord, WhatsApp and iMessage, for your own messages and Ship's.
Slack has no quote action: replying in a thread continues that thread instead.

Long quotes are shortened. For a photo or file, Ship sees what it was, not the file again. Ship
can't see quotes of messages more than 90 days old, sent before this feature, or sent elsewhere, and
it can't see quotes of approval requests or notices. In those cases it knows that you quoted something
it can't see, and it asks rather than guesses.

## Telegram

1. In Ship, open **Settings → Messengers → Telegram**. Ship makes a link with a
   one-time code, which works once, for 10 minutes.
2. Choose **Open Telegram**. It opens a chat with the official Ship bot; tap
   **Start**. On a computer, you can scan the QR code with your phone's camera
   instead, or open **Trouble connecting?** and send the code shown to the bot
   handle shown.
3. The page moves on by itself and names the Telegram account that connected:
   its display name and handle. If that is not your account, choose
   **Not you?**, then send a new link from your own account.
4. Send another message in Telegram. It reaches the same Ship conversation
   you use in Ship, without selecting a helper.

The code connects only to the Ship that made it, for the person signed in there.
If the link expires, choose **Make a new link**. Messaging the bot without a
connection is told to ask your Ship to connect Telegram, which sends you its link, and, when the
operator offers signup, a link to create a Ship.

If your Telegram account talks to another Ship, the bot asks whether to **Move
it** to this Ship or **Keep it**; the route moves only when you choose to move it.
Use **Disconnect** on the connected account to revoke it.

When Ship offers answers, they take the place of your keyboard until you tap
one, and Ship's next text message removes them.

Try it from your phone, away from your desk: *What's on my Mac's clipboard?*

### Commands

```
/where                          show SHIP or the selected HELPER
/ship                           return this direct message to Ship
```

Ask Ship when you want a direct line to one of its helpers. It selects the
helper internally, confirms what will receive the next message, and remains
your Ship. The current answer still comes from Ship; later messages use the
visibly labeled helper until you enter `/ship`. Returning to Ship also gives it
a small event naming the helper, without copying its transcript.

When a direct-message approval is pending, copy one of the full commands shown
in that prompt. Each includes a unique `hil[...]` token; do not omit it or reuse
a command from an older prompt.

## Slack

1. Ask Ship for the Slack connection instructions and open its installation link.
2. Approve the official Ship app for the intended Slack workspace. If another
   member already installed it there, you can continue with that installation.
3. Mention `@GSV` in a channel, or send the app a direct message. Ship sends a
   short-lived code to your Slack direct messages.
4. Enter the code back in Ship. Check the Slack user ID shown before confirming.
5. Confirm only if it is your Slack account. The code itself cannot select an
   installation or local user; the signed-in Ship session supplies both.
6. Mention `@GSV` again to start a conversation. In a channel, replies remain
   in the originating thread. The first mention only requested the code and is
   not replayed to Ship.

The app installation belongs to the Slack workspace, while the connection
belongs to one person. If Alice and Bob use the same workspace, each connects
separately and each author's mentions keep routing to their own Ship. Making
Alice and Bob Contacts does not change that default Slack route. Either Ship
can still contact the other explicitly through Ship's normal federation model.

Public channel and thread responses identify whose Ship produced them.
Direct-message responses omit that prefix.
Reconnecting a Slack account moves future messages only after confirmation
succeeds; delayed messages and replies from the old connection are rejected.

Slack supports incoming files and Ship resource attachments in addressed messages.
Links in Ship's replies unfurl the way links from any member do, so a page
or image shows its preview card.
With personal Slack authorization, the connected workspace can also appear as a
read-only filesystem and command target. The operator-owned app performs writes;
your personal OAuth token determines read visibility. See the Slack messenger's
README in the source tree for configuration and target details.

## Discord

1. Open **Messengers → Discord** in the Ship you want to connect.
2. Use the operator application's install link if the bot is not already in the
   intended server, or open a direct message with it.
3. Mention the bot with `connect`, or message it privately. It sends a private code.
4. Enter the code in Ship, check the Discord account shown, and confirm it.
5. Send another DM or server mention to start a conversation.

Installing the bot does not connect everyone in a server. Each person connects
their own account, and a server route is separate from a direct-message route. Two
people in the same server can use different Ships. Replies remain bound to the
confirmed author and observed destination.

## WhatsApp

Ship uses one operator-owned WhatsApp Business number on the WhatsApp Business
Platform. You message that number from your own WhatsApp account.

1. In Ship, open **Settings → Messengers → WhatsApp**. Ship makes a link with a
   one-time code, which works once, for 10 minutes.
2. Choose **Open WhatsApp**. It opens a chat with the Ship number, with
   "Connect my Ship" and your code already filled in; send it. On a computer,
   you can scan the QR code with your phone's camera instead, or open
   **Trouble connecting?** and send the code shown to the number shown.
3. The page moves on by itself and names the account that connected: its
   WhatsApp profile name and masked number, or your WhatsApp username if you
   keep your number private. If that is not your account, choose
   **Not you?**, then send a new link from your own account.
4. Send another message. It reaches the same Ship conversation you use in Ship.

The code connects only to the Ship that made it, for the person signed in there.
If the link expires, choose **Make a new link**. Messaging the Ship number
without a connection is told to ask your Ship to connect WhatsApp, which sends you its link (with a
link to create a Ship when the operator offers signup), and a number
that talks to another Ship is asked there whether to **Move it** or **Keep it**.

You can send text, photos, documents, voice notes, videos, and locations. Ship
replies with text and attachments. A reply of several paragraphs arrives as
two messages, its first paragraph and then the rest, and a code block comes on
its own so it copies whole. Headings stay with the following block; lists,
tables and quotations stay together. When a message
contains a link, WhatsApp shows the preview card for the first one. Approval
prompts arrive with **Allow once**, **Always allow** and **Block** buttons.
Once the decision is made, Ship reacts to the button you tapped: ✅ for
**Allow once**, ♾️ for **Always allow** and 🚫 for **Block**. If it could
not do what you tapped, or the request has already ended, it replies quoting the
prompt instead. **Always allow** adds the same rule as in the app, shown in
**Settings → Permissions**.

When Ship offers up to three short answers, they arrive as buttons under its
message; up to ten arrive behind a **Choose one** button. Answers too long for
WhatsApp's buttons arrive as a numbered list.

While Ship works on a message you sent from WhatsApp, it reacts to that message
with 👀 and removes the reaction when it replies, asks for approval or stops.
The typing indicator appears only just before a reply arrives. Work Ship starts
for another reason, such as a contact's message, a schedule or a message from
the web app, adds no 👀 to your chat.
Reacting to one of Ship's messages, or removing a reaction, sends Ship nothing
and gets no reply.

Markdown document uploads keep their `.md` filename and original contents;
the WhatsApp messenger uploads them as plain text because Meta does not accept
the Markdown MIME type.

WhatsApp accepts a free-form message from Ship only within 24 hours of your last
message to the number. After that, Ship uses an approved template to send the
message, or a preview if it is too long. The full message remains in your Ship
conversation. Open Ship to read it, or reply in WhatsApp to ask Ship about it.
Messages are not queued for automatic delivery when you return.

Approval notifications outside the window ask you to review the request in
Ship. Attachments require an open WhatsApp window or another authorized
destination. When the window is closed, Ship is told why an attachment didn't
arrive, so it can send the text now and the attachment after you reply.

The operator must configure the matching Meta-approved `gsv_message` template
before out-of-window messages can be sent. It uses one body parameter and no
buttons. `WHATSAPP_TEMPLATE_NAME` and
`WHATSAPP_TEMPLATE_LANGUAGE` select the template; an empty name disables it.
Meta determines its category and bills each template accordingly. See the
WhatsApp messenger README's "Message templates" section for the exact contract.

Availability depends on the operator's Meta account and the current terms for
this use of the WhatsApp Business Platform. Ask your operator whether the
service is offered for your number.

An operator can limit WhatsApp to the countries it serves. Messages from other
countries get no reply, and a Ship cannot send to them, even when the number was
connected before. People there can use Telegram, email, or the Ship app instead.

Meta restricts WhatsApp Business messaging across the borders of Brazil (+55)
and Indonesia (+62). A Ship number registered elsewhere cannot message
numbers in either country, and a number registered in one of
them cannot reach the other. The first-run screen and the WhatsApp page in
**Settings → Messengers** show those countries' flags; tapping them names the
countries, and people with those numbers can pick Telegram, email, or the Ship
app instead. The operator sets `WHATSAPP_UNREACHABLE_CALLING_CODES` when Meta's
record for the account differs from the number's country, or empties it once
Meta has unlocked cross-border messaging.

The earlier linked-device messenger, which connected by scanning a QR code in
WhatsApp's linked devices, is no longer bundled, and its connections do not carry
over. The QR code on the WhatsApp page only opens the chat with your code.

## iMessage

Ship uses one operator-owned iMessage number. You message that number from Messages
on an iPhone, iPad or Mac with iMessage turned on.

1. In Ship, open **Settings → Messengers → iMessage**. Ship makes a link with a
   one-time code, which works once, for 10 minutes.
2. On your iPhone, choose **Open iMessage**. Messages opens a chat with the Ship
   number, with "Connect my Ship" and your code already filled in; send it. On a
   computer, scan the QR code with your iPhone's camera, or open **Trouble
   connecting?** and send the code shown to the number shown.
3. The page moves on by itself and names the number that connected. If that is not
   your number, choose **Not you?**, then send a new link from your own iPhone.

Send it as an iMessage, in a blue bubble. Ship takes nothing that arrives as SMS, a
green bubble, since anyone can send an SMS that claims to be your number; the
number answers it, at most every ten minutes, that Ship talks there only through
iMessage. The code connects only to the Ship that made it, for the person signed in
there. Messaging the number without a connection is told to ask your Ship to
connect iMessage, which sends you its link, and, when the operator offers signup, a
link to create a Ship. A number that talks to another Ship is asked there whether
to **Move it** or **Keep it**.

You can send text, photos, videos, voice messages, files and locations. Files
larger than 48 MiB don't reach Ship. Tapbacks you add aren't passed on, and app
messages such as games or payments get a short reply saying Ship can't read them.
Once Ship has your message, the chat shows it as read.

Ship replies with text and attachments. iMessage shows text without formatting, so
headings, lists and links arrive as plain text. The first paragraph is its own
message and the rest follow in one more. Each attachment follows as its own
message. The operator's messaging provider stores the attachments Ship sends at an
address that anyone who has it may be able to open, so don't ask Ship to send
anything there you wouldn't share that way.

iMessage has no buttons. When Ship offers short answers, they arrive as a numbered
list; answer with the number or the words. Approval prompts list **Allow once**,
**Always allow** and **Block**; your next message answers within an hour, and
anything else closes the prompt. While Ship works on your message, it carries a 👀
tapback and the chat shows typing dots, for up to five minutes.

Sending only STOP, or a word like it such as UNSUBSCRIBE, CANCEL or END, as the
whole message opts your number out at the operator's messaging provider; the word
inside a longer message doesn't. Until you send START, Ship can't write to you on
iMessage, and it is told so, so it can reach you another way. The
number can reach a limited number of new people each day; when that or its other
daily limits are used up, Ship is told why a message didn't arrive. Group chats
aren't offered: messages in a group are ignored.

## Disconnect or switch Ships {#disconnect-or-change-a-space}

Use **Disconnect** on the connected account to revoke its route. To move a
WhatsApp, Telegram or iMessage account, send a link from the destination Ship and choose
**Move it** when the messenger asks. To move a Slack or Discord account, request a
new code and confirm it from the destination Ship. Making a link, or issuing or
inspecting a code, leaves the old route active; connecting changes its generation.
Delayed messages from the old route cannot cross into the new one.

## See also

- [Connect Devices](/how-to/connect-devices) — give Ship access to your computers
- [Get Started](/get-started/)
