import { execFileSync } from "node:child_process";
import path from "node:path";

// Rebuilds the test database from migrations before the DB suite runs.
export default function setup() {
  execFileSync(path.resolve(import.meta.dirname, "../../supabase/tests/reset-db.sh"), { stdio: "inherit" });
}
