import type { ReplyLanguage } from "../../shared/src/platform-replies";

/**
 * What the line says to a message that came by SMS or RCS. The sender of an iMessage is vouched for
 * by Apple; an SMS sender can be forged, so Ship neither connects nor hears one.
 */
const SMS_ONLY = {
  en: "Ship talks here only through iMessage, and this message came as an SMS. Please send it again from iMessage on an iPhone, iPad or Mac.",
  es: "Ship solo habla aquí por iMessage, y este mensaje ha llegado como SMS. Vuelve a enviarlo desde iMessage en un iPhone, iPad o Mac.",
  pt: "O Ship só fala aqui pelo iMessage, e esta mensagem chegou como SMS. Envie de novo pelo iMessage em um iPhone, iPad ou Mac.",
} satisfies Record<ReplyLanguage, string>;

export function smsOnlyReply(language: ReplyLanguage): string {
  return SMS_ONLY[language];
}
