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
  api.getPublicSalon.mockResolvedValue(SALON);
  api.pollMessages.mockResolvedValue({ messages: [], mode: "AI" });
  api.startConversation.mockResolvedValue({ token: "tok", conversation_id: "c1", welcome: "வணக்கம்! நான் வாணி.", language: "ta", voice_available: true });
});

describe("AssistantPage", () => {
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
});
