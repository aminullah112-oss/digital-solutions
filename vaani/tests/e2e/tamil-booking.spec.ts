import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { need, readFixture } from "./env";

/**
 * Acceptance flow from the product spec:
 * Tamil customer requests a booking -> request is PENDING (never confirmed by AI) ->
 * receptionist approves -> appointment APPROVED -> customer receives the approval message.
 */
test("Tamil booking request is approved by the receptionist and the customer is notified", async ({ browser }) => {
  const fx = readFixture();

  // ---------------------------------------------------------------- customer
  const customer = await (await browser.newContext()).newPage();
  await customer.goto(`/s/${fx.slug}`);
  await customer.getByTestId("lang-ta").click();
  await expect(customer.getByTestId("msg-assistant").first()).toBeVisible();

  const say = async (text: string) => {
    const before = await customer.getByTestId("msg-assistant").count();
    await customer.getByTestId("chat-input").fill(text);
    await customer.getByTestId("chat-send").click();
    await expect(customer.getByTestId("msg-assistant")).toHaveCount(before + 1);
    return (await customer.getByTestId("msg-assistant").last().textContent()) ?? "";
  };

  expect(await say("வணக்கம், நாளைக்கு ஹேர் கட் பண்ணணும்.")).toContain("எந்த நேரத்தில்");
  expect(await say("மாலை 5 மணிக்கு.")).toBe("சரி. உங்கள் பெயர் மற்றும் மொபைல் எண்ணைச் சொல்லுங்கள்.");
  await say("என் பெயர் அருண்.");
  const summary = await say("9876543210");
  expect(summary).toContain("ஹேர் கட்");
  expect(summary).toContain("+919876543210");
  const submitted = await say("சரி");
  expect(submitted).toContain("முன்பதிவு கோரிக்கை பெறப்பட்டது");
  await expect(customer.getByTestId("request-card")).toBeVisible();
  await expect(customer.getByTestId("chat-log")).not.toContainText("உறுதிப்படுத்தப்பட்டது");

  const db = new pg.Client({ connectionString: need("E2E_DB_URL") });
  await db.connect();
  try {
    const pending = await db.query(
      `select a.id, a.status from public.appointments a join public.customers c on c.id = a.customer_id
       where a.salon_id = $1 and c.phone_e164 = '+919876543210'`, [fx.salonId]);
    expect(pending.rows).toHaveLength(1);
    expect(pending.rows[0].status).toBe("PENDING_APPROVAL");
    const appointmentId = pending.rows[0].id as string;

    // ---------------------------------------------------------------- receptionist
    const staff = await (await browser.newContext({ locale: "en-IN" })).newPage();
    await login(staff, fx.receptionist.email, fx.receptionist.password);
    await staff.goto("/app/approvals");
    const row = staff.getByTestId("request-row").filter({ hasText: "அருண்" });
    await expect(row).toBeVisible();
    await row.click();
    await expect(staff.getByTestId("request-detail")).toContainText("Haircut");
    await staff.getByTestId("approve").click();
    await staff.getByRole("button", { name: "Approve and notify customer" }).click();
    await expect(staff.getByTestId("request-row").filter({ hasText: "அருண்" })).toHaveCount(0);

    const approved = await db.query("select status, staff_id from public.appointments where id = $1", [appointmentId]);
    expect(approved.rows[0].status).toBe("APPROVED");
    expect(approved.rows[0].staff_id).not.toBeNull();
    const log = await db.query("select action from public.approval_logs where appointment_id = $1", [appointmentId]);
    expect(log.rows.map((r) => r.action)).toContain("APPROVE");

    // ---------------------------------------------------------------- customer is notified
    // The dashboard kicks the dispatcher; the web chat polls every 5 s.
    await expect(customer.getByTestId("msg-staff").filter({ hasText: "உறுதிப்படுத்தப்பட்டது" })).toBeVisible({ timeout: 30_000 });
    const n = await db.query(
      "select status from public.notifications where appointment_id = $1 and event = 'APPROVED' and channel = 'WEB'", [appointmentId]);
    expect(n.rows).toEqual([{ status: "SENT" }]);
  } finally {
    await db.end();
  }
});

test("signed-out visitors are sent to sign in", async ({ page }) => {
  await page.goto("/app/approvals");
  await expect(page).toHaveURL(/\/login/);
});

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await page.waitForURL(/\/app/);
}
