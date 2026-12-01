# Configuration Reference

Ship configuration is a SQLite-backed key/value store owned by the Kernel Durable Object. Keys are slash-separated strings and explicit overrides are stored as strings. System-wide configuration lives under `config/`; per-user overrides live under `users/{uid}/`.

The same store is exposed through:

- `/sys/config/*` for system configuration.
- `/sys/users/{uid}/*` for user-scoped configuration.
- `sys.config.get` and `sys.config.set` for syscall clients.

Code defaults are overlaid at read time. An explicit SQLite value wins; deleting that explicit value reveals the code default again. Prefix reads include both explicit values and matching defaults, with explicit values overriding default entries of the same key.

## Access Model

Root (`uid 0`) can read and write all configuration. Non-root users can read their own `users/{uid}/*` keys and non-sensitive `config/*` keys. Sensitive system keys are hidden from non-root reads, including prefix listings.

Sensitive final path segments include `api_key`, `secret`, `token`, `password`, `access_token`, `refresh_token`, and `client_secret`. Suffixes such as `_api_key`, `_secret`, `_token`, and `_password` are also treated as sensitive.

`sys.config.set` lets non-root users write `ai/*`, `ui/*`, and `locale/*` preferences for their own or delegated accounts. System writes under `/sys/config/*` require root.

`users/{ownerUid}/locale/timezone` is the human's IANA timezone, for example `Europe/Amsterdam`. Ship's context, new schedules without an explicit timezone, and per-user crontabs without `CRON_TZ` or `TZ` use this preference, falling back to `config/server/timezone` and then UTC. Existing schedules retain their saved timezone until they are changed, and a crontab's jobs pick up a new preference when the file is next installed. System crontabs default to `config/server/timezone` unless they set `CRON_TZ` or `TZ`. Invalid personal timezones are rejected; clearing the preference restores the installation default. The Instrument preference does not change the browser's formatting timezone.

The Instrument theme is not stored here. **Settings → preferences → Appearance** chooses Match system, Light or Dark for the current browser only; other devices and agents are unaffected. The `l` key switches directly between Light and Dark.

Appearance appears first and applies immediately. The remaining Preferences
fields share one sticky **Save changes** action for model order, reasoning,
language and timezone. All draft values are validated before writing. Writes
use the existing per-key configuration boundary; if a write fails, the draft
is retained and saved values are refreshed so remaining changes can be retried.
Changing Settings sections, navigating to another app view, or using browser
Back/Forward prompts before leaving unsaved preferences. Leaving preserves
the draft until it is saved, discarded, or the session ends. Reload and sign-out
retain their unsaved-work warnings.

## Language

`users/{uid}/locale/language` stores the owner's language preference as a
BCP 47 tag, such as `es` or `es-MX`. Web and Desktop setup detect it from the client's
preferred browser language. Change it under **Settings → Preferences → Language**,
or ask Ship to change it. The dropdown offers English, Spanish and Portuguese. Regional saved codes display their matching supported language; opening Preferences does not rewrite them. Other language codes remain valid through the configuration interface.
Invalid tags are rejected and valid tags are canonicalized.

Ship receives the preference through `{{user.language}}` in runtime context. Later
changes enter an existing context epoch as ordered context events. The preference is a
starting hint: Ship follows the language the user is speaking, and explicit language
requests take precedence.

The web interface and Desktop show their own text in this language when a translation exists
for it; a tag without its own translation uses the one for its base language, so `es-MX` reads
Spanish and `pt` or `pt-PT` read Brazilian Portuguese. Signed out, or without a matching
translation, they follow the device's languages, then English. The interface is available in
English, Spanish and Brazilian Portuguese. The preference does not change date or number formatting.

Desktop also reads this preference for local spoken replies.
Regional tags use the matching voice language; without a saved value, it uses the
device's language when supported, otherwise English. See [Use voice input](/how-to/voice-input) for supported voices.

## Reading and Writing

Inside a Ship shell, use the filesystem view:

```sh
cat /sys/config/ai/models
cat /sys/users/1000/ai/models
printf '%s\n' '{"version":1,"models":[{"id":"primary","name":"Primary","provider":"openai","model":"gpt-5.4"}]}' > /sys/users/1000/ai/models
```

From an API or WebSocket client, use syscalls:

```json
{ "key": "config/ai" }
```

```json
{ "key": "users/1000/ai/preferred_model", "value": "primary" }
```

Reading a prefix returns every readable key below that prefix. Reading an exact key returns that key's value or fails if access is denied.

## AI Model Config

Text models resolve as one ordered stack built from three layers:

1. The owner's own list at `users/{ownerUid}/ai/models`.
2. The installation-wide list at `config/ai/models`, which root manages.
3. The deployment base, which needs no configuration: **Ship Included** on managed installations and the Workers AI pair (GLM 5.3 Flash, then Kimi K2.6) on self-hosted ones.

Each layer extends the ones below it; nothing replaces the base. The first entry of the combined stack is primary and every later entry is tried in order after an eligible provider failure. An entry is skipped when an earlier layer already has the same id or the same provider, model, endpoint, API style, and transport target, so a personal copy of a base model appears once. Setup writes nothing unless the user explicitly chooses a model, and choosing Ship Included writes nothing because it is already the base. `ai.models` returns the effective stack with each entry's layer and whether it has a stored credential, never the credential itself.

```json
{
  "version": 1,
  "models": [
    {
      "id": "primary",
      "name": "Primary",
      "provider": "openai",
      "model": "gpt-5.4",
      "maxTokens": 32768,
      "contextWindowTokens": 256000
    }
  ]
}
```

`id`, `name`, `provider`, and `model` are required. `baseUrl`, `providerStyle`, `transportTarget`, `maxTokens`, and `contextWindowTokens` are optional entry properties. A credential is stored separately at `users/{ownerUid}/ai/models/{id}/api_key` (or `config/ai/models/{id}/api_key` for a system entry), so list reads never expose it. The config store retains that credential across renames, ordering, and policy changes, but clears it when the entry's provider, model, endpoint, API style, or transport target changes.

The owner may order models across all three layers through `users/{ownerUid}/ai/model_order`, a JSON array of stable IDs such as `["gsv-included", "primary"]`. This changes only the order: model definitions and credentials remain in their original scope. Unavailable IDs are skipped, and models absent from the array follow in their layered order. New or updated inherited definitions remain live. Clearing the setting restores layered order. `ai.models` keeps `models` in configured layer order for clients that edit definitions and returns the optional `modelOrder` separately.

An agent, Process, or the owner may prefer an entry from any layer by its stable ID through `users/{uid}/ai/preferred_model` or a Process-local AI configuration. The preferred entry moves to the front of the owner's ordered stack; the remaining models retain their order. An owner's preference is the default for every agent that owner runs; an agent's own `preferred_model` overrides it for that agent alone. The owner's `model_order` applies to all of its processes, including ones running as an agent account. Reasoning remains an orthogonal preference. Request-local validation also supplies one complete model configuration; it cannot merge individual provider fields into a stored entry. It may reference the credential attached to a stable entry only while the provider, model, endpoint, API style, and transport target still match that entry.

| System Key | User Override | Default | Description |
|---|---|---|---|
| `config/ai/models` | `users/{ownerUid}/ai/models` | none; the deployment base applies beneath both | Ordered complete text-model entries that extend the deployment base. |
| — | `users/{ownerUid}/ai/model_order` | none; layered order applies | JSON array of stable IDs defining the owner's fallback order across personal, system and base models. |
| — | `users/{uid}/ai/preferred_model` | empty | Stable entry ID preferred by this account. An owner's choice applies to the agents it runs unless an agent sets its own. |
| `config/ai/reasoning` | `users/{uid}/ai/reasoning` | `medium` | Reasoning mode hint: `off`, `minimal`, `low`, `medium`, `high`, or `xhigh`. Unsupported values are clamped to the nearest model-supported level at generation time. |
| `config/ai/max_context_bytes` | `users/{uid}/ai/max_context_bytes` | `32768` | Prompt context budget before messages. |
| `config/ai/skills/index_mode` | `users/{uid}/ai/skills/index_mode` | `summary` | Skill index included in standing context: ids and descriptions with `summary`, ids only with `names`, or omitted with `off`. Live discovery remains available in every mode. |
| `config/ai/generation/timeout_ms` | `users/{uid}/ai/generation/timeout_ms` | `180000` | Maximum time to wait for one model generation before the run is released. |
| `config/ai/generation/streaming` | `users/{uid}/ai/generation/streaming` | `auto` | `auto` streams when the provider supports it; `off` forces final-output only. |

Without an explicit `contextWindowTokens`, the Kernel resolves the model's
context limit through the inference service. Each lookup waits at most ten
seconds, capped by a shorter generation timeout. A model's context limit is the
same for every Ship, so each gateway isolate shares its answers among Kernels:
successful metadata for an hour (up to 256 provider/model pairs), and a failed
or timed-out lookup for 30 seconds, during which configuration takes the last
known limit, or none. Late replies are not cached. The deployment's default
model, `gsv`/`default`, is kept for two minutes instead, so switching the
default, say during an outage, reaches newly resolved configuration within two
minutes; a routing change for a named model can take up to an hour. An active
run retains its resolved configuration.
Generation admission, permissions, credentials and usage checks remain
independent of this metadata cache.

Image generation, transcription, and speech each own a separate complete configuration under `config/ai/{capability}` or `users/{uid}/ai/{capability}`. Setting any user-scoped provider, model, credential, or speaker selects that whole scope; provider and model must both be present, and missing values are not borrowed from the text stack or system capability configuration. Their `api_key` values belong only to that capability configuration.

The image model defaults to `default`, the operator's choice: FLUX.1 schnell unless they [set another](../how-to/operate-gsv.md). With the `workers-ai` provider, only that model and Cloudflare's own `@cf/` models are available, and a third-party model the operator pays for counts against a monthly allowance. An image made with the owner's own OpenAI key doesn't count.

Legacy per-field text-model keys and `model_profiles` are not read. Move each connection into the ordered `models` stack before upgrading.

## System Context

```text
config/ai/context.d/*.md
```

Files are sorted lexically, empty files are skipped, and Markdown content is concatenated into the corresponding context section. The release ships one file:

```text
config/ai/context.d/environment.md
```

Setting that key replaces the release's environment for every process; adding
another key adds a file beside it.

Context files are templates. `environment.md` renders the Kernel's availability
snapshot at the start of each context epoch: `{{current.date}}` and
`{{current.timezone}}`, `{{targets}}`, `{{mcpServers}}`, and
`{{mailbox.address}}`, the owner's managed mailbox or `none` when the
installation has no mailbox. Later changes to those facts reach the agent as
context events rather than a rewritten prompt.

## Ship and Crew Context

```text
config/ai/ship/context.d/*.md
config/ai/crew/context.d/*.md
```

The release's read-only standing context for the personal agent and its Crew
account. Processes running as those accounts read it after system context,
with the same ordering and templates; `{{crew.username}}` names the owner's
Crew account. Setting a key replaces that file for every Ship or Crew on the
installation. See [Context Files](./context-files.md#ship-and-crew-context).

## Tool Approval Policy

The approval policy decides whether an agent's tool call runs, asks the person
first, or is refused. Each human owner has one policy, and Ship, Crew and every
other process of that owner run under it. Two keys hold it:

| Key | Scope | Edited at |
|---|---|---|
| `config/ai/tools/approval` | Installation default, root-writable; applies until an owner has their own policy | `/sys/config/ai/tools/approval` |
| `users/{uid}/ai/tools/approval` | The human owner's policy, replacing the installation default | **Settings → Permissions**, **Always allow** on a request, or `/sys/users/{uid}/ai/tools/approval` |

An agent account's own `users/{uid}/ai/tools/approval` key is not read; its
processes follow their owner's policy.

Policy shape:

```json
{
  "default": "auto",
  "rules": [
    { "match": "shell.exec", "action": "ask" },
    { "match": "shell.exec", "target": { "route": "instance", "platform": "browser" }, "action": "auto" },
    { "match": "fs.*", "target": "targets/*", "action": "ask" },
    { "match": "fs.delete", "action": "deny" },
    { "match": "mail.send", "action": "auto" }
  ]
}
```

- `action` is `auto`, `ask`, or `deny`. The console labels them **Allow**, **Ask**, and **Block**.
- `match` is an exact syscall name or a domain wildcard ending in `.*`; `fs.*` matches `fs` and every `fs.` call.
- `target` scopes a rule to where the call runs. Omit it, or use `*` or `any`, for every target. `gsv` is the cloud home (`gateway` and `local` are aliases). `targets/*` is any connected machine or browser, including cloud browsers. A bare target id scopes the rule to that one target. The legacy values `device` and `devices/*` are read as `targets/*`, and a legacy `when: { "target": ... }` object is read as `target`; nothing else inside `when` is honoured.
- A structured `target` matches Kernel-resolved metadata: `route` is `machine`, `adapter`, or `instance`, with an optional `platform`. For example, `{ "route": "instance", "platform": "browser" }` selects Ship-provisioned cloud browsers; Settings labels it **Cloud browsers**. A connected browser has a machine route and does not match this selector.
- Precedence: an exact target id wins over route-and-platform selectors, then route-only selectors, then `targets/*`, then unscoped rules. Within a target scope, an exact `match` beats a wildcard, then list order breaks ties. A rule that fails validation is dropped; a value that is not valid JSON falls back to the built-in default.

For a call, the target is resolved before matching: `fs.*`, `shell.exec`, and `net.fetch` use the call's `target` argument; a `shell.exec` poll carrying only a `sessionId` resolves its target from the Process cache or the Kernel’s durable session record. A lost start response therefore does not prevent polling; an unknown or inaccessible session is rejected without replaying the start. Untargeted native calls resolve to `gsv`.

Default policy (`default` is `auto`; the runtime, the Process fallback, and the permissions editor share this one definition in `@humansandmachines/gsv/protocol`):

| Where | Runs automatically | Asks first |
|---|---|---|
| `gsv`, the cloud home | `fs.*`, `shell.exec`, `net.fetch` | — |
| `{ "route": "instance", "platform": "browser" }`, Ship-provisioned browsers | `fs.*`, `shell.exec`, `net.fetch` | — |
| `{ "route": "instance", "platform": "linux" }`, Ship-provisioned computers | `fs.*`, `shell.exec`, `net.fetch` | — |
| `targets/*`, connected computers and browsers | `fs.read`, `fs.search`, `fs.transfer.stat`, `fs.transfer.send` | every other `fs.*` call, `shell.exec`, `net.fetch` |
| any target | `web.search` | `sys.mcp.call`, `mail.send`, `sched.add`, `sched.update`, `approach.create`, `atproto.write`, `event.source.update` |

`sched.add` and `sched.update` are checked only when a schedule runs a command;
message reminders never ask. An agent installing a crontab, by `crontab FILE` or
by writing its file, is checked as one `sched.add` that shows the file's jobs.
Removing a crontab does not ask. A scheduled command that fires later has no
agent run to ask through, so it runs without asking again; approving one is
approving what it will do each time. `approach.create` is the Ship sending a first
message request to someone who is not a contact yet. `event.source.update` asks
only when the Ship itself lets a source's events wake it. `atproto.write` is the
Ship publishing records to the [open network](/architecture/open-network);
uploading a file does not ask, because nothing serves it until an approved write
publishes a record that references it. Every decision comes from the rules:
mail, MCP tools, scheduled commands, message requests, network writes and event
sources that wake the Ship ask because the default rules say so, and a rule can
change that like any other.

Native work in the cloud home and Ship-provisioned browsers proceeds without asking. Connected personal browsers and computers still ask before changing files, running commands, or making network requests. Capability grants, ownership checks, and browser sign-in handoffs still apply. A cloud browser may retain website logins; use an Ask or Block rule for **Cloud browsers**, or for one target, to restrict its use.

[Cloud computers](/how-to/cloud-computers) also run filesystem, shell and network
work automatically under the built-in policy. Settings labels their selector
**Cloud computers**. A personal Linux computer has a `machine` route, so this
rule does not change its approval requirements.

Metadata selectors use the Kernel’s resolved target record, never a target name or metadata supplied in tool arguments. A decision that depends on metadata is bound to that target’s owner, platform and route identity, checked again before dispatch. Pending human approvals retain the checked identity across Process restarts, and approval cannot authorize a replacement target. A lookup failure cannot fall back to a more permissive decision. Explicit stored policies keep their existing rules; this changes the built-in default, without rewriting account policies.

A stored policy may leave either field out. An omitted `default` is `auto`, and an omitted `rules` keeps the built-in rules above, so `{"default":"deny"}` alone still runs native cloud-home work automatically. To replace every built-in rule, set `rules` explicitly, using `[]` for none. A value that is not valid JSON, or not an object, falls back to the built-in policy.

### Always allow

**Always allow** on a request adds a rule to the owner's policy:

```json
{ "match": "<the request's syscall>", "target": "<its target>", "action": "auto" }
```

The rule goes first in the list, replacing any rule with the same `match` and
`target`. When the owner has no policy yet, the installation default is copied
first. The rule covers every request of that kind on that target, not only the
one shown. It applies to every process of the owner, including runs already
under way: a run reads the owner's current policy again before it asks. Always
allow is offered only for a request that names one target, never `targets/*` or
`*`, and a Block rule never reaches a prompt. The rule appears in **Settings →
Permissions**, where it can be changed or removed.

**Settings → Permissions** lists the rules as one table: tool, target and action
per row. Search narrows the list by those words. The handle at the start of a row
drags it, and the move buttons beside it shift it one place, since list order
breaks ties; the bin icon at the end removes it. On a phone each rule is a block
with the same three choices and controls.

Every capability tool also accepts a `purpose` argument: one sentence written for the person, shown in the approval prompt and recorded in the ledger. It is stripped before the syscall runs; see [Tool purpose](./syscalls.md#tool-purpose).

## Runtime Config Keys

| Key | Default | Description |
|---|---|---|
| `config/server/name` | `gsv` | Server name used by hostname-style tools and client metadata. |
| `config/server/timezone` | `UTC` | Runtime timezone value. |
| `config/server/version` | current `VERSION` | Semantic server version exposed to runtime tools. |
| `config/shell/timeout_ms` | `120000` | Default native shell timeout. Time spent waiting for a person's approval does not count. |
| `config/shell/network_enabled` | `true` | Enables network tools in native shell execution. |
| `config/shell/max_output_bytes` | `524288` | Maximum stdout and stderr returned per `shell.exec`; bytes that only flow between pipeline stages or into files are not counted. |

Native shell execution also holds at most 16 MiB of data per command: input it
reads, output it produces including intermediate pipeline output, and any one
string. A command over that fails with a `size limit exceeded` error. Native
commands run inside the Gateway, so this bounds both its memory and how long one
command can hold it; work on larger data belongs on a machine target. This is
separate from the returned stdout/stderr limit above.

The protocol's `server.version` is this semantic product version. `server.release`
identifies the deployed build: stable release bundles use their exact `vX.Y.Z` tag,
while local and dev builds report `dev`. The release identifier is build metadata,
not a writable configuration key.

## Practical Notes

Top-level configuration values are strings; structured values such as the model stack are JSON strings. Prefer the owner-scoped model stack and reserve system keys for defaults that should apply across the Ship instance.

## See also

- [CLI Commands](./cli-commands.md)
- [Context Files](./context-files.md)
- [Guides](../how-to/)

## Operator presentation

An operator can set `serviceNotice` in its public deployment presentation to
announce a temporary service incident across sign-in, recovery, onboarding and
the signed-in app. It has a stable incident `id`, plain-text `message`, optional
language-keyed `translations`, and optional `unavailableAdapters` (for example,
`["whatsapp"]`). Dismissing the notice is remembered for that browser tab across
screens; a different incident ID shows a new notice. Dismissal does not enable
an unavailable messenger. The UI disables new connection choices and pairing
flows while retaining existing links and browser chat. This presentation setting
does not stop adapter Workers or revoke their credentials. Clear `serviceNotice`
when the incident ends to remove the notice and restore connection choices.

Public domains and operator links are deployment configuration, separate from
Kernel `sys.config` and personal preferences. `GSV_PUBLIC_CONFIG` supplies the
operator name, handle domain, account origin, documentation, installer and legal
links. The operator composition derives the primary and legacy domains from its
Accounts routing configuration. See [public domains and release briefs](../how-to/deploy-with-alchemy.md#public-domains-and-operator-links).
