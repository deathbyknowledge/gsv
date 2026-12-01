import { describe, expect, it } from "vitest";

import {
  DEFAULT_WHATSAPP_TEMPLATE_LANGUAGE,
  DEFAULT_WHATSAPP_TEMPLATE_NAME,
  managedWhatsAppTemplate,
  managedWhatsAppUnreachableCallingCodes,
  whatsAppCountrySupported,
} from "./managed-config";

describe("managedWhatsAppUnreachableCallingCodes", () => {
  it("keeps a number outside Brazil and Indonesia from both", () => {
    expect(managedWhatsAppUnreachableCallingCodes({ WHATSAPP_DISPLAY_NUMBER: "+34 600 000 000" })).toEqual(["55", "62"]);
  });

  it("keeps a number inside one of them only from the other", () => {
    expect(managedWhatsAppUnreachableCallingCodes({ WHATSAPP_DISPLAY_NUMBER: "+55 11 90000-0000" })).toEqual(["62"]);
    expect(managedWhatsAppUnreachableCallingCodes({ WHATSAPP_DISPLAY_NUMBER: "+62 812 0000 0000" })).toEqual(["55"]);
  });

  it("lets the operator state Meta's record instead", () => {
    const env = { WHATSAPP_DISPLAY_NUMBER: "+34600000000", WHATSAPP_UNREACHABLE_CALLING_CODES: " +62, 55 ,62, " };
    expect(managedWhatsAppUnreachableCallingCodes(env)).toEqual(["62", "55"]);
    const unlocked = { WHATSAPP_DISPLAY_NUMBER: "+34600000000", WHATSAPP_UNREACHABLE_CALLING_CODES: "" };
    expect(managedWhatsAppUnreachableCallingCodes(unlocked)).toEqual([]);
  });

  it("keeps the default rule when the override is malformed", () => {
    for (const value of ["6x", "55, bad", "+", "1234"]) {
      expect(managedWhatsAppUnreachableCallingCodes({ WHATSAPP_DISPLAY_NUMBER: "+34600000000", WHATSAPP_UNREACHABLE_CALLING_CODES: value }))
        .toEqual(["55", "62"]);
      expect(managedWhatsAppUnreachableCallingCodes({ WHATSAPP_DISPLAY_NUMBER: "+5511900000000", WHATSAPP_UNREACHABLE_CALLING_CODES: value }))
        .toEqual(["62"]);
    }
  });
});

describe("managedWhatsAppTemplate", () => {
  it("defaults the template name and language when the operator sets nothing", () => {
    expect(managedWhatsAppTemplate({})).toEqual({
      name: DEFAULT_WHATSAPP_TEMPLATE_NAME,
      language: DEFAULT_WHATSAPP_TEMPLATE_LANGUAGE,
    });
    expect(DEFAULT_WHATSAPP_TEMPLATE_NAME).toBe("gsv_message");
    expect(DEFAULT_WHATSAPP_TEMPLATE_LANGUAGE).toBe("en");
  });

  it("accepts and trims operator values", () => {
    expect(managedWhatsAppTemplate({ WHATSAPP_TEMPLATE_NAME: " gsv_reply ", WHATSAPP_TEMPLATE_LANGUAGE: "pt_BR" }))
      .toEqual({ name: "gsv_reply", language: "pt_BR" });
  });

  it("reads an empty name as templates switched off and rejects values Meta would refuse", () => {
    expect(managedWhatsAppTemplate({ WHATSAPP_TEMPLATE_NAME: "" })).toBeNull();
    expect(managedWhatsAppTemplate({ WHATSAPP_TEMPLATE_NAME: "Bad Name" })).toBeNull();
    expect(managedWhatsAppTemplate({ WHATSAPP_TEMPLATE_LANGUAGE: "english" })).toBeNull();
  });
});

describe("managed WhatsApp supported countries", () => {
  it("serves everyone until the operator names countries", () => {
    expect(whatsAppCountrySupported({}, "96700000000")).toBe(true);
    expect(whatsAppCountrySupported({ WHATSAPP_SUPPORTED_COUNTRIES: " " }, "YE.1234")).toBe(true);
  });

  it("matches a number by calling code and a user ID by country", () => {
    const env = { WHATSAPP_SUPPORTED_COUNTRIES: "ES:34, PT:351" };
    for (const address of ["34611111189", "351911111111", "ES.77777777777777777777", "PT.1"]) {
      expect(whatsAppCountrySupported(env, address)).toBe(true);
    }
    for (const address of ["96700000000", "35311111111", "YE.1234", "", "ES", "es.1"]) {
      expect(whatsAppCountrySupported(env, address)).toBe(false);
    }
  });

  it.each(["ES", "ES:", "es:34", "ES:034", "ES:34;PT:351", "ES:34,nope", ","])("serves nobody when the list is malformed (%s)", (value) => {
    expect(whatsAppCountrySupported({ WHATSAPP_SUPPORTED_COUNTRIES: value }, "34611111189")).toBe(false);
  });
});
