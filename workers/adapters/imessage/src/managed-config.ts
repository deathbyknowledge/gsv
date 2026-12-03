/** A phone number in international form, with its leading +. */
const E164_PATTERN = /^\+[1-9][0-9]{6,14}$/;
/** An Apple Account email someone sends iMessages from instead of a number. */
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A webhook secret long enough that guessing it is hopeless. */
const MIN_WEBHOOK_SECRET_LENGTH = 32;

export type ManagedIMessageConfigEnv = {
  SENDBLUE_API_KEY_ID?: string;
  SENDBLUE_API_SECRET_KEY?: string;
  /** What Sendblue sends in `sb-signing-secret` with every webhook delivery. */
  SENDBLUE_WEBHOOK_SECRET?: string;
  /** The Sendblue line people message, in E.164 with its leading +. */
  SENDBLUE_FROM_NUMBER?: string;
  /** Where someone without a Ship creates one; unlinked senders are pointed there. */
  GSV_SIGNUP_URL?: string;
};

/**
 * Who an iMessage comes from or goes to: a number in E.164, or an Apple Account email, lowercased.
 * Null for anything else, including a group's participants list or an empty field.
 */
export function normalizeIMessageHandle(value: string | null | undefined): string | null {
  const handle = value?.trim() ?? "";
  if (E164_PATTERN.test(handle)) return handle;
  const email = handle.toLowerCase();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

export function isIMessageHandle(value: string): boolean {
  return normalizeIMessageHandle(value) === value;
}

/** The line people message, or null when it is missing or isn't a number in E.164. */
export function sendblueFromNumber(env: Pick<ManagedIMessageConfigEnv, "SENDBLUE_FROM_NUMBER">): string | null {
  const number = env.SENDBLUE_FROM_NUMBER?.trim() ?? "";
  return E164_PATTERN.test(number) ? number : null;
}

export function sendblueWebhookSecret(env: Pick<ManagedIMessageConfigEnv, "SENDBLUE_WEBHOOK_SECRET">): string | null {
  const secret = env.SENDBLUE_WEBHOOK_SECRET?.trim() ?? "";
  return secret.length >= MIN_WEBHOOK_SECRET_LENGTH ? secret : null;
}

/**
 * A Messages chat with the line. With `text` it opens ready to send that message. The body follows
 * `?&`, which both iOS and Android read; only a phone, or a Mac with Messages, opens it.
 */
export function imessageChatUrl(number: string | null, text?: string): string | undefined {
  if (!number || !E164_PATTERN.test(number)) return undefined;
  return text === undefined ? `sms:${number}` : `sms:${number}?&body=${encodeURIComponent(text)}`;
}

export function managedIMessageConfigured(env: ManagedIMessageConfigEnv): boolean {
  return Boolean(
    env.SENDBLUE_API_KEY_ID?.trim()
    && env.SENDBLUE_API_SECRET_KEY?.trim()
    && sendblueWebhookSecret(env)
    && sendblueFromNumber(env),
  );
}

/** The number's digits, for the reply language its calling code suggests; none for an email. */
export function handleDigits(handle: string): string {
  return E164_PATTERN.test(handle) ? handle.slice(1) : "";
}
