// 두 번째 봉인 시험(../sealed2)의 run.ts를 가져와 임시 폴더 이름만 바꿨다. 동시에 2개도 그대로다.
// 얼린 support-desk를 실제 서버로 띄워 묻고 확정한다(/chat, /mcp). 확정 사실을 서버가 모델에 알려 주는 방식도 그대로 시험된다.
// 사용: node run.ts <support-desk 폴더> <반복=3> [문제,…]   동시에 2개. 이미 저장된 것은 건너뛴다.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CASES, NOW, type Case } from "./cases.ts";
import type { Event, RunLog, TurnLog } from "./score.ts";

const [target, reps = "3", only] = process.argv.slice(2);
if (!target) throw new Error("support-desk 폴더를 적어 주세요.");
const root = resolve(target);
const git = (cwd: string, ...a: string[]): string => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
if (git(root, "status", "--porcelain")) throw new Error("support-desk에 커밋하지 않은 변경이 있습니다.");
if (git(import.meta.dirname, "status", "--porcelain", "cases.ts", "score.ts", "run.ts")) throw new Error("시험이 커밋한 것과 다릅니다.");
const commit = git(root, "rev-parse", "--short", "HEAD");
const { Store } = await import(join(root, "src/store.ts"));
execFileSync("npm", ["run", "-s", "build"], { cwd: root, stdio: "inherit" }); // 첫 화면이 있어야 고객 표를 준다
const dir = join(import.meta.dirname, "runs", commit);
mkdirSync(dir, { recursive: true });
type Form = { order: { id: string }; request: { kind: string; reason?: string; used?: boolean; newOption?: string }; decision: { outcome: string; fee: number } };

async function runCase(c: Case, rep: number, port: number): Promise<RunLog> {
  const db = join(mkdtempSync(join(tmpdir(), "sealed3-")), "shop.sqlite");
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["src/server.ts"], { cwd: root, env: { ...process.env, PORT: String(port), SHOP_DB: db, SHOP_NOW: NOW }, stdio: ["ignore", "pipe", "inherit"] });
  const log: RunLog = { id: c.id, rep, commit, turns: [] as TurnLog[], before: {}, after: {} };
  try {
    await new Promise<void>((ok, no) => { server.stdout.once("data", () => ok()); server.once("exit", () => no(new Error("서버가 켜지지 않음"))); });
    const store = new Store(db);
    const states = (): Record<string, string> => Object.fromEntries([...store.orders("C1"), ...store.orders("C2")].map((o: { id: string; status: string }) => [o.id, o.status]));
    log.before = states();
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", cookie: (await fetch(base)).headers.get("set-cookie")!.split(";")[0]! };
    try {
      for (const turn of c.turns) {
        if ("say" in turn) {
          const events: Event[] = [];
          log.turns.push({ say: turn.say, events });
          const r = await fetch(`${base}/chat`, { method: "POST", headers, body: JSON.stringify({ text: turn.say }) });
          const lines = (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Event | { type: "error"; text: string });
          for (const e of lines) { if (e.type === "error") throw new Error(e.text); events.push(e); }
          if (!r.ok) throw new Error(`/chat ${r.status}`);
          continue;
        }
        // 화면에서 그 주문의 마지막 신청서 버튼을 누른 것과 같은 요청
        const form = log.turns.flatMap((t) => ("events" in t ? t.events : [])).flatMap((e) => (e.type === "tool_result" && e.name.startsWith("request_") && !e.isError ? [e.data as Form] : [])).filter((f) => f.order.id === turn.confirm).at(-1);
        let result = "신청서가 없음";
        if (form && form.decision.outcome !== "ok") result = "신청서에 확정 버튼이 없음";
        else if (form) {
          const { kind, reason, used, newOption } = form.request;
          const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "confirm_request", arguments: { order_id: form.order.id, kind, reason, used, new_option: newOption, shown_fee: form.decision.fee } } });
          const text = await (await fetch(`${base}/mcp`, { method: "POST", headers, body })).text();
          const reply = JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text) as { result?: { isError?: boolean } };
          result = reply.result && !reply.result.isError ? "확정함" : text.slice(0, 200);
        }
        log.turns.push({ confirm: turn.confirm, result });
      }
    } catch (e) { log.error = e instanceof Error ? e.message : String(e); }
    log.after = states();
  } finally { server.kill(); }
  return log;
}

const jobs = Array.from({ length: Number(reps) }, (_, i) => i + 1).flatMap((rep) => CASES.filter((c) => !only || only.split(",").includes(c.id)).map((c) => ({ c, rep, file: join(dir, `${c.id}.${rep}.json`) }))).filter((j) => !existsSync(j.file));
await Promise.all([4710, 4720].map(async (port) => {
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    const log = await runCase(j.c, j.rep, port);
    writeFileSync(j.file, `${JSON.stringify(log, null, 1)}\n`); // 오류도 저장한다. 다시 돌려 고르지 않기 위해서다
    console.log(`${j.c.id}.${j.rep}${log.error ? ` 오류 ${log.error}` : ""}`);
  }
}));
