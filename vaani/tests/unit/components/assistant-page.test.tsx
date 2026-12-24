import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { COPY } from "@/features/assistant/copy";

const api = vi.hoisted(() => ({
  getPublicSalon: vi.fn(),
  startConversation: vi.fn(),
  sendMessage: vi.fn(),
  pollMessages: vi.fn(),
  sendVoice: vi.fn(),
  resumeConversation: vi.fn(),
}));
vi.mock("@/features/assistant/api", async (orig) => ({ ...(await orig<typeof import("@/features/assistant/api")>()), ...api }));

const recorder = vi.hoisted(() => ({ recording: false, supported: true, start: vi.fn(), stop: vi.fn() }));
vi.mock("@/features/assistant/use-recorder", () => ({ useRecorder: () => recorder }));

import AssistantPage from "@/features/assistant/AssistantPage";

const SALON = { id: "s1", name: "Glow Studio", slug: "glow", timezone: "Asia/Kolkata", currency: "INR", phone: null, address: null, default_language: "ta", services: [] };

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/s/glow"]}>
        <Routes><Route path="/s/:slug" element={<AssistantPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getPublicSalon.mockResolvedValue(SALON);
  api.pollMessages.mockResolvedValue({ messages: [], mode: "AI" });
  api.startConversation.mockResolvedValue({ token: "tok", conversation_id: "c1", welcome: "வணக்கம்! நான் வாணி.", language: "ta", voice_available: true });
});

describe("AssistantPage", () => {
  it("shows the owner persona with the AI disclosure on the language screen", async () => {
    api.getPublicSalon.mockResolvedValue({ ...SALON, assistant: { owner_name_en: "Gopinath", owner_name_ta: "கோபிநாத்" } });
    renderPage();
    const label = await screen.findByTestId("assistant-label");
    expect(label.textContent).toBe("கோபிநாத் அவர்களின் AI உதவியாளர் · Gopinath's AI assistant");
  });

  it("shows 'salon not found' for an unknown link", async () => {
    api.getPublicSalon.mockResolvedValue(null);
    renderPage();
    expect(await screen.findByText("Salon not found")).toBeInTheDocument();
  });

  it("starts in Tamil, renders the reply and shows a pending request card (never 'confirmed')", async () => {
    const user = userEvent.setup();
    api.sendMessage.mockResolvedValue({
      reply: "நன்றி. உங்கள் appointment request salon-க்கு அனுப்பப்பட்டுள்ளது.", language: "ta", mode: "AI", actions: ["booking_submitted"],
    });
    renderPage();
    await user.click(await screen.findByTestId("lang-ta"));
    expect(api.startConversation).toHaveBeenCalledWith("glow", "ta");
    expect(await screen.findByText("வணக்கம்! நான் வாணி.")).toBeInTheDocument();

    await user.type(screen.getByTestId("chat-input"), "நாளை மாலை 5 மணிக்கு haircut வேண்டும்");
    await user.click(screen.getByTestId("chat-send"));
    expect(api.sendMessage).toHaveBeenCalledWith("tok", "நாளை மாலை 5 மணிக்கு haircut வேண்டும்", "ta");

    const card = await screen.findByTestId("request-card");
    expect(within(card).getByText(COPY.ta.requestPending)).toBeInTheDocument();
    expect(screen.getByTestId("chat-log").textContent).not.toMatch(/confirmed|உறுதி செய்யப்பட்டது/i);
  });

  it("updates the request card from the server status: pending until staff approve, then confirmed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      api.sendMessage.mockResolvedValue({ reply: "Request sent.", language: "en", mode: "AI", actions: ["booking_submitted"] });
      api.pollMessages
        .mockResolvedValueOnce({ messages: [], mode: "AI", request_status: "PENDING_APPROVAL", cursor: "1970-01-01T00:00:00.000Z" })
        .mockResolvedValue({
          messages: [{ id: "m9", sender: "SYSTEM", content: "Your appointment is confirmed.", created_at: "2026-12-03T19:40:33.829Z" }],
          mode: "AI", request_status: "APPROVED", cursor: "2026-12-03T19:40:33.829Z",
        });
      renderPage();
      await user.click(await screen.findByTestId("lang-en"));
      await user.type(screen.getByTestId("chat-input"), "beard trim saturday 5pm");
      await user.click(screen.getByTestId("chat-send"));
      expect(within(await screen.findByTestId("request-card")).getByText(COPY.en.requestPending)).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(5000);
      expect(api.pollMessages).toHaveBeenNthCalledWith(1, "tok", "1970-01-01T00:00:00.000Z");
      expect(screen.getByTestId("request-card")).toHaveAttribute("data-status", "PENDING_APPROVAL");

      await vi.advanceTimersByTimeAsync(5000);
      await waitFor(() => expect(screen.getByTestId("request-card")).toHaveAttribute("data-status", "APPROVED"));
      expect(within(screen.getByTestId("request-card")).getByText(COPY.en.requestApproved)).toBeInTheDocument();
      expect(screen.queryByText(COPY.en.requestPending)).not.toBeInTheDocument();
      expect(screen.getByText("Your appointment is confirmed.")).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(5000);
      expect(api.pollMessages).toHaveBeenLastCalledWith("tok", "2026-12-03T19:40:33.829Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for voice consent before the microphone is opened, and respects 'type instead'", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId("lang-en"));
    await screen.findByTestId("chat-log");

    await user.click(screen.getByRole("button", { name: COPY.en.micStart }));
    expect(await screen.findByText(COPY.en.consentBody)).toBeInTheDocument();
    expect(recorder.start).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: COPY.en.consentDecline }));
    expect(recorder.start).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: COPY.en.micStart }));
    await user.click(await screen.findByRole("button", { name: COPY.en.consentAgree }));
    await waitFor(() => expect(recorder.start).toHaveBeenCalledTimes(1));
  });

  it("shows a friendly error when the server refuses to start", async () => {
    const user = userEvent.setup();
    api.startConversation.mockRejectedValue(new Error("boom"));
    renderPage();
    await user.click(await screen.findByTestId("lang-en"));
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.en.error);
  });

  describe("chat survives a reload", () => {
    const TOKEN = "t".repeat(43);
    const resumed = {
      conversation_id: "c1", language: "ta", mode: "AI", request_status: "PENDING_APPROVAL", voice_available: true, cursor: "2026-12-24T10:00:02Z",
      messages: [
        { id: "m1", sender: "AI", content: "வணக்கம்!", voice: false, created_at: "2026-12-24T10:00:00Z" },
        { id: "m2", sender: "CUSTOMER", content: "நாளை தாடி trim", voice: true, created_at: "2026-12-24T10:00:01Z" },
        { id: "m3", sender: "STAFF", content: "Karthik is free at 11", voice: false, created_at: "2026-12-24T10:00:02Z" },
      ],
    };

    it("saves the session when a chat starts", async () => {
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByTestId("lang-ta"));
      await screen.findByTestId("chat-log");
      expect(JSON.parse(localStorage.getItem("salon-chat:glow")!)).toMatchObject({ token: "tok", lang: "ta" });
    });

    it("restores history, language and request status instead of showing the language picker", async () => {
      localStorage.setItem("salon-chat:glow", JSON.stringify({ token: TOKEN, lang: "ta", savedAt: Date.now() }));
      api.resumeConversation.mockResolvedValue(resumed);
      renderPage();
      const log = await screen.findByTestId("chat-log");
      expect(api.resumeConversation).toHaveBeenCalledWith(TOKEN);
      expect(api.startConversation).not.toHaveBeenCalled();
      expect(within(log).getByText("நாளை தாடி trim")).toBeInTheDocument();
      expect(within(log).getByTestId("msg-staff")).toHaveTextContent("Karthik is free at 11");
      expect(screen.getByTestId("request-card")).toHaveAttribute("data-status", "PENDING_APPROVAL");
      expect(screen.queryByTestId("lang-ta")).not.toBeInTheDocument();
    });

    it("forgets an expired session and shows the language picker", async () => {
      const { AssistantError } = await import("@/features/assistant/api");
      localStorage.setItem("salon-chat:glow", JSON.stringify({ token: TOKEN, lang: "en", savedAt: Date.now() }));
      api.resumeConversation.mockRejectedValue(new AssistantError("SESSION_EXPIRED", 410));
      renderPage();
      expect(await screen.findByTestId("lang-ta")).toBeInTheDocument();
      expect(localStorage.getItem("salon-chat:glow")).toBeNull();
    });

    it("keeps the session through a network error so the next reload can retry", async () => {
      const { AssistantError } = await import("@/features/assistant/api");
      localStorage.setItem("salon-chat:glow", JSON.stringify({ token: TOKEN, lang: "en", savedAt: Date.now() }));
      api.resumeConversation.mockRejectedValue(new AssistantError("NETWORK", 0));
      renderPage();
      expect(await screen.findByTestId("lang-ta")).toBeInTheDocument();
      expect(localStorage.getItem("salon-chat:glow")).not.toBeNull();
    });

    it("New chat clears the saved session and returns to the language picker", async () => {
      const user = userEvent.setup();
      localStorage.setItem("salon-chat:glow", JSON.stringify({ token: TOKEN, lang: "ta", savedAt: Date.now() }));
      api.resumeConversation.mockResolvedValue(resumed);
      renderPage();
      await user.click(await screen.findByTestId("new-chat"));
      expect(await screen.findByTestId("lang-ta")).toBeInTheDocument();
      expect(localStorage.getItem("salon-chat:glow")).toBeNull();
    });
  });
});
