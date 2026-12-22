import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// src/lib/tirion.ts keeps the first job's OMEGA_HOME for the whole process, and Omega writes its key there at any time,
// even after a test's own folder is gone. One folder for the whole run, made before the workers start (they inherit
// the variable) and removed by the main process after they have all ended.
export default function setup(): () => void {
  const home = mkdtempSync(join(tmpdir(), "omega-home-"));
  process.env["OMEGA_HOME"] = home;
  return () => rmSync(home, { recursive: true, force: true });
}
