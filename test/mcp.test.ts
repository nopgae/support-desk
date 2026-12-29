import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Client, InMemoryTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { confirmedNotice } from "../src/agent.ts";
import { createServer, type FaqResult, type OrdersResult, type RequestResult, type Role } from "../src/mcp.ts";
import type { ShippingQuote } from "../src/policy.ts";
import { search } from "../src/search.ts";
import { Store } from "../src/store.ts";

process.env.SEARCH_SOCKET = "/없는/검색"; // 여기서는 파이썬을 띄우지 않는다. 진짜 검색은 docs.test.ts에서 본다

const TODAY = "2026-12-28";
process.env.SHOP_NOW = `${TODAY}T15:10:00+09:00`;

const clients: Client[] = [];
after(() => Promise.all(clients.map((c) => c.close())));

async function connect(role: Role, store = new Store(":memory:")): Promise<{ client: Client; store: Store }> {
  if (!store.orders("C1").length) store.seed(TODAY);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(store, "C1", role).connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  clients.push(client);
  return { client, store };
}
const call = (client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> => client.callTool({ name, arguments: args }) as Promise<CallToolResult>;
const confirmCancel = { order_id: "P-1001", kind: "cancel", shown_fee: 0 };

test("모델 연결에는 확정 도구가 없고, 이름을 알고 불러도 거절된다", async () => {
  const { client, store } = await connect("agent");
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.deepEqual(names, ["search_faq", "search_docs", "calc_date", "calc_amount", "quote_shipping", "lookup_orders", "request_cancel", "request_return"]);
  await assert.rejects(call(client, "confirm_request", confirmCancel), /confirm_request/);
  await call(client, "request_cancel", { order_id: "P-1001" });
  assert.equal(store.order("C1", "P-1001")!.status, "결제완료");
});

test("실제로 띄운 stdio 서버도 확정을 거절하고 파일의 주문이 그대로다", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "desk-")), "shop.sqlite");
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["src/stdio.ts", "--role", "customer"], env: { ...process.env as Record<string, string>, SHOP_DB: path, SHOP_ROLE: "customer" } }));
  clients.push(client);
  await assert.rejects(call(client, "confirm_request", confirmCancel), /confirm_request/);
  assert.equal(new Store(path).order("C1", "P-1001")!.status, "결제완료");
});

test("고객 연결에서 확정하면 한 번만 바뀐다", async () => {
  const { client, store } = await connect("customer");
  const tool = (await client.listTools()).tools.find((t) => t.name === "confirm_request")!;
  assert.deepEqual((tool._meta?.ui as { visibility: string[] }).visibility, ["app"]);
  assert.ok(!(await call(client, "confirm_request", confirmCancel)).isError);
  assert.equal(store.order("C1", "P-1001")!.status, "취소됨");
  assert.ok((await call(client, "confirm_request", confirmCancel)).isError);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM confirmations").get()!.n, 1);
});

test("화면과 금액이 다르거나, 규정상 안 되거나, 남의 주문이면 확정해도 안 바뀐다", async () => {
  const { client, store } = await connect("customer");
  const before = JSON.stringify([store.orders("C1"), store.orders("C2")]);
  const base = { kind: "return", reason: "change_of_mind", used: false };
  for (const args of [
    { ...base, order_id: "P-1003", shown_fee: 0 },
    { ...base, order_id: "P-1004", shown_fee: 6000 },
    { ...base, order_id: "P-2001", shown_fee: 6000 },
    { order_id: "P-1003", kind: "return", shown_fee: 0 },
    { order_id: "P-1003", kind: "exchange", reason: "wrong_item", used: false, new_option: "<img src=x onerror=alert(1)>", shown_fee: 0 },
    { order_id: "P-1004", kind: "exchange", reason: "defect", new_option: "금색", shown_fee: 0 },
  ]) assert.ok((await call(client, "confirm_request", args)).isError, JSON.stringify(args));
  assert.equal(JSON.stringify([store.orders("C1"), store.orders("C2")]), before);
});

test("남의 주문은 없는 주문과 똑같이 보인다", async () => {
  const { client } = await connect("agent");
  const text = async (id: string): Promise<string> => JSON.stringify((await call(client, "lookup_orders", { order_id: id })).content).replace(id, "");
  assert.equal(await text("P-2001"), await text("P-9999"));
});

test("도구 결과가 화면 주소와 함께 온다", async () => {
  const { client } = await connect("agent");
  const tools = (await client.listTools()).tools;
  assert.equal((tools.find((t) => t.name === "lookup_orders")!._meta?.ui as { resourceUri: string }).resourceUri, "ui://pogeun/order-card.html");
  const result = await call(client, "request_return", { order_id: "P-1003", kind: "return", reason: "change_of_mind", used: false });
  assert.equal((result.structuredContent as { decision: { fee: number } }).decision.fee, 6000);
});

test("기한, 도착일, 배송비는 도구 결과에 계산돼 온다", async () => {
  const { client } = await connect("agent");
  const orders = (await call(client, "lookup_orders", {})).structuredContent as OrdersResult;
  assert.match(orders.orders.find((o) => o.id === "P-1003")!.guide, /1월 1일\(금\)까지/);
  const form = (await call(client, "request_return", { order_id: "P-1003", kind: "return", reason: "change_of_mind", used: false })).structuredContent as RequestResult;
  assert.match(form.order.guide, /1월 1일\(금\)까지/);
  assert.match(form.note, /영업일 3일/);
  const open = (await call(client, "request_return", { order_id: "P-1003", kind: "return" })).structuredContent as RequestResult;
  assert.match(open.note, /이미 고객 화면에 떠 있습니다.*신청서에서 고르고/);
  const quote = (await call(client, "quote_shipping", { amount: 40_000, remote: true })).structuredContent as ShippingQuote;
  assert.deepEqual([quote.fee, quote.shipsOn], [6000, "2026-12-29"]); // 시각을 비우면 지금(오후 3시 10분)
  assert.ok((await call(client, "quote_shipping", { remote: false, pay_at: "금요일 3시" })).isError);
});

test("문서 검색이 꺼져 있으면 그렇다고 알리고, 안내와 계산은 그대로 된다", async () => {
  const { client } = await connect("agent");
  assert.match(JSON.stringify(await call(client, "search_docs", { query: "쿠폰" })), /지금은 문서를 찾을 수 없습니다.*"isError":true/);
  const faq = (await call(client, "search_faq", { query: "반품 배송비" })).structuredContent as FaqResult;
  assert.ok(faq.results.length && faq.docs_note && !faq.docs);
  const amount = (await call(client, "calc_amount", { items: [{ unit_price: 10_000, count: 3 }], discount_percent: 5 })).structuredContent as { total: number };
  assert.equal(amount.total, 28_500);
  assert.ok((await call(client, "calc_amount", { items: [{ unit_price: 10_000, count: 0 }] })).isError);
});

test("확정한 사실을 모델에게 알릴 말로 만든다. 이미 알린 것은 다시 주지 않는다", async () => {
  const { client, store } = await connect("customer");
  assert.deepEqual(store.confirmations("C1", 0), []);
  await call(client, "confirm_request", { order_id: "P-1003", kind: "exchange", reason: "change_of_mind", used: false, new_option: "하늘색 킹", shown_fee: 6000 });
  const [first] = store.confirmations("C1", 0);
  assert.equal(confirmedNotice(first!), "고객이 P-1003 사계절 이불 교환 (하늘색 킹) 신청을 확정해 접수가 끝났습니다. 지금 상태는 '교환접수'입니다. 고객이 낼 배송비는 6,000원입니다.");
  assert.deepEqual(store.confirmations("C1", first!.n), []);
  assert.deepEqual(store.confirmations("C2", 0), []);
});

test("검색: 맞는 글이 먼저 나오고, 겹치는 말이 없으면 비어 있다", () => {
  assert.equal(search("베개 솜 빨아도 돼요?")[0]?.id, "F9");
  assert.deepEqual(search("zzz"), []);
});
