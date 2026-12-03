import fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";
import { FIXTURE_PATH, need, type Fixture } from "./env";

/**
 * Creates a fresh salon through the real onboarding path:
 * invite (inserted as platform admin would) -> owner signs up -> onboard_salon RPC -> catalogue via RLS.
 */
export default async function globalSetup() {
  const url = need("E2E_SUPABASE_URL");
  const anonKey = need("E2E_ANON_KEY");
  const admin = createClient(url, need("E2E_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const run = Date.now().toString(36);
  const password = randomBytes(12).toString("base64url");

  const mkUser = async (role: string) => {
    const email = `${role}-${run}@e2e.vaani.test`;
    const { error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    return email;
  };
  const ownerEmail = await mkUser("owner");
  const receptionistEmail = await mkUser("reception");

  const code = randomBytes(24).toString("hex");
  const db = new pg.Client({ connectionString: need("E2E_DB_URL") });
  await db.connect();
  await db.query("insert into public.salon_invites (code_hash, note) values ($1, 'e2e')", [createHash("sha256").update(code).digest("hex")]);
  await db.end();

  const owner = createClient(url, anonKey, { auth: { persistSession: false } });
  const signIn = await owner.auth.signInWithPassword({ email: ownerEmail, password });
  if (signIn.error) throw signIn.error;

  const slug = `e2e-${run}`;
  const ok = <T>(r: { data: T; error: unknown }) => { if (r.error) throw r.error; return r.data; };
  const salonId = ok(await owner.rpc("onboard_salon", { p_code: code, p_salon_name: "E2E Glow Studio", p_slug: slug, p_timezone: "Asia/Kolkata", p_owner_name: "Owner" })) as string;
  // Open every day so "tomorrow 5 pm" is always bookable whatever weekday CI runs on.
  ok(await owner.from("salon_working_hours").delete().eq("salon_id", salonId));
  ok(await owner.from("salon_working_hours").insert([0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ salon_id: salonId, weekday, opens_at: "09:00", closes_at: "20:00" }))));
  const haircut = ok(await owner.from("services").insert({ salon_id: salonId, name_en: "Haircut", name_ta: "ஹேர் கட்", price: 300, duration_minutes: 30, aliases: ["cutting", "mudi vettu"] }).select("id").single()) as { id: string };
  ok(await owner.from("staff").insert({ salon_id: salonId, display_name: "Kavya" }));
  ok(await owner.rpc("add_salon_member", { p_salon: salonId, p_email: receptionistEmail, p_role: "receptionist" }));

  const fixture: Fixture = { slug, salonId, haircutId: haircut.id, receptionist: { email: receptionistEmail, password } };
  fs.writeFileSync(FIXTURE_PATH, JSON.stringify(fixture));
}
