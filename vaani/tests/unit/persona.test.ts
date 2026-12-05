import { describe, expect, it } from "vitest";
import { assistantLabel as serverLabel, R } from "@shared/replies.ts";
import { answerSystemPrompt, extractionSystemPrompt } from "@shared/prompts.ts";
import { assistantLabel as clientLabel, speakingLabel } from "@/features/assistant/copy";
import { salon } from "./fixtures";

const gopi = { ...salon, assistant_owner_name_en: "Gopinath", assistant_owner_name_ta: "கோபிநாத்" };

describe("assistant persona", () => {
  it("defaults to Vaani and always says AI", () => {
    expect(R.welcome(salon, "en")).toContain("I'm Vaani, the salon's AI assistant.");
    expect(R.welcome(salon, "ta")).toContain("வாணி, சலூனின் AI உதவியாளர்");
  });

  it("speaks for the owner but still discloses it is an AI", () => {
    expect(R.welcome(gopi, "en")).toBe("Hello! Welcome to Glow Salon. I'm Gopinath's AI assistant. I can help with appointments, prices and timings.");
    expect(R.welcome(gopi, "ta")).toContain("நான் கோபிநாத் அவர்களின் AI உதவியாளர்.");
  });

  it("uses the English name in Tamil when no Tamil name is set", () => {
    expect(serverLabel({ assistant_owner_name_en: "Gopinath" }, "ta")).toBe("Gopinath அவர்களின் AI உதவியாளர்");
    expect(serverLabel({ assistant_owner_name_en: "  " }, "en")).toBe("Vaani, the salon's AI assistant");
  });

  it("client label matches the server label", () => {
    for (const lang of ["en", "ta"] as const) {
      for (const p of [{}, { en: "Gopinath" }, { en: "Gopinath", ta: "கோபிநாத்" }] as { en?: string; ta?: string }[]) {
        expect(clientLabel({ owner_name_en: p.en, owner_name_ta: p.ta }, lang))
          .toBe(serverLabel({ assistant_owner_name_en: p.en, assistant_owner_name_ta: p.ta }, lang));
      }
    }
    expect(speakingLabel({ owner_name_en: "Gopinath" }, "en")).toBe("Gopinath's AI assistant is speaking");
  });

  it("system prompts name the persona and forbid claiming to be the person", () => {
    for (const p of [answerSystemPrompt(gopi, "en"), extractionSystemPrompt(gopi, "2026-12-05", "Saturday")]) {
      expect(p).toContain("Your name: Gopinath's AI assistant");
      expect(p).toContain("Never claim to be a human or to be the person you are named after");
      expect(p).not.toMatch(/You are Vaani/);
    }
  });
});
