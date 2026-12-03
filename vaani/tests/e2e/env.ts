import fs from "node:fs";
import path from "node:path";

export function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required for end-to-end tests (see docs/deployment/README.md#end-to-end-tests)`);
  return v;
}

export const FIXTURE_PATH = path.join(import.meta.dirname, ".fixture.json");
export interface Fixture {
  slug: string; salonId: string; haircutId: string;
  receptionist: { email: string; password: string };
}
export const readFixture = (): Fixture => JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
