import assert from "node:assert/strict";
import { test } from "node:test";
import { annotate, searchDocs } from "../src/docs.ts";
import { docsReady, type RawDoc } from "../src/search-process.ts";

const doc = (id: string, title: string, date = "2026-03-01", outdated = false): RawDoc => ({ id, title, date, outdated, text: `${id} 본문` });

test("끝난 행사 공지는 버리고, 앞의 네 개만 준다", () => {
  const found = ["ret-07", "a", "note-02", "b", "c", "d", "e"].map((id) => doc(id, id));
  assert.deepEqual(annotate(found, []).map((d) => d.id), ["a", "b", "c", "d"]);
});

test("옛 상품 문서에는 언제 산 것에 맞는지 적고, 새 버전을 함께 준다", () => {
  const found = [doc("old", "든든 토퍼", "2025-02-01", true), doc("a", "a"), doc("b", "b"), doc("c", "c"), doc("new", "든든 토퍼", "2026-04-10")];
  const hits = annotate(found, []);
  assert.deepEqual(hits.map((d) => d.id), ["old", "a", "b", "c", "new"]);
  assert.match(hits[0]!.note!, /옛 버전.*2026-04-10 전에 산/);
  assert.match(hits[4]!.note!, /2026-04-10부터 파는 지금 버전/);
  assert.equal(hits[1]!.note, undefined);
});

test("주문한 상품과 이름만 비슷한 상품은 다른 상품이라고 적는다", () => {
  const [goose, summer] = annotate([doc("x", "구름 구스 이불"), doc("y", "물결 여름 이불")], ["구름 이불", "메밀 베개"]);
  assert.match(goose!.note!, /'구름 이불'와는 .*별개의 상품/);
  assert.equal(summer!.note, undefined);
});

test("실제 검색: 동시에 물어도 답이 섞이지 않고, 옛 규정과 끝난 행사가 나오지 않는다", { skip: !docsReady && "파이썬이나 모델이 없음" }, async () => {
  const [pillow, returns, coupon] = await Promise.all([searchDocs("깃든 구스 베개 높이", []), searchDocs("작년 12월에 산 이불 반품 기간 30일", []), searchDocs("쿠폰 여러 장\n같이 쓰기", [])]);
  assert.equal(pillow[0]!.id, "pillow-05");
  assert.ok(returns.some((d) => d.id === "ret-01") && !returns.some((d) => ["ret-04", "ret-07"].includes(d.id)));
  assert.ok(coupon.some((d) => d.id === "mem-04"));
});
