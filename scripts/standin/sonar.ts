// A stand-in for SonarQube's public API: it answers the calls src/lib/sonar.ts makes.
// A pull request counts as analysed when its branch in the bare remote has a commit, and the gate is always green.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { join } from "node:path";

export interface StandInSonar { url: string; close(): Promise<void> }

interface StoredPr { number: number; headRefName: string }

function branchHead(remote: string, branch: string): string {
  try {
    return execFileSync("git", ["--git-dir", remote, "rev-parse", `refs/heads/${branch}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function openPrs(stateDir: string): StoredPr[] {
  const file = join(stateDir, "prs.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as StoredPr[]) : [];
}

function answer(path: string, stateDir: string, remote: string): unknown {
  if (path === "/api/project_pull_requests/list") {
    return { pullRequests: openPrs(stateDir).map((pr) => ({ key: String(pr.number), commit: { sha: branchHead(remote, pr.headRefName) } })) };
  }
  if (path === "/api/qualitygates/project_status") return { projectStatus: { status: "OK", conditions: [] } };
  if (path === "/api/issues/search") return { issues: [] };
  if (path === "/api/hotspots/search") return { hotspots: [] };
  return null;
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? `http://127.0.0.1:${address.port}` : "");
    });
  });
}

export async function startStandInSonar(stateDir: string, remote: string): Promise<StandInSonar> {
  const server = createServer((request, response) => {
    const body = answer(new URL(request.url ?? "/", "http://sonar.test").pathname, stateDir, remote);
    response.writeHead(body === null ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(body ?? {}));
  });
  const url = await listen(server);
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
