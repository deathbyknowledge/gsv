import type { AdapterDataScope } from "../../shared/src/retirement";
import type { ProcHilRequest } from "../../../../packages/gsv/src/protocol/syscalls/proc.js";
import { messageChoicesText, messageChoiceTaken } from "../../../../packages/gsv/src/protocol/message-choices.js";
import type { AdapterGatewayBinding } from "../../shared/src/gateway-rpc";
import {
  ADAPTER_HIL_ENDED_TEXT,
  prepareAdapterHilApproval,
  submitAdapterHilApproval,
  type AdapterHilDecision,
  type AdapterHilResolution,
} from "../../shared/src/hil-approval";
import {
  createAdapterHilPresentation,
  renderAdapterHilPrompt,
  renderAdapterHilResolution,
} from "../../shared/src/peer-render";
import type { AdapterDeliveryContext, AdapterInstallationContext } from "./types";

const PROVIDER = "imessage";
/** The answers, in the order the prompt numbers them. */
export const IMESSAGE_APPROVAL_CHOICES = ["Allow once", "Always allow", "Block"] as const;
const DECISIONS: readonly AdapterHilDecision[] = [
  { decision: "approve", remember: false },
  { decision: "approve", remember: true },
  { decision: "deny", remember: false },
];
/** How long a number the person writes still answers the approval Ship asked for. */
export const IMESSAGE_APPROVAL_ANSWER_MS = 60 * 60 * 1000;

/** An approval this adapter asked for, which the person's next answer settles. */
export type IMessageApprovalPrompt = { token: string; text: string };

/**
 * Persists a callback capability before asking. iMessage has no buttons, so the prompt numbers the
 * answers, and the person writes the number or the words back. Null when the request can't be
 * answered here, so the plain text sends the person to Chat. The same request yields the same token.
 */
export async function prepareIMessageApproval(
  storage: DurableObjectStorage,
  context: AdapterDeliveryContext,
  request: ProcHilRequest,
  owner: AdapterDataScope,
): Promise<IMessageApprovalPrompt | null> {
  const presentation = createAdapterHilPresentation(context, request);
  const token = await prepareAdapterHilApproval(storage, PROVIDER, undefined, context, request, presentation, owner);
  if (!token) return null;
  return { token, text: messageChoicesText(renderAdapterHilPrompt(presentation, "native"), IMESSAGE_APPROVAL_CHOICES) };
}

/** Which answer a message gives, or null when it says something else. */
export function imessageApprovalAnswer(text: string): AdapterHilDecision | null {
  const taken = messageChoiceTaken(text, IMESSAGE_APPROVAL_CHOICES);
  return taken === null ? null : DECISIONS[taken - 1]!;
}

/**
 * Resolves an answer through the ordinary linked-human proc.hil path. The person's own words already
 * say what they chose, so only another outcome needs a reply; null says nothing more is needed.
 */
export async function handleIMessageApprovalAnswer(
  storage: DurableObjectStorage,
  gateway: AdapterGatewayBinding,
  installation: AdapterInstallationContext,
  answer: { token: string; actorId: string; surfaceId: string; interactionId: string; decision: AdapterHilDecision },
): Promise<string | null> {
  const submission = await submitAdapterHilApproval(storage, gateway, installation, {
    provider: PROVIDER,
    token: answer.token,
    actorId: answer.actorId,
    surface: { kind: "dm", id: answer.surfaceId },
    // A written answer belongs to no message of Ship's; the token alone names the request.
    providerMessageId: `approval:${answer.token}`,
    interactionId: answer.interactionId,
    decision: answer.decision.decision,
    remember: answer.decision.remember,
  });
  if (submission.kind === "invalid") return "This approval is no longer available.";
  if (submission.kind === "processing") {
    return renderAdapterHilResolution(submission.presentation, "This approval is already being handled.");
  }
  const chosen = answer.decision.decision === "deny" ? "deny" : answer.decision.remember ? "approve_always" : "approve";
  return submission.resolution === chosen
    ? null
    : renderAdapterHilResolution(submission.presentation, resolutionText(submission.resolution));
}

function resolutionText(resolution: AdapterHilResolution | undefined): string {
  switch (resolution) {
    case "approve": return "Allowed once.";
    case "approve_always": return "Allowed from now on. Change this in Settings → Permissions.";
    case "deny": return "Blocked.";
    default: return ADAPTER_HIL_ENDED_TEXT;
  }
}
