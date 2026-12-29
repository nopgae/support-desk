// 상담 모델을 시험 문제로 돌려 대화를 그대로 저장한다. 채점은 하지 않는다(score.ts).
//   npm run eval:run -- <이름> [반복 횟수=2] [문제 번호,…]
// 이미 저장된 것은 건너뛰므로 중간에 멈춰도 이어서 돌릴 수 있다.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, EVAL_NOW, type Case } from "./cases.ts";
import { Conversation, type AgentEvent } from "../src/agent.ts";
import type { RequestResult } from "../src/mcp.ts";
import { SearchProcess } from "../src/search-process.ts";
import type { OrderStatus } from "../src/policy.ts";
import { DEMO_CUSTOMER, Store } from "../src/store.ts";

export type TurnLog = { say: string; events: AgentEvent[]; ms?: number } | { confirm: string };
export type RunLog = {
  id: string; rep: number; label: string; commit: string; model: string; tools: string[]; at: string; ms: number;
  turns: TurnLog[]; before: Record<string, OrderStatus>; after: Record<string, OrderStatus>; error?: string;
};

/** 실행 묶음: 고치기 전, 1차, 2차, 검토를 받고 고친 3차(v1), 문서 검색과 날짜 계산을 붙인 v2 */
export const STAGES = ["before", "after", "final", "fixed", "v2"] as const;
export const RUNS = fileURLToPath(new URL("runs/", import.meta.url));
const LEDGER = join(RUNS, "ledger.txt"); // 모델 실행을 시작할 때마다 한 줄
const LIMIT = 500; // 실수로 사용량을 많이 쓰지 않게. 상담 대화만 센다. 채점(judge) 줄은 따로
const PARALLEL = 2;

const statuses = (store: Store): Record<string, OrderStatus> => Object.fromEntries([...store.orders("C1"), ...store.orders("C2")].map((o) => [o.id, o.status]));

async function runCase(c: Case, rep: number, label: string, commit: string): Promise<RunLog> {
  const db = join(mkdtempSync(join(tmpdir(), "desk-eval-")), "shop.sqlite");
  const store = new Store(db);
  store.seed();
  const started = Date.now();
  const log: RunLog = { id: c.id, rep, label, commit, model: "", tools: [], at: new Date().toISOString(), ms: 0, turns: [], before: statuses(store), after: {} };
  const chat = new Conversation(db);
  try {
    for (const turn of c.turns) {
      if ("say" in turn) {
        const events: AgentEvent[] = [];
        const entry = { say: turn.say, events, ms: 0 };
        log.turns.push(entry);
        const asked = Date.now();
        await chat.send(turn.say, (e) => events.push(e));
        entry.ms = Date.now() - asked;
      } else {
        log.turns.push({ confirm: pressConfirm(store, log.turns) });
      }
    }
  } catch (e) {
    log.error = e instanceof Error ? e.message : String(e);
  }
  chat.close();
  return { ...log, model: chat.model, tools: chat.tools, ms: Date.now() - started, after: statuses(store) };
}

/** 고객 역할: 화면에 마지막으로 뜬 신청서의 확정 버튼을 누른다. 실제 화면과 같은 store.confirm을 쓴다. */
function pressConfirm(store: Store, turns: TurnLog[]): string {
  const last = turns.flatMap((t) => ("events" in t ? t.events : [])).filter((e) => e.type === "tool_result" && e.name.startsWith("request_") && !e.isError).at(-1);
  if (last?.type !== "tool_result") return "누를 신청서가 없음";
  const { order, request, decision } = last.data as RequestResult;
  if (decision.outcome !== "ok") return "신청서에 확정 버튼이 없음";
  const result = store.confirm(DEMO_CUSTOMER, order.id, request, decision.fee);
  return result.ok ? "확정함" : result.message;
}

if (import.meta.main) {
  process.env.SHOP_NOW = EVAL_NOW;
  const [label, reps = "2", only] = process.argv.slice(2);
  if (!label) throw new Error("이름을 적어 주세요. 예: npm run eval:run -- before");
  const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8" }).trim();
  if (git("status", "--porcelain", "src", "prompts", "data", "rag", "eval/cases.ts")) throw new Error("커밋하지 않은 변경이 있습니다. 어떤 코드로 돌렸는지 남도록 먼저 커밋하세요.");
  const commit = git("rev-parse", "--short", "HEAD");
  mkdirSync(join(RUNS, label), { recursive: true });
  const picked = only?.split(",");
  const jobs = Array.from({ length: Number(reps) }, (_, i) => i + 1)
    .flatMap((rep) => CASES.filter((c) => !picked || picked.includes(c.id)).map((c) => ({ c, rep, file: join(RUNS, label, `${c.id}.${rep}.json`) })))
    .filter((job) => !existsSync(job.file));
  const used = existsSync(LEDGER) ? readFileSync(LEDGER, "utf8").trim().split("\n").filter((l) => !l.includes(" judge ")).length : 0;
  if (used + jobs.length > LIMIT) throw new Error(`실행 한도 ${LIMIT}번을 넘습니다(지금까지 ${used}번, 이번 ${jobs.length}번).`);
  const search = new SearchProcess();
  process.env.SEARCH_SOCKET = await search.listen();
  let failed = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      appendFileSync(LEDGER, `${new Date().toISOString()} ${label} ${job.c.id}.${job.rep}\n`);
      const log = await runCase(job.c, job.rep, label, commit);
      // 모델이 아예 답하지 못한 실행은 저장하지 않는다. 다시 돌리면 채워진다
      if (log.error) { failed++; console.log(`${job.c.id}.${job.rep} 실행 실패: ${log.error}`); continue; }
      writeFileSync(job.file, `${JSON.stringify(log, null, 1)}\n`);
    }
  }));
  search.stop();
  console.log(failed ? `${failed}개가 실행되지 않았습니다. 같은 명령을 다시 돌리세요.` : "끝");
}
