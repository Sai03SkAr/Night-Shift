import { describe, expect, it } from "vitest";
import { createSonar } from "../src/lib/sonar.ts";

type Reply = { status: number; body?: unknown } | "network";

function server(routes: Record<string, Reply[]>) {
  const urls: string[] = [];
  const sleeps: number[] = [];
  const fetcher = ((input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const key = Object.keys(routes).find((path) => url.includes(path));
    const queue = key === undefined ? undefined : routes[key];
    const reply = queue === undefined ? { status: 404 } : (queue.length > 1 ? queue.shift() : queue[0]) ?? { status: 404 };
    if (reply === "network") return Promise.reject(new Error("connection reset"));
    return Promise.resolve(new Response(JSON.stringify(reply.body ?? {}), { status: reply.status }));
  }) as typeof fetch;
  const sonar = createSonar("https://sonar.example/", {
    fetch: fetcher,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  return { sonar, urls, sleeps };
}

const LIST = "/api/project_pull_requests/list";
const STATUS = "/api/qualitygates/project_status";

describe("analysedCommit", () => {
  it("returns the commit of the entry whose key is the pull request number", async () => {
    const { sonar, urls } = server({
      [LIST]: [{ status: 200, body: { pullRequests: [{ key: "11", commit: { sha: "aaa" } }, { key: "12", commit: { sha: "bbb" } }] } }],
    });
    expect(await sonar.analysedCommit("shop", 12)).toBe("bbb");
    expect(urls[0]).toBe("https://sonar.example/api/project_pull_requests/list?project=shop");
  });

  it("returns null when the pull request is not listed, has no commit, or the project is unknown", async () => {
    const listed = server({ [LIST]: [{ status: 200, body: { pullRequests: [{ key: "11", commit: { sha: "aaa" } }, { key: "13" }] } }] });
    expect(await listed.sonar.analysedCommit("shop", 12)).toBeNull();
    expect(await listed.sonar.analysedCommit("shop", 13)).toBeNull();
    expect(await server({ [LIST]: [{ status: 404 }] }).sonar.analysedCommit("shop", 12)).toBeNull();
  });

  it("retries a server error and then succeeds", async () => {
    const { sonar, urls, sleeps } = server({
      [LIST]: [{ status: 503 }, "network", { status: 200, body: { pullRequests: [{ key: "5", commit: { sha: "ccc" } }] } }],
    });
    expect(await sonar.analysedCommit("shop", 5)).toBe("ccc");
    expect(urls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
  });

  it("gives up after three retries and says not yet", async () => {
    const { sonar, urls } = server({ [LIST]: [{ status: 500 }] });
    expect(await sonar.analysedCommit("shop", 5)).toBeNull();
    expect(urls).toHaveLength(4);
  });

  it("does not retry a 404", async () => {
    const { sonar, urls } = server({ [LIST]: [{ status: 404 }] });
    expect(await sonar.analysedCommit("shop", 5)).toBeNull();
    expect(urls).toHaveLength(1);
  });

  it("counts a body that is not JSON as not yet after retrying", async () => {
    const urls: string[] = [];
    const sonar = createSonar("https://sonar.example", {
      fetch: ((input: string | URL | Request) => {
        urls.push(String(input));
        return Promise.resolve(new Response("<html>", { status: 200 }));
      }) as typeof fetch,
      sleep: () => Promise.resolve(),
    });
    expect(await sonar.analysedCommit("shop", 5)).toBeNull();
    expect(urls).toHaveLength(4);
  });
});

describe("gate", () => {
  it("reads an OK status", async () => {
    const { sonar, urls } = server({ [STATUS]: [{ status: 200, body: { projectStatus: { status: "OK", conditions: [{ metricKey: "new_violations", status: "OK", actualValue: "0", errorThreshold: "0" }] } } }] });
    expect(await sonar.gate("shop", 7)).toEqual({ status: "OK", conditions: [] });
    expect(urls[0]).toBe("https://sonar.example/api/qualitygates/project_status?projectKey=shop&pullRequest=7");
  });

  it("lists the failing conditions of an ERROR status", async () => {
    const { sonar } = server({
      [STATUS]: [{ status: 200, body: { projectStatus: { status: "ERROR", conditions: [
        { metricKey: "new_coverage", status: "ERROR", actualValue: "61.5", errorThreshold: "80" },
        { metricKey: "new_violations", status: "OK", actualValue: "0", errorThreshold: "0" },
        { metricKey: "new_duplicated_lines_density", status: "ERROR" },
      ] } } }],
    });
    const gate = await sonar.gate("shop", 7);
    expect(gate.status).toBe("ERROR");
    expect(gate.conditions).toEqual(["new_coverage: 61.5, threshold 80", "new_duplicated_lines_density: no value, threshold unknown"]);
  });

  it("reports NONE for a status of NONE, an odd status, and a missing pull request", async () => {
    expect((await server({ [STATUS]: [{ status: 200, body: { projectStatus: { status: "NONE" } } }] }).sonar.gate("shop", 7)).status).toBe("NONE");
    expect((await server({ [STATUS]: [{ status: 200, body: { projectStatus: { status: "WARN" } } }] }).sonar.gate("shop", 7)).status).toBe("NONE");
    expect(await server({ [STATUS]: [{ status: 404 }] }).sonar.gate("shop", 7)).toEqual({ status: "NONE", conditions: [] });
  });
});

describe("issues", () => {
  it("joins issues and unreviewed hotspots and drops the project key from file paths", async () => {
    const { sonar, urls } = server({
      "/api/issues/search": [{ status: 200, body: { issues: [
        { rule: "typescript:S1854", severity: "MAJOR", message: "Remove this useless assignment", component: "shop:src/cart.ts", line: 42 },
        { rule: "typescript:S3776", message: "Too complex", component: "shop:src/pricing.ts" },
      ] } }],
      "/api/hotspots/search": [{ status: 200, body: { hotspots: [
        { ruleKey: "typescript:S5122", vulnerabilityProbability: "MEDIUM", message: "Make sure CORS is safe", component: "shop:src/app.ts", line: 9 },
      ] } }],
    });
    expect(await sonar.issues("shop", 7)).toEqual([
      { rule: "typescript:S1854", severity: "MAJOR", message: "Remove this useless assignment", file: "src/cart.ts", line: 42 },
      { rule: "typescript:S3776", severity: "UNKNOWN", message: "Too complex", file: "src/pricing.ts", line: null },
      { rule: "typescript:S5122", severity: "MEDIUM", message: "Make sure CORS is safe", file: "src/app.ts", line: 9 },
    ]);
    expect(urls[0]).toBe("https://sonar.example/api/issues/search?componentKeys=shop&pullRequest=7&resolved=false&ps=100");
    expect(urls[1]).toBe("https://sonar.example/api/hotspots/search?projectKey=shop&pullRequest=7&status=TO_REVIEW");
  });

  it("returns an empty list when nothing is found yet", async () => {
    expect(await server({}).sonar.issues("shop", 7)).toEqual([]);
  });

  it("encodes the project key", async () => {
    const { sonar, urls } = server({});
    await sonar.gate("my org_shop", 1);
    expect(urls[0]).toContain("projectKey=my%20org_shop");
  });
});
