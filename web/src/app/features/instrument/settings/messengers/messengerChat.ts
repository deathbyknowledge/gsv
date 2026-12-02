import type { ConsoleAdapterPairingInfo } from "../../../../services/system/consoleService";
import type { TextKey, Translate } from "../../../../i18n/locale";
import { whatsAppNumberFromChatUrl } from "./whatsapp";

/** The messengers that connect from a link Ship makes. */
export type MessengerChoice = "whatsapp" | "telegram" | "imessage";

export function isMessengerChoice(adapter: string): adapter is MessengerChoice {
  return adapter === "whatsapp" || adapter === "telegram" || adapter === "imessage";
}

/** How one messenger is opened, what it calls the account people write to, and the words for both. */
export type MessengerChat = {
  /** The chat with Ship, for someone already connected; empty until the adapter names the account. */
  url: string;
  /** Where a code can be sent by hand. */
  destination: string;
  /** Titles the step that sends the first message. */
  title: TextKey;
  /** What opening the messenger does. */
  start: TextKey;
  /** What to press there. */
  press: TextKey;
  /** What else matters there, where something does. */
  note?: TextKey;
  /** Whether only a phone opens the link, so a computer shows just its QR code. */
  phoneOnly?: true;
};

/** `linkUrl` is a link the Kernel just made, which names the account when the adapter's own details don't yet. */
export function messengerChat(
  adapter: MessengerChoice,
  info: Pick<ConsoleAdapterPairingInfo, "installUrl" | "botUsername"> | undefined,
  linkUrl: string | undefined,
  t: Translate,
): MessengerChat {
  switch (adapter) {
    case "whatsapp": {
      const number = whatsAppNumberFromChatUrl(linkUrl ?? info?.installUrl);
      return {
        url: number && `https://wa.me/${number.slice(1)}`,
        destination: number || t("settings.pairing.shipNumber"),
        title: "settings.pairing.messageNumberTitle",
        start: "settings.pairing.linkMessageStart",
        press: "onboarding.surface.pressSend",
      };
    }
    case "imessage": {
      const number = imessageNumberFromChatUrl(linkUrl ?? info?.installUrl);
      return {
        url: number && `sms:${number}`,
        destination: number || t("settings.pairing.shipNumber"),
        title: "settings.pairing.messageNumberTitle",
        start: "settings.pairing.linkMessagesStart",
        press: "onboarding.surface.pressSend",
        phoneOnly: true,
        note: "settings.pairing.imessageOnly",
      };
    }
    case "telegram": {
      const bot = info?.botUsername?.replace(/^@/, "") ?? "";
      return {
        url: bot && `https://t.me/${bot}`,
        destination: bot ? `@${bot}` : t("settings.pairing.shipBot"),
        title: "settings.pairing.messageBotTitle",
        start: "settings.pairing.linkTelegramStart",
        press: "onboarding.surface.pressStart",
      };
    }
  }
}

/** The operator's iMessage number in E.164, from an `sms:` link that opens Messages on it. */
export function imessageNumberFromChatUrl(value: string | undefined): string {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "sms:" && /^\+[1-9][0-9]{6,14}$/.test(url.pathname) ? url.pathname : "";
  } catch {
    return "";
  }
}

