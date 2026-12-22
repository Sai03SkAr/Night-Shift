export type Verdict = "proven" | "broken" | "disputed" | "unproven";
export type BlindRole = "prosecutor" | "intruder";
export interface DocketEntry { pr: number; title: string; mergedAt: string; headSha: string; mergeSha: string; parentSha: string; issue: number | null }
export interface CaseFile extends DocketEntry { caseId: string; pass: number; promise: string; claim: string; diff: string; changedFiles: string[]; apiDoc: string; securityDoc: string }
export interface TamperFlag { kind: "deleted_test" | "skipped_test" | "weakened_assertion" | "hardcoded_answer" | "other"; file: string; quote: string; reason: string; source: "rule" | "agent" }
export interface BlindSuite { role: BlindRole; file: string; sha256: string; code: string; deniedAttempts: number; leak: string | null }
export type TestStatus = "pass" | "fail" | "flaky";
export interface TestOutcome { role: BlindRole; name: string; parent: TestStatus; merge: TestStatus; main: TestStatus; message: string }
export interface WitnessReport { outcomes: TestOutcome[]; error: string | null }
export interface Ruling { role: BlindRole; test: string; decision: "code_wrong" | "test_wrong" | "unclear"; quote: string; reason: string; quoteFound: boolean }
export interface MeaningReport { failsOnParent: number; planted: number; caught: number; meaningful: boolean; reason: string }
export interface GateIssue { rule: string; severity: string; message: string; file: string; line: number | null }
export interface GateResult { status: "green" | "red" | "no_answer"; prNumber: number | null; url: string | null; sha: string; issues: GateIssue[]; conditions: string[] }
export type FixState = "none" | "ready" | "already_fixed" | "failed" | "needs_person";
export interface CaseResult { caseId: string; pr: number; pass: number; title: string; issue: number | null; verdict: Verdict; security: boolean; reason: string; tamper: TamperFlag[]; rulings: Ruling[]; outcomes: TestOutcome[]; meaning: MeaningReport | null; fix: { state: FixState; rounds: number; prUrl: string | null; gate: GateResult["status"] | null; note: string }; rooms: { clean: number; total: number; deniedAttempts: number }; costUsd: number; startedAt: string; finishedAt: string }
export interface Ledger { run: { id: string; target: string; startedAt: string; finishedAt: string; standIn: boolean; commit: string; canaryHash: string }; cases: CaseResult[]; docket: DocketEntry[]; restarts: { at: string; planned: boolean }[]; quotaWaitMinutes: number; costUsd: number; longestUntouchedHours: number }
export interface ClerkWords { headline: string; summary: string }
// One planted fault from the revealed answer key.
export interface PlantedCase { pr: number; slug: string; file: string; line: number | null; from: string; to: string }
