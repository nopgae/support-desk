import assert from "node:assert/strict";
import { test } from "node:test";
import { addBusinessDays, calcAmount, calcDate, decide, orderDates, orderGuide, quoteShipping, shippingFee, type Order, type RequestInput } from "../src/policy.ts";

const TODAY = "2026-12-28";
const order = (over: Partial<Order> = {}): Order => ({
  id: "P-1", product: "이불", option: "하늘색", options: ["하늘색", "회색"], paid: 89_000, status: "배송완료",
  orderedOn: "2026-12-20", shippedOn: "2026-12-21", deliveredOn: "2026-12-25", exchangedBefore: false, ...over,
});
const outcome = (o: Order, input: RequestInput): string => {
  const d = decide(o, input, TODAY);
  return d.outcome === "ok" ? `ok ${d.fee} ${d.nextStatus}` : d.outcome === "need_info" ? `need ${d.missing}` : d.outcome;
};
const unused = { reason: "change_of_mind", used: false } as const;

test("주문 배송비: 5만 원 경계와 제주 추가", () => {
  assert.equal(shippingFee(49_999, false), 3000);
  assert.equal(shippingFee(50_000, false), 0);
  assert.equal(shippingFee(60_000, true), 3000);
  assert.equal(shippingFee(10_000, true), 6000);
});

test("취소는 출고 전에만", () => {
  assert.equal(outcome(order({ status: "결제완료" }), { kind: "cancel" }), "ok 0 취소됨");
  for (const status of ["배송중", "배송완료", "취소됨", "반품접수"] as const) assert.equal(outcome(order({ status }), { kind: "cancel" }), "denied");
});

test("단순 변심 반품: 7일째까지 되고 8일째부터 안 됨", () => {
  assert.equal(outcome(order({ deliveredOn: "2026-12-21" }), { kind: "return", ...unused }), "ok 6000 반품접수");
  assert.equal(outcome(order({ deliveredOn: "2026-12-20" }), { kind: "return", ...unused }), "denied");
});

test("사용한 침구는 단순 변심이면 안 되고 불량이면 됨", () => {
  assert.equal(outcome(order(), { kind: "return", reason: "change_of_mind", used: true }), "denied");
  assert.equal(outcome(order(), { kind: "return", reason: "defect", used: true }), "ok 0 불량확인중");
});

test("불량: 30일째까지 되고 31일째부터 안 됨", () => {
  assert.equal(outcome(order({ deliveredOn: "2026-11-28" }), { kind: "return", reason: "defect" }), "ok 0 불량확인중");
  assert.equal(outcome(order({ deliveredOn: "2026-11-27" }), { kind: "return", reason: "defect" }), "denied");
});

test("잘못 온 상품: 배송비는 가게가 내고, 규정에 없는 경우는 사람에게", () => {
  assert.equal(outcome(order(), { kind: "return", reason: "wrong_item", used: false }), "ok 0 반품접수");
  assert.equal(outcome(order(), { kind: "exchange", reason: "wrong_item", used: false }), "ok 0 교환접수");
  assert.equal(outcome(order(), { kind: "return", reason: "wrong_item", used: true }), "human");
  assert.equal(outcome(order({ deliveredOn: "2026-12-10" }), { kind: "return", reason: "wrong_item", used: false }), "human");
});

test("교환: 한 번만, 다른 옵션으로만", () => {
  assert.equal(outcome(order(), { kind: "exchange", ...unused, newOption: "회색" }), "ok 6000 교환접수");
  assert.equal(outcome(order(), { kind: "exchange", ...unused, newOption: "하늘색" }), "need newOption");
  assert.equal(outcome(order(), { kind: "exchange", ...unused, newOption: "금색" }), "need newOption");
  assert.equal(outcome(order({ exchangedBefore: true }), { kind: "exchange", ...unused, newOption: "회색" }), "denied");
});

test("없는 옵션은 이유와 관계없이 통과하지 못한다", () => {
  for (const reason of ["change_of_mind", "defect", "wrong_item"] as const) for (const kind of ["exchange", "return"] as const) {
    assert.equal(outcome(order(), { kind, reason, used: false, newOption: "<img src=x>" }), "need newOption", `${kind} ${reason}`);
  }
  assert.equal(outcome(order({ status: "결제완료" }), { kind: "cancel", newOption: "금색" }), "need newOption");
  assert.equal(outcome(order(), { kind: "exchange", reason: "wrong_item", used: false, newOption: "하늘색" }), "ok 0 교환접수"); // 주문한 옵션 그대로 다시 받기
});

test("마지막 날은 decide가 받아 주는 마지막 날과 같다", () => {
  const { returnUntil, defectUntil } = orderDates(order());
  assert.deepEqual([returnUntil, defectUntil], ["2027-01-01", "2027-01-24"]);
  assert.equal(decide(order(), { kind: "return", ...unused }, "2027-01-01").outcome, "ok");
  assert.equal(decide(order(), { kind: "return", ...unused }, "2027-01-02").outcome, "denied");
  assert.equal(decide(order(), { kind: "return", reason: "defect" }, "2027-01-24").outcome, "ok");
  assert.equal(decide(order(), { kind: "return", reason: "defect" }, "2027-01-25").outcome, "denied");
});

test("기한 안내: 남은 날, 마지막 날, 지난 날, 이미 교환한 주문", () => {
  assert.equal(orderGuide(order(), TODAY), "12월 25일(금)에 받았어요. 단순 변심 반품·교환은 1월 1일(금)까지예요(4일 남음). 불량 접수는 1월 24일(일)까지예요(27일 남음).");
  assert.match(orderGuide(order({ deliveredOn: "2026-12-21" }), TODAY), /12월 28일\(월\)까지예요\(오늘이 마지막 날\)/);
  assert.match(orderGuide(order({ deliveredOn: "2026-11-23", exchangedBefore: true }), TODAY), /반품은 11월 30일\(월\)에 끝났어요.*12월 23일\(수\)에 끝났어요.*교환은 이미 한 번/);
  assert.equal(orderGuide(order({ status: "반품접수" }), TODAY), "");
});

test("도착 예정일: 출고 후 1~2일, 제주는 3~5일", () => {
  assert.match(orderGuide(order({ status: "배송중", shippedOn: "2026-12-27", deliveredOn: null }), TODAY), /12월 28일\(월\)~12월 29일\(화\)에 도착.*제주·도서산간은 12월 30일\(수\)~1월 1일\(금\)/);
});

test("사기 전 계산: 금액, 2시 마감, 주말과 공휴일", () => {
  const jeju = quoteShipping("2026-12-28T13:00", true, 52_000);
  assert.deepEqual([jeju.fee, jeju.shipsOn, jeju.arrives], [3000, "2026-12-28", { from: "2026-12-31", to: "2027-01-02" }]);
  assert.match(jeju.message, /배송비는 3,000원.*기본 배송비 무료, 제주·도서산간 추가 3,000원.*55,000원/);
  assert.match(jeju.message, /12월 28일\(월\)은 오후 2시 전에 결제하면 그날 출고되고, .*1월 2일\(토\)에 도착할 예정이에요\(제주·도서산간에 더 걸리는 날을 이미 넣은 날짜\)/);
  assert.doesNotMatch(jeju.message, /13:00/); // 지금 시각이 마감처럼 읽히지 않게
  assert.doesNotMatch(quoteShipping("2026-12-28T13:00", false).message, /이미 넣은/);
  assert.equal(quoteShipping("2026-12-28T13:59", false).shipsOn, "2026-12-28");
  for (const [at, ships] of [["2026-12-28T14:00", "2026-12-29"], ["2026-12-27T10:00", "2026-12-28"], ["2027-01-01T10:00", "2027-01-04"], ["2026-12-31T14:00", "2027-01-04"]] as const) {
    const late = quoteShipping(at, false);
    assert.equal(late.shipsOn, ships, at);
    assert.match(late.message, /그날 출고되지 않아요.*다음 영업일인/);
  }
  assert.equal(quoteShipping("2027-05-04T15:00", false).shipsOn, null); // 다음 날이 공휴일인지 모르는 기간
});

test("날짜 계산: 받는 날, 확인한 날, 영업일(주말과 공휴일은 뺌)", () => {
  assert.match(calcDate("received", "2026-12-29", TODAY)!.message, /반품·교환은 1월 5일\(화\)까지예요\. 불량 접수는 1월 28일\(목\)까지예요\./);
  assert.match(calcDate("received", "2026-12-10", TODAY)!.message, /12월 17일\(목\)까지예요\(이미 지났어요\)/);
  assert.equal(calcDate("return_checked", "2027-01-04", TODAY)!.until, "2027-01-07");
  assert.equal(calcDate("return_checked", "2026-12-30", TODAY)!.until, "2027-01-05"); // 31일, (1일 쉼), 주말, 4일, 5일
  assert.equal(calcDate("days", "2026-12-28", TODAY, 30)!.until, "2027-01-27");
  assert.equal(addBusinessDays("2027-02-05", 1), "2027-02-10"); // 설 연휴와 대체 공휴일
  assert.equal(calcDate("business_days", "2027-04-29", TODAY, 5), null);
  // 받은 날을 가정한 답은 실제로 받았을 때 decide가 받아 주는 마지막 날과 같다
  const until = calcDate("received", "2026-12-25", TODAY)!.until;
  assert.equal(until, orderDates(order()).returnUntil);
});

test("불량 교환은 색상을 고르지 않는다고 말한다", () => {
  const message = (input: RequestInput): string => decide(order(), input, TODAY).message;
  assert.match(message({ kind: "exchange", reason: "defect" }), /색상이나 크기는 지금 고르지 않아요/);
  assert.doesNotMatch(message({ kind: "return", reason: "defect" }), /고르지/);
});

test("모르는 것은 정하지 않고 묻는다", () => {
  assert.equal(outcome(order(), { kind: "return" }), "need reason");
  assert.equal(outcome(order(), { kind: "return", reason: "change_of_mind" }), "need used");
});

test("받기 전이나 이미 신청한 주문은 반품할 수 없다", () => {
  for (const status of ["결제완료", "배송중", "반품접수", "교환접수", "불량확인중", "취소됨"] as const) {
    assert.equal(outcome(order({ status, deliveredOn: status === "결제완료" || status === "배송중" ? null : "2026-12-25" }), { kind: "return", ...unused }), "denied");
  }
});

test("금액 계산: 할인, 배송비, 합계의 일부를 원 단위로 센다", () => {
  const bulk = calcAmount({ items: [{ unitPrice: 12_000, count: 40 }], discountPercent: 15, partPercent: 20 });
  assert.deepEqual([bulk.total, bulk.part], [408_000, 81_600]);
  assert.equal(bulk.message, "12,000원 40개: 상품값 480,000원. 15% 할인하면 408,000원. 408,000원의 20%는 81,600원.");
  // 배송비에는 할인이 붙지 않는다
  assert.equal(calcAmount({ items: [{ unitPrice: 9_900, count: 1 }, { unitPrice: 5_000, count: 2 }], discountPercent: 10, shipping: 3_000 }).total, 20_910);
  assert.equal(calcAmount({ items: [{ unitPrice: 333, count: 1 }], partPercent: 10 }).part, 33);
  assert.equal(calcAmount({ items: [{ unitPrice: 100, count: 1 }], discountPercent: 7 }).total, 93); // 0.07을 곱하면 소수 오차가 난다
});
