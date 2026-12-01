import type { ProcessIdentity } from "./system";
import type { JsonObject } from "../json";

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: JsonObject;
};

export type AiToolsArgs = Record<string, never>;

export type AiToolsTarget = {
  id: string;
  implements: string[];
  label?: string;
  description?: string;
  platform?: string;
};

export type AiToolsResult = {
  tools: ToolDefinition[];
  /** Capture with the offered tools so an active run keeps its original syscall routing. */
  toolSyscalls?: Record<string, string>;
  targets: AiToolsTarget[];
  mcpServers: string[];
};

/** Internal prompt-relevant snapshot used to keep a Process epoch current. */
export type AiContextArgs = Record<string, never>;

export type AiContextResult = {
  /** Omitted when discovery is incomplete; retain the last observed target projection. */
  targets?: AiToolsTarget[];
  mcpServers: string[];
  systemContextFiles?: ContextFile[];
  /** Read-only standing context the Kernel selects for the caller's account role, if it has one. */
  roleContext?: AiRoleContext;
  system: {
    timezone: string;
    language?: string;
  };
  /** Omitted when the catalog could not be read; retain the last observed projection. */
  skillIndex?: AiSkillIndexEntry[];
  /** Set when a home could not be read: `skillIndex` holds only the built-ins, so retain the last observed home skills. */
  skillIndexPartial?: true;
  skillIndexMode: AiSkillIndexMode;
  /** This installation's handle and canonical address, or null when it has no hosted identity. */
  ship: AiContextShip | null;
  /** The managed mailbox the caller's owner reads and sends as, or null when this installation has none. */
  mailbox: AiContextMailbox | null;
};

/** Read-only standing context the Kernel selects for an account role. */
export type AiRoleContext = {
  /** The prompt root the files render under. */
  name: string;
  /** Where the caller can read the files. */
  location: string;
  files: ContextFile[];
};

export type AiContextShip = {
  handle: string;
  /** The canonical web origin, such as https://esteve.ship.space. */
  origin: string;
  /** The domain every Ship of this installation's deployment shares, such as ship.space. */
  domain: string;
};

export type AiContextMailbox = {
  address: string;
};

export type AiSkillIndexEntry = {
  id: string;
  name: string;
  description: string;
  source: {
    /** `system` skills are the read-only built-ins at /sys/skills.d. */
    kind: "system" | "home";
    label: string;
    writable: boolean;
  };
};

export type AiSkillIndexMode = "summary" | "names" | "off";

/** One complete text-model connection. */
export type AiModelConfig = {
  provider: string;
  model: string;
  /** Empty for providers whose deployment binding supplies authentication. */
  apiKey: string;
  baseUrl?: string;
  providerStyle?: string;
  transportTarget?: string;
  /** Saved OAuth connection in this model's credential scope; omitted uses the existing default. */
  oauthAccountKey?: string;
  maxTokens?: number;
  contextWindowTokens?: number;
};

/**
 * A stored model connection. Its credential lives at the entry's config path
 * so callers may list the stack without gaining access to the secret.
 */
export type AiModelEntry = Omit<AiModelConfig, "apiKey"> & {
  /** Stable reference used by agent and Process preferences. */
  id: string;
  /** Human-readable label shown in model pickers. */
  name: string;
};

/** First entry is primary; each later entry is tried in order as a fallback. */
export type AiModelStack = {
  version: 1;
  models: AiModelEntry[];
};

export type AiModelsArgs = Record<string, never>;

/** Where an effective model entry comes from, outermost layer first. */
export type AiModelSource = "personal" | "system" | "base";

/** One entry of the effective, ordered text-model stack, without its credential. */
export type AiModelListEntry = AiModelEntry & {
  /**
   * `personal` entries belong to the owner's own list, `system` entries to
   * the installation-wide list, and `base` entries to the deployment's
   * implicit stack that every list extends.
   */
  source: AiModelSource;
  /**
   * Whether this entry can authenticate from stored state: a saved key at
   * its credential path or a connected OAuth account in its scope. Base
   * entries never need one.
   */
  hasCredential: boolean;
};

/**
 * The effective stack for the caller's owner account in layered order:
 * personal entries, then system entries, then the deployment base, each
 * layer in its configured order. Generation moves `preferredModelId` to the
 * front; the listing keeps the stored order so a client can edit a layer
 * without baking that preference into it.
 * `modelOrder`, when present, is applied before the first-choice preference.
 */
export type AiModelsResult = {
  models: AiModelListEntry[];
  /** Stable id of the entry generation runs first, when a valid preference is set. */
  preferredModelId: string | null;
  /** Owner's optional ID order across layers; unknown IDs are skipped and unlisted models follow. */
  modelOrder?: string[];
};

/** Resolve fallback order without changing model definitions or their credential scope. */
export function orderAiModelIds(
  availableIds: readonly string[],
  modelOrder: readonly string[] = [],
  preferredModelId?: string | null,
): string[] {
  const available = new Map(availableIds.map((id) => [id.toLowerCase(), id]));
  return [...new Set([preferredModelId ?? "", ...modelOrder, ...availableIds].flatMap((id) => {
    const canonical = available.get(id.trim().toLowerCase());
    return canonical ? [canonical] : [];
  }))];
}

export type AiConfigArgs = {
  /**
   * Complete request-local model configuration, used by model validation.
   * When modelId identifies the same stored connection, omitting apiKey retains
   * that entry's credential; changed connection fields make the request
   * keyless, and an explicit empty string always clears it for the request.
   */
  modelConfig?: Omit<AiModelConfig, "apiKey"> & { apiKey?: string };
  /** Stable model entry preference; it only reorders the owner's stack. */
  modelId?: string;
  /** Reconcile a previously saved Process preference after its model was removed. */
  inheritIfModelMissing?: boolean;
  /** Request or Process-local reasoning preference. */
  reasoning?: string;
};

export type ContextFile = {
  name: string;
  text: string;
};

export type AiTextExecutor =
  | {
      kind: "process";
      pid: string;
    }
  | {
      kind: "kernel";
    }
  | {
      kind: "device";
      target: string;
    };

export type AiConfigResult = {
  /** Saved preference absent from the owner's stack; the returned config inherits its defaults. */
  missingModelId?: string;
  /** Owning human's identity when the process runs as a distinct agent account. */
  owner?: ProcessIdentity | null;
  executor: AiTextExecutor;
  provider: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  providerStyle?: string;
  transportTarget?: string;
  openAiCodex?: {
    accountId?: string;
  };
  reasoning?: string;
  maxTokens: number;
  contextWindowTokens: number | null;
  contextWindowSource: "model" | "config" | "unknown";
  systemContextFiles?: ContextFile[];
  roleContext?: AiRoleContext;
  system?: {
    timezone: string;
    language?: string;
  };
  accountApprovalPolicy?: string | null;
  capabilities: string[];
  maxContextBytes: number;
  generationTimeoutMs: number;
  generationStreaming?: "auto" | "off";
  fallbacks?: AiConfigFallback[];
  media?: {
    transcriptionProvider: string;
    transcriptionModel: string;
    transcriptionApiKey: string;
    transcriptionMaxBytes: number;
    imageReadingMaxBytes: number;
    imageReadingMaxTokens: number;
    imageReadingMaxObjects: number;
    imageReadingTimeoutMs: number;
    imageGenerationProvider: string;
    imageGenerationModel: string;
    imageGenerationApiKey: string;
    speechProvider: string;
    speechModel: string;
    speechApiKey: string;
    speechSpeaker: string;
    speechEncoding: string;
    speechMaxChars: number;
    speechTimeoutMs: number;
  };
};

export type AiConfigFallback = {
  modelId?: string;
  modelName?: string;
  provider: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  providerStyle?: string;
  transportTarget?: string;
  openAiCodex?: {
    accountId?: string;
  };
  reasoning?: string;
  maxTokens: number;
  contextWindowTokens: number | null;
  contextWindowSource: "model" | "config" | "unknown";
  generationTimeoutMs: number;
  generationStreaming?: "auto" | "off";
};

export type AiTextContent = {
  type: "text";
  text: string;
  textSignature?: string;
};

export type AiThinkingContent = {
  type: "thinking";
  thinking: string;
  thinkingSignature?: string;
  redacted?: boolean;
};

export type AiImageContent = {
  type: "image";
  // Model context may contain multiple images, so each block deliberately keeps
  // its own base64 payload instead of using the single top-level frame body.
  data: string;
  mimeType: string;
};

export type AiToolCall = {
  type: "toolCall";
  id: string;
  name: string;
  arguments: JsonObject;
  thoughtSignature?: string;
};

export type AiUsageCost = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
};

export type AiUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  totalTokens: number;
  cost: AiUsageCost;
};

export type AiStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export type AiUserMessage = {
  role: "user";
  content: string | Array<AiTextContent | AiImageContent>;
  timestamp?: number;
};

export type AiAssistantMessage = {
  role: "assistant";
  content: Array<AiTextContent | AiThinkingContent | AiToolCall>;
  api: string;
  provider: string;
  model: string;
  responseModel?: string;
  responseId?: string;
  diagnostics?: unknown[];
  usage: AiUsage;
  /** Inference owns provider pricing metadata; absent on historical records. */
  usageCostSource?: "model-pricing" | "provider" | null;
  stopReason: AiStopReason;
  errorMessage?: string;
  timestamp?: number;
};

export type AiToolResultMessage = {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: Array<AiTextContent | AiImageContent>;
  details?: unknown;
  isError: boolean;
  timestamp?: number;
};

export type AiTextMessage = AiUserMessage | AiAssistantMessage | AiToolResultMessage;

export type AiTextTool = {
  name: string;
  description: string;
  parameters: JsonObject;
};

export type AiTextGenerationReasoning =
  | "inherit"
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh";

export type AiTextGenerateOptions = {
  maxTokens?: number;
  reasoning?: AiTextGenerationReasoning;
  timeoutMs?: number;
};

export type AiTextGenerateConfig = {
  modelConfig?: Omit<AiModelConfig, "apiKey"> & { apiKey?: string };
  modelId?: string;
  reasoning?: string;
};

export type AiTextGenerateArgs = {
  target?: string;
  systemPrompt?: string;
  messages: AiTextMessage[];
  tools?: AiTextTool[];
  config?: AiTextGenerateConfig;
  options?: AiTextGenerateOptions;
  sessionAffinityKey?: string;
};

export type AiTextGenerateResult = {
  message: AiAssistantMessage;
  provider: string;
  model: string;
  text?: string;
};

export type AiTranscriptionCreateArgs = {
  pid?: string;
  audio: {
    mimeType: string;
    filename?: string;
  };
  language?: string;
  prompt?: string;
  mode?: "transcribe" | "translate";
};

export type AiTranscriptionCreateResult = {
  text: string;
  language?: string;
  duration?: number;
  segments?: unknown[];
  provider: string;
  model: string;
};

export type AiImageReadResponseFormat =
  | "text"
  | "json"
  | "xml"
  | "markdown"
  | "csv";

type AiImageReadCommonArgs = {
  image: {
    mimeType: string;
    filename?: string;
  };
};

type AiImageReadGenerationArgs = AiImageReadCommonArgs & {
  maxTokens?: number;
  temperature?: number;
  topP?: number;
};

export type AiImageReadArgs =
  | (AiImageReadGenerationArgs & {
    mode?: "caption";
    captionLength?: "short" | "normal" | "long";
    stream?: boolean;
  })
  | (AiImageReadGenerationArgs & {
    mode: "query";
    prompt: string;
    reasoning?: boolean;
    responseFormat?: AiImageReadResponseFormat;
    schema?: JsonObject;
    stream?: boolean;
  })
  | (AiImageReadGenerationArgs & {
    mode: "ocr";
    prompt?: string;
    responseFormat?: AiImageReadResponseFormat;
    schema?: JsonObject;
    stream?: boolean;
  })
  | (AiImageReadCommonArgs & {
    mode: "point";
    target: string;
    maxObjects?: number;
  })
  | (AiImageReadCommonArgs & {
    mode: "detect";
    target: string;
    maxObjects?: number;
  });

export type AiImagePoint = {
  x: number;
  y: number;
};

export type AiImageObject = {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
};

export type AiImageReadMetrics = {
  inputTokens: number;
  outputTokens: number;
  prefillTimeMs: number;
  decodeTimeMs: number;
  timeToFirstTokenMs: number;
};

export type AiImageReadReasoning = {
  text: string;
  grounding: Array<{
    startIndex: number;
    endIndex: number;
    points: AiImagePoint[];
  }>;
};

type AiImageReadResultMetadata = {
  provider: string;
  model: string;
  finishReason?: string;
  metrics?: AiImageReadMetrics;
  reasoning?: AiImageReadReasoning;
};

export type AiImageReadResult =
  | (AiImageReadResultMetadata & {
    mode: "caption";
    text: string;
    caption: string;
    captionLength: "short" | "normal" | "long";
  })
  | (AiImageReadResultMetadata & {
    mode: "query" | "ocr";
    text: string;
    answer: string;
    responseFormat: AiImageReadResponseFormat;
    structured?: unknown;
  })
  | (AiImageReadResultMetadata & {
    mode: "point";
    points: AiImagePoint[];
  })
  | (AiImageReadResultMetadata & {
    mode: "detect";
    objects: AiImageObject[];
  })
  | (AiImageReadResultMetadata & {
    mode: "caption" | "query" | "ocr";
    streamed: true;
    contentType: "text/plain; charset=utf-8";
  });

export type AiImageGenerateArgs = {
  prompt: string;
  model?: string;
  size?: string;
  aspect?: string;
  quality?: string;
  format?: string;
  timeoutMs?: number;
};

export type AiImageGenerateResult = {
  image: {
    mimeType: string;
    size: number;
  };
  provider: string;
  model: string;
  revisedPrompt?: string;
  url?: string;
};

export type AiSpeechCreateArgs = {
  text: string;
  textFormat?: "markdown" | "plain";
  model?: string;
  voice?: string;
  language?: string;
  encoding?: string;
  container?: string;
  sampleRate?: number;
  bitRate?: number;
};

export type AiSpeechCreateResult = {
  audio: {
    mimeType: string;
    size: number;
  };
  provider: string;
  model: string;
  voice?: string;
  encoding?: string;
  container?: string;
  skipped?: boolean;
};
