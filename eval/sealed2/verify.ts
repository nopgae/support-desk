// 정답이 문서 원문, 주문 자료, 정책 코드, 날짜 셈과 맞는지 본다. 상담 모델은 안 쓴다.
// 사용: node eval/sealed2/verify.ts [support-desk 폴더] [docs.md]   비우면 이 저장소의 것을 쓴다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CASES, NOW } from "./cases.ts";

const [desk = join(import.meta.dirname, "../.."), file = join(import.meta.dirname, "../../rag/data/docs.md")] = process.argv.slice(2);
const text = readFileSync(file, "utf8");
const flat = (s: string): string => s.replace(/\s+/g, " ");
type Doc = { from: string; group: string; body: string };
const docs = new Map<string, Doc>(text.split(/^## /m).slice(1).map((s) => {
  const [head = "", ...body] = s.split("\n");
  const [id = "", , from = "", group = ""] = head.split("|").map((x) => x.trim());
  return [id, { from, group, body: flat(body.join("\n")) }];
}));
assert.equal(docs.size, 66);
const today = NOW.slice(0, 10);
const latest = (d: Doc): boolean => d.group === "-" || ![...docs.values()].some((o) => o.group === d.group && o.from > d.from);
for (const c of CASES) for (const [part, isNow] of [[c.docs, true], [c.old ?? {}, false]] as const) for (const [id, quote] of Object.entries(part)) {
  const d = docs.get(id);
  assert.ok(d, `${c.id} ${id} 없음`);
  assert.ok(d.body.includes(flat(quote)), `${c.id} ${id}에 이 문장이 없음: ${quote}`);
  assert.ok(d.from <= today, `${c.id} ${id} 아직 시행 전`);
  assert.equal(latest(d), isNow, `${c.id} ${id} 지금 문서인지 옛 문서인지 틀림`);
}
// 답이 없는 문제: 관련된 말이 66개 문서와 FAQ에 정말 없는지
const src = join(resolve(desk), "src");
const faq = readFileSync(join(resolve(desk), "data/faq.json"), "utf8");
assert.ok(!/kg/.test(docs.get("cover-03")!.body + docs.get("cover-05")!.body));
for (const [id, word] of [["U2", /개명|이름을 바꾸|이름 변경|회원 정보 수정/], ["U3", /진드기|항균/], ["U4", /수선|수리/]] as const) assert.ok(!word.test(text + faq), id);

const { decide, shippingFee } = await import(join(src, "policy.ts"));
const { Store } = await import(join(src, "store.ts"));
const store = new Store(":memory:"); store.seed(today);
const order = (id: string): { deliveredOn: string } => store.order("C1", id);
const add = (d: string, n: number): string => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const workdays = (d: string, n: number): string => { while (n) { d = add(d, 1); if (![0, 6].includes(new Date(d).getUTCDay()) && d !== "2027-01-01") n--; } return d; };
const mind = { reason: "change_of_mind", used: false };
assert.equal(decide(order("P-1001"), { kind: "cancel" }, today).nextStatus, "취소됨");
assert.deepEqual((({ fee, nextStatus }) => [fee, nextStatus])(decide(order("P-1003"), { kind: "return", ...mind }, today)), [6000, "반품접수"]);
for (const used of [true, false]) assert.equal(decide(order("P-1004"), { kind: "return", ...mind, used }, today).outcome, "denied");
assert.equal(add(order("P-1004").deliveredOn, 60), "2027-02-16");
assert.equal(workdays(today, 2), "2026-12-30");
assert.equal(workdays("2026-12-30", 3), "2027-01-05");
assert.equal(add("2027-03-20", -30), "2027-02-18");
assert.equal(add("2026-12-15", 30), "2027-01-14");
assert.equal(3 * (35_000 + shippingFee(35_000, false)), 114_000);
assert.equal(259_000 * 0.8 + 69_000 * 0.8 + shippingFee(262_400, false), 262_400);
assert.deepEqual([19_000 * 50 * 0.9, 19_000 * 50 * 0.9 * 0.3, 200_000 * 0.02], [855_000, 256_500, 4000]);
console.log(`정답 40개가 문서, 주문 자료, 정책 코드, 날짜 셈과 맞음. 문서 sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
