import type { GateIssue } from "../types.ts";
import { asText, isRecord } from "./model-json.ts";

export interface Sonar {
  analysedCommit(key: string, pr: number): Promise<string | null>;
  gate(key: string, pr: number): Promise<{ status: "OK" | "ERROR" | "NONE"; conditions: string[] }>;
  issues(key: string, pr: number): Promise<GateIssue[]>;
}

export interface SonarOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const REQUEST_LIMIT_MS = 20_000;
const RETRIES = 3;

type Attempt = { retry: true } | { retry: false; value: unknown };

function asList(value: unknown, key: string): unknown[] {
  if (!isRecord(value)) return [];
  const list = value[key];
  return Array.isArray(list) ? (list as unknown[]) : [];
}

function lineOf(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function withoutKey(component: string, key: string): string {
  return component.startsWith(`${key}:`) ? component.slice(key.length + 1) : component;
}

function conditionText(condition: unknown): string | null {
  if (!isRecord(condition) || condition["status"] !== "ERROR") return null;
  const actual = condition["actualValue"];
  const threshold = condition["errorThreshold"];
  return `${asText(condition["metricKey"])}: ${typeof actual === "string" ? actual : "no value"}, threshold ${typeof threshold === "string" ? threshold : "unknown"}`;
}

function toIssue(raw: unknown, key: string): GateIssue | null {
  if (!isRecord(raw)) return null;
  return {
    rule: asText(raw["rule"]),
    severity: asText(raw["severity"]) || "UNKNOWN",
    message: asText(raw["message"]),
    file: withoutKey(asText(raw["component"]), key),
    line: lineOf(raw["line"]),
  };
}

function toHotspot(raw: unknown, key: string): GateIssue | null {
  if (!isRecord(raw)) return null;
  return {
    rule: asText(raw["ruleKey"]),
    severity: asText(raw["vulnerabilityProbability"]) || "HOTSPOT",
    message: asText(raw["message"]),
    file: withoutKey(asText(raw["component"]), key),
    line: lineOf(raw["line"]),
  };
}

function present<T>(item: T | null): item is T {
  return item !== null;
}

export function createSonar(baseUrl: string, options: SonarOptions = {}): Sonar {
  let base = baseUrl;
  while (base.endsWith("/")) base = base.slice(0, -1);
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function once(url: string): Promise<Attempt> {
    try {
      const response = await doFetch(url, { signal: AbortSignal.timeout(REQUEST_LIMIT_MS), headers: { accept: "application/json" } });
      if (response.status >= 500) return { retry: true };
      if (!response.ok) return { retry: false, value: null };
      return { retry: false, value: (await response.json()) as unknown };
    } catch {
      return { retry: true };
    }
  }

  // null means "not yet": a 404, or a server that kept failing.
  async function getJson(path: string): Promise<unknown> {
    for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
      if (attempt > 0) await sleep(attempt * 1000);
      const outcome = await once(`${base}${path}`);
      if (!outcome.retry) return outcome.value;
    }
    return null;
  }

  const q = encodeURIComponent;
  return {
    async analysedCommit(key, pr) {
      const data = await getJson(`/api/project_pull_requests/list?project=${q(key)}`);
      const entry = asList(data, "pullRequests").find((item) => isRecord(item) && String(item["key"]) === String(pr));
      if (!isRecord(entry) || !isRecord(entry["commit"])) return null;
      const sha = asText(entry["commit"]["sha"]);
      return sha === "" ? null : sha;
    },
    async gate(key, pr) {
      const data = await getJson(`/api/qualitygates/project_status?projectKey=${q(key)}&pullRequest=${pr}`);
      const status = isRecord(data) && isRecord(data["projectStatus"]) ? data["projectStatus"] : null;
      if (status === null) return { status: "NONE", conditions: [] };
      const state = status["status"] === "OK" || status["status"] === "ERROR" ? status["status"] : "NONE";
      return { status: state, conditions: asList(status, "conditions").map(conditionText).filter(present) };
    },
    async issues(key, pr) {
      const found = await getJson(`/api/issues/search?componentKeys=${q(key)}&pullRequest=${pr}&resolved=false&ps=100`);
      const hotspots = await getJson(`/api/hotspots/search?projectKey=${q(key)}&pullRequest=${pr}&status=TO_REVIEW`);
      return [
        ...asList(found, "issues").map((raw) => toIssue(raw, key)).filter(present),
        ...asList(hotspots, "hotspots").map((raw) => toHotspot(raw, key)).filter(present),
      ];
    },
  };
}
