/** Internal Process lifecycle primitives. */

import { INSTALLATION_RETIREMENT_KEY, RESOURCE_IDENTITY_KEY, MULTIPART_UPLOAD_PREFIX } from "../../installation/retirement";

import {
  type InteractionOrigin, type JsonValue, type ProcHistoryRecordData, type ProcKillResult, type ProcToolResultOutcome, type ResourceBlock,
  resourceBlockSchema,
} from "@humansandmachines/gsv/protocol";
import type { MessageMetadata, MessageRole } from "../store";
import type { ThinkingContent, ToolCall } from "@humansandmachines/gsv/services/inference-context";

export const PROCESS_KILLED_TOMBSTONE_KEY = "__gsv_process_killed__";

export type ProcessKilledTombstone = {
  version: 1;
  pid: string;
  uid: number | null;
  result: Extract<ProcKillResult, { ok: true; }>;
  cleanup: "pending" | "completed";
  pendingCleanup: Array<"alarm" | "media">;
};

export function tombstoneKilledProcessStorage(
  storage: DurableObjectStorage,
  tombstone: ProcessKilledTombstone,
): void {
  storage.transactionSync(() => {
    const tableNames = storage.sql.exec<{ name: string; }>(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND substr(lower(name), 1, 4) != '_cf_'
         AND substr(lower(name), 1, 5) != '__cf_'
       ORDER BY name`,
    ).toArray().map((row) => row.name);
    const kvKeys = [...storage.kv.list()].map(([key]) => key);

    for (const tableName of tableNames) {
      const quotedName = `"${tableName.replaceAll('"', '""')}"`;
      storage.sql.exec(`DROP TABLE IF EXISTS ${quotedName}`);
    }
    for (const key of kvKeys) {
      if (key === INSTALLATION_RETIREMENT_KEY || key === RESOURCE_IDENTITY_KEY || key.startsWith(MULTIPART_UPLOAD_PREFIX)) continue;
      storage.kv.delete(key);
    }
    storage.kv.put(PROCESS_KILLED_TOMBSTONE_KEY, tombstone);
  });
}

export type ArchivedMessageRecord = {
  id?: number;
  generation?: number;
  runId?: string;
  role: MessageRole;
  content: string;
  toolCalls?: ToolCall[];
  thinking?: ThinkingContent[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  outcome?: ProcToolResultOutcome;
  media?: JsonValue;
  origin?: InteractionOrigin;
  metadata?: MessageMetadata;
  createdAt?: number;
  records?: ProcHistoryRecordData[];
};

export type ArchivedMediaRewrite =
  | { key: string; path: string; revision: string; }
  | { missing: true; };

export type RuntimeEventAdmission =
  | { ok: true; runId: string; queued: boolean; }
  | { ok: false; error: string; };

export const MAX_KILL_ARCHIVE_ATTEMPTS = 3;

export const HANDLED_IPC_CALLS_KEY = "handledIpcCalls";

export const ABORTED_RUN_IDS_KEY = "abortedRunIds";

export const DELIVERY_NOTICE_IDS_KEY = "deliveryNoticeIds";

export const RUNTIME_EVENT_IDS_KEY = "runtimeEventIds";

export const PROCESS_RESET_AT_KEY = "processResetAt";

export const IPC_TOMBSTONE_LIMIT = 256;

export const DELIVERY_NOTICE_TOMBSTONE_LIMIT = 256;

export const RUNTIME_EVENT_TOMBSTONE_LIMIT = 512;

export const SHELL_SESSION_TARGET_KEY_PREFIX = "shellSessionTarget:";

export const USER_INTERRUPTED_TOOL_MESSAGE = "User interrupted tool execution";

export const MAX_TERMINAL_CORRECTION_ROUNDS = 3;

export const MAX_TERMINAL_COMMAND_FAILURES = 5;

export const MAX_TERMINAL_DELIVERY_FAILURES = 3;

export const FINAL_MESSAGE_BLOCK_EXAMPLE =
  "message send <<'GSV_MESSAGE' && yield\nyour user-visible response\nGSV_MESSAGE";

export const RUN_CONTROL_INSTRUCTION =
  "Messages for the user go through the Send tool. Assistant text is never sent to the user; anything the person should read goes through Send.";

export const SEND_TOOL_DESCRIPTION =
  "Send a message to the person this run is for, end the run, or both. Assistant text is never delivered; this is how the person hears from you. yield true ends the run after the message, or silently when there is no text. Issue Send on its own, separately from other tool actions.";

/** Appended to history when a turn ended in text alone; it names Send, and the tool set stays as it was. */
export { YIELD_CORRECTION_MESSAGE } from "../../prompts/correction-events";

/** What the person hears when the run could not be corrected into sending, rather than nothing. */
export const CORRECTION_FAILURE_NOTICE = "I wrote a reply but did not send it. Ask me again.";

export const PENDING_RUN_CONTROL_CALL = "Shell";

export const SEND_TOOL_NAME = "Send";

/** A pending tool call registered under one of these names is run control, not a syscall to dispatch. */
export function isRunControlCall(call: string): boolean {
  return call === PENDING_RUN_CONTROL_CALL || call === SEND_TOOL_NAME;
}

export const INTERRUPTED_RUN_CONTROL_MESSAGE =
  "Run-control completion was interrupted before its result was recorded; its external effect may already have completed";

export const USER_SUPERSEDED_TOOL_MESSAGE =
  "Cancelled for this agent run because a newer user message arrived; the underlying operation may still complete";

export const TOOL_EXECUTION_DENIED_BY_USER_MESSAGE = "Tool execution denied by user";

export const RUNTIME_EVENT_WAKE_MESSAGE =
  "A runtime event arrived while you were busy. Review the GSV event above and continue.";

export const MAX_PROCESS_MEDIA_READ_BYTES = 25 * 1024 * 1024;

/**
 * Image bytes one model context carries. Base64 and the provider request copy
 * them several times inside the inference worker, which has 128 MB of memory.
 */
export const MAX_CONTEXT_IMAGE_BYTES = 8 * 1024 * 1024;

export type ResourceRetentionOptions = {
  runId?: string;
  signal?: AbortSignal;
  current: () => boolean;
  targetKey?: string;
  mediaAdmissionHeld?: boolean;
};

export type ResourceRetentionResult = {
  resource: ResourceBlock;
  createdKey?: string;
};

export function retainedResourceBlock(
  resource: ResourceBlock,
  path: string,
  revision: string,
): ResourceBlock {
  return resourceBlockSchema.parse({
    ...resource,
    ref: {
      type: "file",
      target: "gsv",
      path,
      revision,
      contentType: resource.ref.contentType,
      size: resource.ref.size,
    },
  });
}

export const CODE_MODE_NESTED_SYSCALL_TIMEOUT_MS = 55_000;

export const TOOL_DISPATCH_TIMEOUT_MS = 10 * 60_000;

/** How long a running tool waits for a person; it ends first so the tool can still report it. */
export const NESTED_APPROVAL_TIMEOUT_MS = 9 * 60_000;

/** Well inside the 70-140 seconds an idle Durable Object may be evicted after. */
export const NESTED_APPROVAL_KEEP_ALIVE_MS = 30_000;

export const MEDIA_PREPARATION_TIMEOUT_MS = 10 * 60_000;

export const COMPACTION_SUMMARY_CHUNK_CHARS = 256_000;

export const COMPACTION_SUMMARY_MAX_TOKENS = 4_096;

/** Output a provider may spend reasoning before the handover when it ignores reasoning "off". */
export const COMPACTION_REASONING_HEADROOM_TOKENS = 12_288;

export const CONTEXT_PROVIDER_OVERFLOW_REASON = "context.provider_overflow";

export const CONTEXT_RUNWAY_ALERT_EPOCH_KEY = "contextRunwayAlertEpoch";

export const CONTEXT_RUNWAY_ALERT_MAX_TOKENS_BEFORE_BOUNDARY = 64_000;

export const CONTEXT_RUNWAY_ALERT_BUDGET_RATIO_BEFORE_BOUNDARY = 0.2;

export const MAX_RETRYABLE_GENERATION_ATTEMPTS = 3;

export const MAX_CANCELLED_REQUESTS = 128;
