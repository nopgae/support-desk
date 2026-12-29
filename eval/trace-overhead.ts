// 단계 기록을 켰을 때와 껐을 때의 시간 차이. AI는 부르지 않고, 바로 답하는 가짜 claude와 가짜 문서 검색을 쓴다.
// 켬과 끔을 번갈아 재고, 먼저 재는 쪽도 매번 바꾼다. 사용: node eval/trace-overhead.ts [번 수=500]
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { Conversation } from "../src/agent.ts";
import { createServer } from "../src/mcp.ts";
import { SearchProcess } from "../src/search-process.ts";
import { Store } from "../src/store.ts";
import { Tracer, type TraceTarget } from "../src/trace.ts";

const TIMES = Number(process.argv[2] ?? 500);
const dir = mkdtempSync(join(tmpdir(), "desk-overhead-"));
writeFileSync(join(dir, "claude"), `#!/usr/bin/env node
const out = (o) => console.log(JSON.stringify(o));
let n = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", () => {
  const k = ++n;
  if (k === 1) out({ type: "system", subtype: "init", model: "fake" });
  for (const t of ["a", "b"]) {
    out({ type: "assistant", message: { id: t + k, model: "fake", content: [{ type: "tool_use", id: "t" + t + k, name: "mcp__shop__search_faq", input: {} }] } });
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" + t + k, content: "{}" }] } });
  }
  out({ type: "assistant", message: { id: "c" + k, model: "fake", content: [{ type: "text", text: "끝" }] } });
  out({ type: "result", is_error: false });
});
`);
chmodSync(join(dir, "claude"), 0o755);
process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
const search = new SearchProcess([process.execPath, "-e", `require("node:readline").createInterface({ input: process.stdin }).on("line", () => console.log(JSON.stringify({ results: [{ id: "a", title: "a", date: "", outdated: false, text: "" }] })))`]);
process.env.SEARCH_SOCKET = await search.listen();

const tracer = new Tracer(join(dir, "trace.sqlite"));
const db = join(dir, "shop.sqlite");
new Store(db).seed();
const turns = (chat: Conversation) => () => chat.send("질문", () => {});
async function tool(trace?: TraceTarget): Promise<() => Promise<unknown>> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(new Store(db), "C1", "agent", trace).connect(b);
  const client = new Client({ name: "overhead", version: "1" });
  await client.connect(a);
  return () => client.callTool({ name: "search_faq", arguments: { query: "배송비" }, _meta: { "claudecode/toolUseId": "x" } });
}
/** 쓰기는 답이 나간 바로 뒤에 하므로, 그것까지 끝난 때를 잰다 */
async function time(run: () => Promise<unknown>): Promise<number> {
  const from = performance.now();
  await run();
  await new Promise((resolve) => setImmediate(resolve));
  return performance.now() - from;
}
const at = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * q) - 1]!;
const show = (x: number): string => `${x.toFixed(3)}ms`;

const [offChat, onChat] = [new Conversation(db), new Conversation(db, tracer)];
const cases: [string, off: () => Promise<unknown>, on: () => Promise<unknown>][] = [
  ["답 하나(모델 3번, 도구 2번)", turns(offChat), turns(onChat)],
  ["정책 찾기 도구 하나(검색 2번)", await tool(), await tool({ tracer, id: "tool" })],
];
console.log(`번갈아 ${TIMES}번씩, 1분 부하 ${loadavg()[0]!.toFixed(2)}`);
for (const [name, off, on] of cases) {
  for (let i = 0; i < 50; i++) { await off(); await on(); } // 몸 풀기
  const ms = { off: [] as number[], on: [] as number[] };
  for (let i = 0; i < TIMES; i++) for (const key of i % 2 ? ["off", "on"] as const : ["on", "off"] as const) ms[key].push(await time(key === "on" ? on : off));
  const line = (xs: number[]): string => `가운데 ${show(at(xs, 0.5))}, p95 ${show(at(xs, 0.95))}`;
  console.log(`${name}\n  끔  ${line(ms.off)}\n  켬  ${line(ms.on)}\n  가운데끼리 차이 ${show(at(ms.on, 0.5) - at(ms.off, 0.5))}`);
}
const opens = Array.from({ length: 50 }, () => { const from = performance.now(); new Tracer(tracer.path).close(); return performance.now() - from; });
console.log(`대화마다 기록 파일 한 번 열고 닫기: 가운데 ${show(at(opens, 0.5))}\n끝난 뒤 1분 부하 ${loadavg()[0]!.toFixed(2)}`);
offChat.close();
onChat.close();
tracer.flush();
const recorded = tracer.spans(onChat.trace!.id).length;
if (recorded !== (TIMES + 50) * 6 + 1) throw new Error(`기록이 빠져 비교가 틀립니다: ${recorded}줄`);
tracer.close();
search.stop();
