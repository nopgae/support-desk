import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { Conversation, type AgentEvent } from "../src/agent.ts";
import { createServer } from "../src/mcp.ts";
import { SearchProcess } from "../src/search-process.ts";
import { Store } from "../src/store.ts";
import { Tracer, type Span } from "../src/trace.ts";

process.env.SHOP_NOW = "2026-12-28T11:20:00+09:00";

// 손님이 쓸 법한 가짜 개인정보. 손님 말, 모델의 답, 도구에 넣은 값, 결과, 오류 문장, 지어낸 도구 이름에 모두 넣는다
const SECRETS = ["홍길순", "010-0000-1234", "가상시 없는로 12", "gilsoon@example.com", "이불이눅눅해요"];
const SAID = SECRETS.join(" ");

// 정해진 순서로 답하는 가짜 claude. '꺼져'에는 도구를 부른 채 꺼지고 '오류'에는 오류를 돌려준다
const FAKE = `#!/usr/bin/env node
const out = (o) => console.log(JSON.stringify(o));
const say = (id, block) => out({ type: "assistant", message: { id, model: "claude-haiku-5-5", content: [block] } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
require("node:fs").writeFileSync(__dirname + "/args.json", JSON.stringify(process.argv.slice(2)));
require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const heard = JSON.parse(line).message.content, k = ++n;
  out({ type: "system", subtype: "init", model: "claude-haiku-5-5", tools: [] });
  await wait(30);
  if (heard.includes("오류")) { say("e" + k, { type: "text", text: heard }); return out({ type: "result", is_error: true, result: heard }); }
  say("m" + k, { type: "text", text: heard });
  say("m" + k, { type: "tool_use", id: "faq" + k, name: "mcp__shop__search_faq", input: { query: heard } });
  if (heard.includes("꺼져")) { await wait(20); process.exit(3); }
  say("m" + k, { type: "tool_use", id: "bad" + k, name: heard, input: { query: heard } });
  await wait(20);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "faq" + k, content: JSON.stringify({ results: [{ text: heard }] }) }] } });
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "bad" + k, content: heard, is_error: true }] } });
  await wait(40);
  say("n" + k, { type: "tool_use", id: "form" + k, name: "mcp__shop__request_cancel", input: { order_id: "P-1001" } });
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "form" + k, content: JSON.stringify({ decision: { outcome: "denied", message: heard } }) }] } });
  say("o" + k, { type: "text", text: heard });
  out({ type: "result", is_error: false });
});
`;
const dir = mkdtempSync(join(tmpdir(), "desk-trace-"));
writeFileSync(join(dir, "claude"), FAKE);
chmodSync(join(dir, "claude"), 0o755);
process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;

const shopDb = (): string => { const path = join(mkdtempSync(join(tmpdir(), "desk-trace-")), "shop.sqlite"); new Store(path).seed(); return path; };
const names = (spans: Span[]): string[] => spans.map((s) => s.name);
const turns = (spans: Span[]): Span[] => spans.filter((s) => s.name.startsWith("invoke_agent"));
async function talk(chat: Conversation, text: string): Promise<AgentEvent[]> { const events: AgentEvent[] = []; await chat.send(text, (e) => events.push(e)); return events; }

test("답 하나가 켜기, 모델 호출, 도구 호출로 나뉘어 남고 실패한 도구와 신청서 판정이 보인다", async () => {
  const tracer = new Tracer(join(dir, "steps.sqlite"));
  const chat = new Conversation(shopDb(), tracer);
  await talk(chat, "안녕하세요");
  await talk(chat, "또 물어볼게요");
  chat.close();
  tracer.flush();
  const spans = tracer.spans(chat.trace!.id);
  const [first, second] = turns(spans);
  const under = (turn: Span): Span[] => spans.filter((s) => s.parentId === turn.spanId);
  assert.deepEqual(names(under(first!)).sort(), ["chat haiku", "chat haiku", "chat haiku", "execute_tool other", "execute_tool request_cancel", "execute_tool search_faq", "start_process"]);
  assert.ok(!names(under(second!)).includes("start_process"), "켜는 시간은 첫 답에만 있다");
  const tool = (name: string): Span => under(first!).find((s) => s.name === `execute_tool ${name}`)!;
  assert.equal(tool("other").attributes["error.type"], "tool_error");
  assert.equal(tool("request_cancel").attributes["shop.request.outcome"], "denied");
  // 시간: 기다린 만큼은 나오고, 단계가 답보다 길 수 없다
  const waited = under(first!).filter((s) => s.name === "chat haiku" && s.ms >= 25);
  assert.equal(waited.length, 2);
  assert.ok(under(first!).every((s) => s.ms >= 0 && s.ms <= first!.ms));
  assert.deepEqual(tracer.conversations().map((c) => [c.turns, c.errors]), [[2, 2]]);
  tracer.close();
});

test("손님이 쓴 글, 이름, 주소, 전화번호가 기록 파일 어디에도 없다", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "desk-trace-private-"));
  const tracer = new Tracer(join(folder, "trace.sqlite"));
  const chat = new Conversation(shopDb(), tracer);
  await talk(chat, SAID);
  await assert.rejects(talk(chat, `오류 ${SAID}`));

  // 검색과 확정도 같은 말로 부른다. 검색은 한 번 되고 한 번 실패한다
  const search = new SearchProcess([process.execPath, "-e", `require("node:readline").createInterface({ input: process.stdin }).on("line", (q) => console.log(JSON.stringify({ results: [{ id: "pillow-05", title: q, date: "2026-01-01", outdated: false, text: q }] })))`]);
  const store = new Store(":memory:");
  store.seed();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(store, "C1", "customer", chat.trace).connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  process.env.SEARCH_SOCKET = await search.listen();
  await client.callTool({ name: "search_faq", arguments: { query: `배송비 ${SAID}` }, _meta: { "claudecode/toolUseId": "faq1" } });
  process.env.SEARCH_SOCKET = "/없는/검색";
  t.mock.method(console, "error", () => {});
  await client.callTool({ name: "search_docs", arguments: { query: SAID } });
  delete process.env.SEARCH_SOCKET;
  await client.callTool({ name: "confirm_request", arguments: { order_id: SECRETS[0], kind: "exchange", new_option: SECRETS[2], shown_fee: 0 } });
  await client.close();
  search.stop();
  chat.close();
  tracer.flush();

  const spans = tracer.spans(chat.trace!.id);
  const [docs, faq, broken] = spans.filter((s) => s.name === "retrieval");
  assert.deepEqual(docs!.attributes["gen_ai.retrieval.documents"], [{ id: "pillow-05" }]);
  assert.equal(faq!.attributes["shop.retrieval.source"], "faq");
  assert.equal(broken!.attributes["error.type"], "ENOENT");
  for (const s of [docs, faq]) assert.equal(s!.parentId, spans.find((x) => x.name === "execute_tool search_faq")!.spanId, "검색이 부른 도구 밑에 놓인다");
  assert.equal(spans.find((s) => s.name === "execute_tool confirm_request")!.attributes["error.type"], "refused");
  assert.equal(turns(spans).length, 2);

  // Claude Code도 대화를 따로 저장하지 않게 띄운다. 손님 말은 실행 인자(다른 프로그램이 볼 수 있음)에도 없다
  const args = readFileSync(join(dir, "args.json"), "utf8");
  assert.ok(JSON.parse(args).includes("--no-session-persistence"));
  for (const secret of SECRETS) assert.ok(!args.includes(secret), `${secret}이 실행 인자에 있음`);

  // 표만 보지 않고 파일의 바이트를 그대로 뒤진다
  const files = readdirSync(folder);
  const bytes = Buffer.concat(files.map((f) => readFileSync(join(folder, f)))).toString("utf8");
  assert.ok(bytes.includes("pillow-05"), "뒤진 파일이 진짜 기록이다");
  for (const secret of SECRETS) assert.ok(!bytes.includes(secret), `${secret}이 기록에 있음: ${files}`);
  tracer.close();
});

test("모델이 꺼지거나 오류를 내면 그때 하던 단계가 실패로 남는다", async () => {
  const tracer = new Tracer(join(dir, "failed.sqlite"));
  const [dead, wrong] = [new Conversation(shopDb(), tracer), new Conversation(shopDb(), tracer)];
  await assert.rejects(talk(dead, "꺼져"), /멈췄습니다/);
  await assert.rejects(talk(wrong, "오류"));
  wrong.close();
  tracer.flush();
  const failed = (chat: Conversation): string[] => tracer.spans(chat.trace!.id).flatMap((s) => (s.attributes["error.type"] ? [`${s.name}: ${s.attributes["error.type"]}`] : [])).sort();
  assert.deepEqual(failed(dead), ["execute_tool search_faq: process_exit", "invoke_agent pogeun-support: process_exit"]);
  assert.deepEqual(failed(wrong), ["chat haiku: model_error", "invoke_agent pogeun-support: model_error"]);
  tracer.close();
});

test("기록이 실패해도 상담은 똑같이 끝난다", async (t) => {
  const warned = t.mock.method(console, "error", () => {});
  const plain = new Conversation(shopDb());
  const expected = await talk(plain, "안녕하세요");
  plain.close();
  assert.ok(expected.length >= 7);

  const file = (name: string): string => join(dir, `${name}.sqlite`);
  writeFileSync(file("broken"), "SQLite 파일이 아님".repeat(100));
  mkdirSync(file("folder"));
  const dropped = new Tracer(file("dropped"));
  new DatabaseSync(file("dropped")).exec("DROP TABLE spans");
  const inUse = new Tracer(file("locked"));
  const lock = new DatabaseSync(file("locked"));
  lock.exec("BEGIN IMMEDIATE");
  const cases: [string, Tracer][] = [["없는 폴더", new Tracer("/없는/폴더/trace.sqlite")], ["폴더를 파일처럼", new Tracer(file("folder"))], ["깨진 파일", new Tracer(file("broken"))], ["표가 없어짐", dropped], ["다른 프로그램이 잡고 놓지 않음", inUse]];
  for (const [name, tracer] of cases) {
    const chat = new Conversation(shopDb(), tracer);
    assert.deepEqual(await talk(chat, "안녕하세요"), expected, name);
    assert.equal((await talk(chat, "한 번 더")).length, expected.length, name);
    chat.close();
    tracer.flush();
  }
  assert.equal(warned.mock.callCount(), cases.length, "까닭을 한 번씩만 알린다");
  // 잡고 있던 것이 풀리면 그다음 대화부터 다시 남는다
  lock.exec("ROLLBACK");
  const later = new Conversation(shopDb(), inUse);
  await talk(later, "안녕하세요");
  later.close();
  inUse.flush();
  assert.equal(turns(inUse.spans(later.trace!.id)).length, 1);
});
