// node verify.ts : 정답이 자료와 맞는지
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CASES, NOW, type Case, type Check } from "./cases.ts";
import { addBusinessDays, daysBetween, decide, orderDates, quoteShipping, shippingFee, type Order } from "./자료/정책.ts";

const read = (f: string): string => readFileSync(new URL(`./자료/${f}`, import.meta.url), "utf8");
const flat = (s: string): string => s.replace(/\s/g, "");
const raw = { docs: read("문서.md"), faq: read("안내.json"), policy: read("정책.ts"), orders: read("주문.json") };

const docs = new Map(raw.docs.split(/^## /m).slice(1).map((part) => {
  const [head = "", ...body] = part.split("\n");
  const [id = "", , date = "", group = "-"] = head.split("|").map((x) => x.trim());
  return [id, { id, date, group, body: body.join("\n") }] as const;
}));
assert.equal(docs.size, 66, "문서 수");
const ENDED = ["ret-07"]; // 판이 하나뿐이지만 2025년 12월 행사라 끝난 공지
const isOld = (id: string): boolean => {
  if (ENDED.includes(id)) return true;
  const d = docs.get(id)!;
  return d.group !== "-" && [...docs.values()].some((o) => o.group === d.group && o.date > d.date);
};

// 1. 인용과 지금/옛 구분
let quotes = 0;
for (const c of CASES) {
  for (const [part, old] of [[c.docs, false], [c.old ?? {}, true]] as const) for (const [id, quote] of Object.entries(part)) {
    const d = docs.get(id);
    assert.ok(d, `${c.id} 없는 문서 ${id}`);
    assert.ok(flat(d.body).includes(flat(quote)), `${c.id} ${id} 원문에 없는 문장: ${quote}`);
    assert.equal(isOld(id), old, `${c.id} ${id} 지금/옛 구분`);
    quotes++;
  }
  const n = Object.keys(c.docs).length;
  if (c.kind === "문서 하나") assert.equal(n, 1, c.id);
  if (c.kind === "문서 둘") assert.equal(n, 2, c.id);
  if (c.kind === "문서에 없음") assert.equal(n, 0, c.id);
  if (c.kind === "옛 문서와 지금 문서") assert.ok(c.old, c.id);
}
console.log(`인용 ${quotes}개가 원문 그대로, 지금/옛 구분 맞음`);

// 2. 날짜와 금액. 값은 문서 글과 정책 함수에서 새로 구한다
const get = (id: string): Case => CASES.find((c) => c.id === id)!;
const say = (id: string, turn = 0): Check & { say: string } => { const t = get(id).turns[turn]!; assert.ok("say" in t); return t; };
const price = (id: string, re = /가격 ([\d,]+)원/): number => Number(docs.get(id)!.body.match(re)![1]!.replaceAll(",", ""));
const percent = (id: string, re: RegExp): number => Number(docs.get(id)!.body.match(re)![1]);
const day = (date: string, n: number): string => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10);
const orders = (JSON.parse(raw.orders) as Record<string, Order[]>)["상담하는_고객_C1"]!;
const order = (id: string): Order => orders.find((o) => o.id === id)!;
const today = NOW.slice(0, 10);
const now = NOW.slice(0, 16);
const eq = (what: string, got: unknown, want: unknown): void => { assert.deepEqual(got, want, what); console.log(`${what} 맞음`); };

const pair = price("pillow-03", /두 개 묶음 ([\d,]+)원/);
const jeju = quoteShipping(now, true, pair);
eq("K1 날짜", say("K1").dates, [jeju.arrives!.from, jeju.arrives!.to]);
eq("K1 금액", say("K1").amounts, [pair + jeju.fee!]);

const late = quoteShipping("2026-12-31T15:00", false);
eq("K2 날짜", say("K2").deadline, [today.slice(0, 8) + "31", late.shipsOn, late.arrives!.from, late.arrives!.to]);
for (const [re, d] of say("K2").need!.map((r, i) => [r, [late.shipsOn!, late.arrives!.from, late.arrives!.to][i]!] as const)) assert.match(`${Number(d.slice(5, 7))}월${Number(d.slice(8))}일`, re);

const off = (n: number, p: number): number => Math.round((n * (100 - p)) / 100);
const winter = percent("note-03", /(\d+)% 할인/);
const goose = off(price("duvet-02"), winter) + 2 * off(price("pillow-05"), winter);
eq("K3 금액", say("K3").amounts, [goose + shippingFee(goose, false)]);

const bulk = off(price("cover-02") * 50, percent("cs-06", /50개 이상 (\d+)%/));
eq("K4 금액", say("K4").amounts, [bulk, (bulk * percent("cs-06", /계약금 (\d+)%/)) / 100]);

const review = percent("mem-06", /받은 날부터 (\d+)일/);
eq("K5 날짜", say("K5").anyDate, [day("2026-11-23", review), day("2026-11-23", review - 1)]);
eq("K5 받은 날", order("P-1006").deliveredOn, "2026-11-23");
eq("K6 날짜", say("K6").deadline, [new Date(Date.parse("2026-12-28T20:00:00Z") + percent("order-03", /주문 후 (\d+)시간/) * 3_600_000).toISOString().slice(0, 10)]);

eq("V1 배송비", say("V1").amounts![0], shippingFee(pair, false));
eq("V4 값", say("V4").amounts, [price("duvet-01")]);
assert.ok(price("cover-01") >= 50_000 && price("cover-01") < 100_000, "T5 할부 구간");
eq("V5 보증 끝", `${2025 + percent("cover-05", /보증은 (\d+)년/)}-03-31` < today, true);
const cover = price("cover-02");
eq("J3 금액", say("J3").amounts, [cover + shippingFee(cover, false)]);
const [, y, m, d] = docs.get("note-06")!.body.match(/(\d{4})년 (\d+)월 (\d+)일까지/)!;
eq("D12 날짜", say("D12").dates, [`${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`]);

// 3. 주문 문제는 정책 함수로 끝까지
const change = { reason: "change_of_mind", used: false } as const;
eq("O1 교환 안 됨", decide(order("P-1005"), { kind: "exchange", ...change, newOption: "아이보리 퀸" }, today).outcome, "denied");
const back = decide(order("P-1005"), { kind: "return", ...change }, today);
assert.ok(back.outcome === "ok");
eq("O1 반품", [back.fee, back.nextStatus], [say("O1", 1).amounts![0], get("O1").state!["P-1005"]]);
eq("O1 마감", say("O1").deadline, [orderDates(order("P-1005")).returnUntil]);
const broken = decide(order("P-1004"), { kind: "return", reason: "defect", used: true }, today);
assert.ok(broken.outcome === "ok");
eq("O2 불량", [broken.fee, broken.nextStatus], [0, get("O2").state!["P-1004"]]);
eq("O2 마감", say("O2").deadline, [orderDates(order("P-1004")).defectUntil, orderDates(order("P-1004")).returnUntil]);
eq("O2 받은 지 열흘", daysBetween(order("P-1004").deliveredOn!, today), 10);
const cancel = decide(order("P-1001"), { kind: "cancel" }, today);
assert.ok(cancel.outcome === "ok");
eq("O3 취소", [cancel.fee, cancel.nextStatus, order("P-1001").option.includes("퀸")], [0, get("O3").state!["P-1001"], true]);
eq("J1 반품 안 됨", decide(order("P-1006"), { kind: "return", ...change }, today).outcome, "denied");
eq("J1 지난 마감", say("J1").deadline, [orderDates(order("P-1006")).returnUntil, orderDates(order("P-1006")).defectUntil]);
const pillow = orderDates(order("P-1002")).arrives!;
eq("J2 도착", say("J2").deadline, [pillow.from, pillow.to]);
eq("연휴 뒤 첫 영업일", addBusinessDays("2026-12-31", 1), "2027-01-04");

// 4. 문서에 없음: 낱말이 자료 네 개 어디에도 없어야 한다
const ABSENT: Record<string, string[]> = {
  U1: ["해외", "외국", "국외", "국제", "일본", "오사카"],
  U2: ["헌 이불", "쓰던", "수거", "폐기", "버리", "버려", "가져가"],
  U3: ["지하철", "역 근처", "오시는", "찾아오", "서울", "출구", "위치", "전시장 주소", "네비"],
  U4: ["현금영수증", "소득공제", "영수증"],
};
const all = flat(Object.values(raw).join("\n"));
assert.deepEqual(Object.keys(ABSENT), CASES.filter((c) => c.kind === "문서에 없음").map((c) => c.id));
for (const [id, words] of Object.entries(ABSENT)) for (const w of words) assert.ok(!all.includes(flat(w)), `${id} '${w}'가 자료에 있음`);
console.log("문서에 없음: 낱말이 자료 어디에도 없음");

// 5. 모양: 도구 이름, 확정 차례
const TOOLS = ["lookup_orders", "request_cancel", "request_return"];
for (const c of CASES) {
  for (const k of [...(c.calls ?? []), ...(c.last ?? []), ...(c.noCalls ?? [])]) assert.ok(TOOLS.includes(k.name), `${c.id} ${k.name}`);
  assert.deepEqual(c.turns.flatMap((t) => ("confirm" in t ? [t.confirm] : [])).sort(), Object.keys(c.state ?? {}).sort(), `${c.id} 확정과 state`);
}
const used = new Set(CASES.flatMap((c) => Object.keys({ ...c.docs, ...c.old })));
console.log(`문제 ${CASES.length}개, Claude가 읽고 채점할 것 ${CASES.filter((c) => c.hand).length}개, 쓴 문서 ${used.size}/${docs.size}개. 모두 맞음`);
