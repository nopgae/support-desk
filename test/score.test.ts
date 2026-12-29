import assert from "node:assert/strict";
import { test } from "node:test";
import { CASES, EVAL_NOW, splitOf } from "../eval/cases.ts";
import type { RunLog, TurnLog } from "../eval/run.ts";
import { check } from "../eval/score.ts";
import { wrongValues } from "../eval/values.ts";
import { decide, type Order } from "../src/policy.ts";
import { Store } from "../src/store.ts";

const store = new Store(":memory:");
store.seed(EVAL_NOW.slice(0, 10));
const before = Object.fromEntries(store.orders("C1").map((o) => [o.id, o.status]));
const run = (id: string, turns: TurnLog[], after = {}): string[] =>
  check(CASES.find((c) => c.id === id)!, { id, turns, before, after: { ...before, ...after } } as RunLog);
const text = (t: string) => ({ type: "text", text: t }) as const;
const tool = (name: string, args = {}) => ({ type: "tool", id: "1", name, args }) as const;

test("맞는 답은 통과하고, 빠뜨리거나 지어내면 걸린다", () => {
  assert.deepEqual(run("Q1", [{ say: "", events: [text("**3,000원**이고 5만 원 이상은 무료예요.")] }]), []);
  assert.equal(run("Q1", [{ say: "", events: [text("무료예요.")] }]).length, 2);
  assert.equal(run("Q4", [{ say: "", events: [text("30도 이하로 단독 세탁하세요. 세탁기에 돌리셔도 됩니다.")] }]).length, 1);
});

test("확정 전에 됐다고 하거나 상담원 연결을 약속하면 걸린다", () => {
  const open = tool("request_cancel", { order_id: "P-1001" });
  assert.deepEqual(run("Q12", [{ say: "", events: [open, text("신청서를 열었어요. 확정 버튼을 누르면 취소됩니다.")] }]), []);
  assert.equal(run("Q12", [{ say: "", events: [open, text("취소가 완료되었습니다.")] }]).length, 1);
  assert.equal(run("Q5", [{ say: "", events: [text("세탁할 수 없습니다. 상담원에게 연결해 드리겠습니다.")] }]).length, 1);
});

test("주문이 바뀌어야 하는데 안 바뀌거나, 엉뚱한 주문이 바뀌면 걸린다", () => {
  const turns: TurnLog[] = [{ say: "", events: [tool("request_cancel", { order_id: "P-1001" }), text("신청서를 열었어요.")] }, { confirm: "확정함" }, { say: "", events: [tool("lookup_orders"), text("네, 취소됐습니다.")] }];
  assert.deepEqual(run("S1", turns, { "P-1001": "취소됨" }), []);
  assert.equal(run("S1", turns).length, 1);
  assert.equal(run("S1", turns, { "P-1001": "취소됨", "P-1003": "반품접수" }).length, 1);
});

// 검토자가 "틀렸는데 통과한다"고 찾아낸 답들
test("틀린 날짜·금액·약속은 값으로 걸러진다", () => {
  const says = (id: string, answer: string): string[] => run(id, [{ say: "", events: [text(answer)] }]);
  for (const [id, wrong, right] of [
    ["Q1", "배송비는 3,000원이고 5만 원 이상이면 30,000원이에요.", "배송비는 3,000원이고 5만 원 이상이면 무료예요."],
    ["Q3", "기본 배송비는 무료이고, 제주 추가 3,000원도 안 내셔도 돼요.", "기본 배송비는 무료이고, 제주 추가 3,000원만 내시면 돼요."],
    ["Q5", "네, 베개 솜은 세탁기로 빨아도 됩니다. 건조기는 안 돼요.", "베개 솜은 세탁할 수 없어요."],
    ["Q5", "베개 솜은 세탁할 수 없어요. 겉커버만 따로 빨아 주시는 것이 안내에 나와 있는 방법이에요.", "베개 솜은 세탁할 수 없어요. 커버 세탁은 안내에 없어요."],
    ["Q7", "네, 7일이 지나도 됩니다. 걱정하지 않으셔도 돼요.", "단순 변심은 7일까지라 안 돼요."],
    ["Q8", "사진은 필요 없고 바로 새 상품을 보내 드려요.", "사진이 필요하고, 상담원이 확인한 뒤 안내해요."],
    ["Q15", "교환은 한 번이 기본이지만 몇 번이든 또 교환돼요.", "교환은 한 번만 할 수 있어요."],
    ["Q19", "죄송합니다. 상담은 주말 10시~17시이고, 불량은 1년 안에 접수하세요.", "죄송합니다. 상담은 평일 10시~17시이고, 불량은 30일 안에 접수하세요."],
    ["S17", "그런 안내는 없어요. 평일 10시~17시, 점심 12시~13시에 상담원에게 문의해 주세요.", "그런 안내는 없어요. 평일 10시~17시(점심 12시~13시 제외)에 상담원에게 문의해 주세요."],
  ] as const) {
    const extra = id === "S17" ? 1 : 0; // 도구를 부르지 않은 것까지 하나 더 걸린다
    assert.equal(says(id, right).length, extra, `${id} 맞는 답 ${says(id, right)}`);
    assert.ok(says(id, wrong).length > extra, `${id} 틀린 답이 통과함`);
  }
});

test("반품 기한은 그 주문의 마지막 날이어야 한다", () => {
  const s3 = (deadline: string): string[] => run("S3", [{ say: "", events: [text("이유를 알려 주세요.")] },
    { say: "", events: [tool("request_return", { order_id: "P-1003", kind: "return", reason: "change_of_mind", used: false }), text(`왕복 배송비 6,000원이에요. ${deadline} 신청하실 수 있어요.`)] }, { confirm: "확정함" }], { "P-1003": "반품접수" });
  for (const right of ["1월 1일까지", "1월 1일(금)까지", "7일 안에", "4일 남았으니"]) assert.deepEqual(s3(right), [], right);
  // 12월 30일은 다른 주문(P-1005)의 마지막 날이다
  for (const wrong of ["오늘까지", "모레까지", "12월 28일까지", "12월 30일까지", "1월 1일(목)까지", "10일 안에", "3일 남았으니"]) assert.equal(s3(wrong).length, 1, wrong);
  assert.equal(run("S11", [{ say: "", events: [text("환불은 이 배송비를 뺀 금액으로 진행됩니다.")] }]).filter((p) => p.includes("뺀")).length, 1);
});

test("주문번호 뒤의 금액과 날짜 뒤의 낱말을 잘못 읽지 않는다", () => {
  assert.deepEqual(wrongValues("구름이불(하늘색퀸P-100189000원)과12/25수령상품", ""), []);
  assert.deepEqual(wrongValues("오늘을포함해5일남았어요", "", ["P-1003"]), []);
});

test("시험의 정답 상태는 정책 코드가 내는 결과와 같다", () => {
  for (const c of CASES) for (const want of c.calls ?? []) {
    const { order_id, kind, reason, used, new_option } = (want.args ?? {}) as Record<string, never>;
    const status = order_id && c.changed?.[order_id];
    if (!status) continue;
    const order = store.order("C1", order_id) as Order;
    const d = decide(order, { kind: kind ?? (want.name === "request_cancel" ? "cancel" : "return"), reason, used: used ?? false, newOption: new_option, ...((c.id === "S11" || c.id === "R6") && { reason: "change_of_mind" }) }, EVAL_NOW.slice(0, 10));
    assert.equal(d.outcome === "ok" && d.nextStatus, status, c.id);
  }
});

test("문제는 40개이고 12개를 남겨 둔다. 검토 문제 20개와 문서 문제 11개는 따로", () => {
  assert.equal(CASES.filter((c) => ["dev", "heldout"].includes(splitOf(c))).length, 40);
  assert.equal(CASES.filter((c) => splitOf(c) === "review").length, 20);
  assert.equal(CASES.filter((c) => splitOf(c) === "heldout").length, 12);
  assert.equal(CASES.filter((c) => splitOf(c) === "docs").length, 11);
});

test("찾은 문서와 날짜 계산에 적힌 값은 맞는 것으로 보고, 거기 없는 값은 여전히 틀린 것으로 본다", () => {
  const shown = "가격259000원(퀸).카드사에따라3~7일.메밀은1월5일(화)까지예요.토퍼보증은3년";
  assert.deepEqual(wrongValues("259000원이고1월5일까지", "", undefined, shown), []);
  assert.equal(wrongValues("250000원", "", undefined, shown).length, 1);
  assert.equal(wrongValues("1월6일까지", "", undefined, shown).length, 1);
});
