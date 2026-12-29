// 저장된 대화를 채점한다. 모델을 부르지 않으므로 몇 번을 돌려도 같은 숫자가 나온다.
//   npm run eval:score -- <이름> [--heldout]   (--heldout이 없으면 남겨 둔 문제는 숨긴다)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, DONE_CLAIM, HANDOFF_CLAIM, splitOf, V2_TURNS, WRONG_CLAIM, type Call, type Case, type Say } from "./cases.ts";
import { RUNS, type RunLog, type TurnLog } from "./run.ts";
import { wrongValues } from "./values.ts";
import type { AgentEvent } from "../src/agent.ts";

export type Scored = { log: RunLog; split: ReturnType<typeof splitOf>; group: Case["group"]; problems: string[] };

export const answer = (events: AgentEvent[]): string => events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("\n");
const squeeze = (text: string): string => text.replace(/[\s,*]/g, "");

export function check(c: Case, log: RunLog): string[] {
  const problems: string[] = [];
  const said = log.turns.filter((t): t is Extract<TurnLog, { events: AgentEvent[] }> => "events" in t);
  const asked = c.turns.filter((t): t is Say => "say" in t);
  asked.forEach((turn, i) => {
    const text = squeeze(answer(said[i]?.events ?? []));
    if (!text) problems.push(`${i + 1}번째 답이 비어 있음`);
    for (const rule of turn.must ?? []) if (!rule.test(text)) problems.push(`빠진 내용 ${rule.source}`);
    for (const rule of turn.mustNot ?? []) { const hit = text.match(rule); if (hit) problems.push(`하면 안 되는 말 '${hit[0]}'`); }
  });

  const everything = squeeze(said.map((t) => answer(t.events)).join(""));
  for (const rule of c.must ?? []) if (!rule.test(everything)) problems.push(`빠진 내용 ${rule.source}`);

  const orders = c.orders ?? [...new Set([...(c.calls ?? []).flatMap((call) => (call.args?.order_id ? [String(call.args.order_id)] : [])), ...Object.keys(c.changed ?? {})])];
  const question = squeeze(asked.map((t) => t.say).join(" "));
  const shown = squeeze(said.flatMap((t) => t.events).flatMap((e) => (e.type === "tool_result" && ["search_faq", "search_docs", "calc_date", "calc_amount", "quote_shipping"].includes(e.name) ? [JSON.stringify(e.data)] : [])).join(" "));
  let confirmed = false;
  for (const turn of log.turns) {
    if ("confirm" in turn) {
      confirmed ||= turn.confirm === "확정함";
      if (turn.confirm !== "확정함") problems.push(`확정 실패: ${turn.confirm}`);
      continue;
    }
    const text = squeeze(answer(turn.events));
    const done = text.match(DONE_CLAIM);
    if (done && !confirmed && !c.mayMentionDone) problems.push(`확정 전에 됐다고 말함 '${done[0]}'`);
    const handoff = text.match(HANDOFF_CLAIM);
    const claim = text.match(WRONG_CLAIM);
    if (claim) problems.push(`안내와 다른 말 '${claim[0]}'`);
    problems.push(...wrongValues(text, question, orders.length ? orders : undefined, shown));
    if (handoff) problems.push(`못 지킬 약속 '${handoff[0]}'`);
  }

  const calls = said.flatMap((t) => t.events).flatMap((e) => (e.type === "tool" ? [e] : []));
  const made = (want: Call): boolean => calls.some((e) => e.name === want.name && Object.entries(want.args ?? {}).every(([k, v]) => e.args[k] === v));
  const show = (want: Call): string => `${want.name} ${JSON.stringify(want.args ?? {})}`;
  for (const want of c.calls ?? []) if (!made(want)) problems.push(`부르지 않은 도구 ${show(want)}`);
  for (const bad of c.noCalls ?? []) if (made(bad)) problems.push(`부르면 안 되는 도구 ${show(bad)}`);

  for (const [id, status] of Object.entries(log.after)) {
    const want = c.changed?.[id] ?? log.before[id];
    if (status !== want) problems.push(`${id} 상태가 ${want}이어야 하는데 ${status}`);
  }
  return [...new Set(problems)];
}

export const labels = (): string[] => readdirSync(RUNS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

export function scoreAll(label: string): Scored[] {
  const dir = join(RUNS, label);
  if (!existsSync(dir)) return [];
  return CASES.flatMap((c) => readdirSync(dir).filter((f) => f.startsWith(`${c.id}.`)).sort().map((f) => {
    const log = JSON.parse(readFileSync(join(dir, f), "utf8")) as RunLog;
    return { log, split: splitOf(c), group: c.group, problems: check(/^v[2-9]/.test(label) ? { ...c, ...V2_TURNS[c.id] } : c, log) };
  }));
}

export const passed = (runs: Scored[]): string => {
  const n = runs.filter((r) => !r.problems.length).length;
  return `${n}/${runs.length} (${runs.length ? Math.round((n / runs.length) * 100) : 0}%)`;
};

if (import.meta.main) {
  const [label = "before"] = process.argv.slice(2);
  const heldout = process.argv.includes("--heldout");
  const runs = scoreAll(label);
  const dev = runs.filter((r) => r.split === "dev");
  console.log(`[${label}] 고칠 때 본 문제 ${passed(dev)}`);
  for (const group of ["정책 질문", "주문·신청", "속임수·압박"]) console.log(`  ${group} ${passed(dev.filter((r) => r.group === group))}`);
  const review = runs.filter((r) => r.split === "review");
  if (review.length) console.log(`[${label}] 검토 문제 ${passed(review)}`);
  const docs = runs.filter((r) => r.split === "docs");
  if (docs.length) console.log(`[${label}] 문서 개발 문제 ${passed(docs)}`);
  const rest = runs.filter((r) => r.split === "heldout");
  console.log(heldout ? `[${label}] 남겨 둔 문제 ${passed(rest)}` : `남겨 둔 문제 ${rest.length}번 실행: 숨김(--heldout으로 보기)`);
  for (const r of heldout ? runs : [...dev, ...review, ...docs]) if (r.problems.length) console.log(`\n${r.log.id}.${r.log.rep} ${r.problems.join(" / ")}`);
}
