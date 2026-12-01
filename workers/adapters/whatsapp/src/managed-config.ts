import { isWhatsAppUserId } from "./whatsapp-address";

const E164_PATTERN = /^\+[1-9][0-9]{4,14}$/;
const GRAPH_ID_PATTERN = /^[0-9]{1,32}$/;
const VERIFY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
/** Meta template names are lowercase letters, digits and underscores. */
const TEMPLATE_NAME_PATTERN = /^[a-z0-9_]{1,512}$/;
/** Meta language codes such as `en`, `en_US` or `pt_BR`. */
const TEMPLATE_LANGUAGE_PATTERN = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;

export const DEFAULT_WHATSAPP_TEMPLATE_NAME = "gsv_message";
export const DEFAULT_WHATSAPP_TEMPLATE_LANGUAGE = "en";

export type ManagedWhatsAppTemplateEnv = {
  WHATSAPP_TEMPLATE_NAME?: string;
  WHATSAPP_TEMPLATE_LANGUAGE?: string;
};

export type ManagedWhatsAppConfigEnv = ManagedWhatsAppTemplateEnv & {
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_BUSINESS_ACCOUNT_ID?: string;
  WHATSAPP_WEBHOOK_BASE_URL?: string;
  WHATSAPP_DISPLAY_NUMBER?: string;
  WHATSAPP_UNREACHABLE_CALLING_CODES?: string;
  WHATSAPP_SUPPORTED_COUNTRIES?: string;
  /** Where someone without a Ship creates one; unlinked senders are pointed there. */
  GSV_SIGNUP_URL?: string;
};

/** The notification template used outside the customer service window. */
export type ManagedWhatsAppTemplate = {
  name: string;
  language: string;
};

/**
 * The template the adapter sends outside the window. Unset values take the
 * defaults; an empty name switches templates off, and an invalid value reads
 * as not configured so the send fails with a pointer to the docs.
 */
export function managedWhatsAppTemplate(env: ManagedWhatsAppTemplateEnv): ManagedWhatsAppTemplate | null {
  const name = env.WHATSAPP_TEMPLATE_NAME === undefined
    ? DEFAULT_WHATSAPP_TEMPLATE_NAME
    : env.WHATSAPP_TEMPLATE_NAME.trim();
  const language = env.WHATSAPP_TEMPLATE_LANGUAGE === undefined
    ? DEFAULT_WHATSAPP_TEMPLATE_LANGUAGE
    : env.WHATSAPP_TEMPLATE_LANGUAGE.trim();
  if (!TEMPLATE_NAME_PATTERN.test(name) || !TEMPLATE_LANGUAGE_PATTERN.test(language)) return null;
  return { name, language };
}

/** The number people message, normalized to E.164 with a leading plus. */
export function normalizedManagedWhatsAppDisplayNumber(value: string | undefined): string {
  const compact = value?.replace(/[\s().-]+/g, "") ?? "";
  return compact.startsWith("+") ? compact : compact ? `+${compact}` : "";
}

export function validManagedWhatsAppDisplayNumber(value: string | undefined): boolean {
  return E164_PATTERN.test(normalizedManagedWhatsAppDisplayNumber(value));
}

/** The digits WhatsApp uses for its click-to-chat links and its actor ids. */
export function managedWhatsAppDisplayDigits(value: string | undefined): string {
  return normalizedManagedWhatsAppDisplayNumber(value).replace(/^\+/, "");
}

const WHATSAPP_CROSS_BORDER_COUNTRIES: ReadonlyArray<readonly [callingCode: string, name: string]> = [
  ["55", "Brazil"],
  ["62", "Indonesia"],
];
const CALLING_CODE_PATTERN = /^[1-9][0-9]{0,2}$/;

/** The operator's override as a list, or undefined when unset or when any entry is not a calling code. */
function configuredUnreachableCallingCodes(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const codes = value.split(",").map((code) => code.trim()).filter(Boolean).map((code) => code.replace(/^\+/, ""));
  if (!codes.every((code) => CALLING_CODE_PATTERN.test(code))) return undefined;
  return [...new Set(codes)];
}

/**
 * Calling codes Meta keeps this account from messaging. Unset, it follows Meta's restriction
 * on WhatsApp Business messaging across the borders of Brazil and Indonesia, keyed to the
 * display number's country: a number outside both reaches neither, and a number inside one
 * does not reach the other. Operators whose Meta record differs set
 * `WHATSAPP_UNREACHABLE_CALLING_CODES`, comma-separated, or empty once the account has
 * unlocked cross-border messaging. A malformed value keeps the default rule rather than
 * reading as unlocked.
 */
export function managedWhatsAppUnreachableCallingCodes(
  env: Pick<ManagedWhatsAppConfigEnv, "WHATSAPP_DISPLAY_NUMBER" | "WHATSAPP_UNREACHABLE_CALLING_CODES">,
): string[] {
  const configured = configuredUnreachableCallingCodes(env.WHATSAPP_UNREACHABLE_CALLING_CODES);
  if (configured) return configured;
  const digits = managedWhatsAppDisplayDigits(env.WHATSAPP_DISPLAY_NUMBER);
  return WHATSAPP_CROSS_BORDER_COUNTRIES
    .filter(([code]) => !digits.startsWith(code))
    .map(([code]) => code);
}

const SUPPORTED_COUNTRY_PATTERN = /^[A-Z]{2}:[1-9][0-9]{0,2}$/;

/**
 * Whether the operator serves this person's country. `WHATSAPP_SUPPORTED_COUNTRIES` lists
 * `country:calling code` pairs, such as `ES:34,PT:351`: a number is matched by its calling code
 * and a user ID by its country. Unset serves everyone; a malformed list serves nobody.
 */
export function whatsAppCountrySupported(
  env: Pick<ManagedWhatsAppConfigEnv, "WHATSAPP_SUPPORTED_COUNTRIES">,
  address: string,
): boolean {
  const value = env.WHATSAPP_SUPPORTED_COUNTRIES?.trim();
  if (!value) return true;
  const entries = value.split(",").map((entry) => entry.trim());
  if (!entries.every((entry) => SUPPORTED_COUNTRY_PATTERN.test(entry))) return false;
  const byCountry = isWhatsAppUserId(address);
  return entries.some((entry) => {
    const [country, callingCode] = entry.split(":");
    return address.startsWith(byCountry ? `${country}.` : callingCode);
  });
}

/** The agent-facing sentence about who this number cannot reach; empty when it reaches everyone. */
/** A chat with the platform number, with `text` ready to send when given. */
export function managedWhatsAppChatUrl(value: string | undefined, text?: string): string | undefined {
  if (!validManagedWhatsAppDisplayNumber(value)) return undefined;
  const url = `https://wa.me/${managedWhatsAppDisplayDigits(value)}`;
  return text === undefined ? url : `${url}?text=${encodeURIComponent(text)}`;
}

export function validManagedWhatsAppVerifyToken(value: string | undefined): boolean {
  return VERIFY_TOKEN_PATTERN.test(value?.trim() ?? "");
}

export function validManagedWhatsAppGraphId(value: string | undefined): boolean {
  return GRAPH_ID_PATTERN.test(value?.trim() ?? "");
}

export function validManagedWhatsAppWebhookBaseUrl(value: string | undefined): boolean {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.username && !url.password
      && url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function managedWhatsAppConfigured(env: ManagedWhatsAppConfigEnv): boolean {
  return Boolean(
    env.WHATSAPP_ACCESS_TOKEN?.trim()
    && (env.WHATSAPP_APP_SECRET?.trim().length ?? 0) >= 16
    && validManagedWhatsAppVerifyToken(env.WHATSAPP_VERIFY_TOKEN)
    && validManagedWhatsAppGraphId(env.WHATSAPP_PHONE_NUMBER_ID)
    && validManagedWhatsAppGraphId(env.WHATSAPP_BUSINESS_ACCOUNT_ID)
    && validManagedWhatsAppWebhookBaseUrl(env.WHATSAPP_WEBHOOK_BASE_URL)
    && validManagedWhatsAppDisplayNumber(env.WHATSAPP_DISPLAY_NUMBER),
  );
}

/** Keeps the country prefix and the last two digits; everything between is hidden. */
export function maskWhatsAppNumber(digits: string): string {
  if (!/^[0-9]{5,15}$/.test(digits)) return "";
  const head = digits.slice(0, 2);
  const tail = digits.slice(-2);
  return `+${head}${"•".repeat(digits.length - 4)}${tail}`;
}
