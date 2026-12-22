import type { ModelProvider } from "@future-agi/omega-core";
import type { GitHub } from "./lib/github.ts";
import type { Logger } from "./lib/log.ts";
import type { RunPaths } from "./lib/paths.ts";
import type { Sonar } from "./lib/sonar.ts";
import type { Target } from "./lib/target.ts";
import type { TirionJob, TirionResult } from "./lib/tirion.ts";

// Everything a role needs from the outside world. Tests may replace any field with a fake.
export interface NightContext {
  paths: RunPaths;
  log: Logger;
  env: NodeJS.ProcessEnv;
  target: Target;
  github: GitHub;
  sonar: Sonar;
  tirion: (job: TirionJob) => Promise<TirionResult>;
  model: ModelProvider;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  // Total milliseconds this process has spent waiting for the provider's quota; absent means none.
  quotaWaitedMs?: () => number;
}
