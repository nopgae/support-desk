// MCP 서버. 같은 도구를 두 가지 역할로 나눠 연다.
//  - agent: 모델이 쓰는 연결. 찾기·보기·신청서 열기만 있고, 주문을 바꾸는 도구는 아예 없다.
//  - customer: 로그인한 고객의 화면이 쓰는 연결. 여기에만 confirm_request가 있다.
import { readFile } from "node:fs/promises";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { searchDocs, type DocHit } from "./docs.ts";
import { calcAmount, calcDate, decide, orderGuide, quoteShipping, type Decision, type Order, type RequestInput } from "./policy.ts";
import { search } from "./search.ts";
import { kstDate, kstTime, now, type Store } from "./store.ts";
import { mark, recordConfirm, recordRetrieval, type TraceTarget } from "./trace.ts";

export type Role = "agent" | "customer";
/** guide: 이 주문의 기한과 도착 예정일을 코드가 계산해 쓴 말 */
export type OrderView = Order & { guide: string };
export type OrdersResult = { today: string; orders: OrderView[] };
export type RequestResult = { order: OrderView; request: RequestInput; decision: Decision; note: string };
export type DocsResult = { docs: DocHit[] };
/** docs가 없으면 문서를 찾지 못한 것이고, 그때 할 일이 docs_note에 있다 */
export type FaqResult = { results: { id: string; title: string; text: string }[]; docs?: DocHit[]; docs_note?: string };
export type ConfirmResult = { order: Order; request: RequestInput; fee: number };

export const ORDER_CARD = "ui://pogeun/order-card.html";
export const REQUEST_FORM = "ui://pogeun/request-form.html";

// 모델에게 주는 다음 할 일. 화면에 실제로 보이는 것과 같아야 한다(확정 버튼은 ok일 때만 있다).
const NOTE: Record<Decision["outcome"], string> = {
  ok: "신청서는 이미 고객 화면에 떠 있습니다. 아직 접수되지 않았습니다. 고객이 화면의 신청서를 보고 직접 확정 버튼을 눌러야 접수됩니다.",
  need_info: "신청서는 이미 고객 화면에 떠 있습니다. 빠진 내용은 고객이 그 신청서에서 고르고, 다 고르면 확정 버튼이 나옵니다. 화면의 신청서에서 골라 달라고 하세요. 신청서를 띄워 주겠다고 하거나, 말로 알려 줘야 열린다고 하지 마세요. 아직 접수되지 않았습니다.",
  denied: "신청할 수 없어 확정 버튼이 없습니다. decision.message의 이유를 알려 주세요.",
  human: "규정에 없는 경우라 확정 버튼이 없습니다. 된다 안 된다 말하지 말고, 상담 시간(평일 10시~17시, 점심 12시~13시)에 상담원에게 확인하라고 안내하세요.",
};
const REFUND = " 환불은 반품 상품이 도착하고 확인한 뒤 영업일 3일 안입니다. 환불받을 금액을 계산하는 규칙은 안내에 없습니다. 문서에는 받은 사은품을 함께 보내지 않으면 그 가격을 뺀다는 것만 있습니다.";
const NO_DOCS = "지금은 문서를 찾을 수 없습니다. 아는 것처럼 답하지 말고, 잠시 뒤 다시 묻거나 상담 시간에 상담원에게 확인하라고 안내하세요.";
// 계산 결과의 도착일만 보고 '추가 기간은 없다'고 한 뒤 문서의 지연 공지를 전해, 한 답 안에서 말이 어긋난 적이 있다
const NOT_COUNTED = "도착일은 보통 상품 기준입니다. 토퍼의 배송 기간과 눈 때문에 생긴 지역별 지연은 들어 있지 않습니다. 지역이나 토퍼를 물었으면 search_docs로 확인한 뒤, 지연까지 넣어 한 가지로 답하세요. 여기에 없다고 '추가 기간이 없다'고 말하지 마세요.";
/** Claude Code가 도구를 부를 때 함께 보내는 호출 번호. 기록에서 검색을 그 도구 밑에 놓는 데만 쓴다. */
const CALL_ID = "claudecode/toolUseId";
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const ok = (data: object): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: { ...data } });
const fail = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });

const orderId = z.string().max(20).describe("주문번호. 예: P-1001");
const reason = z.enum(["change_of_mind", "defect", "wrong_item"]).describe("change_of_mind 단순 변심, defect 불량, wrong_item 잘못 온 상품");
const used = z.boolean().describe("포장을 뜯어 사용했으면 true");
const newOption = z.string().max(40).describe("교환할 때 새로 받을 색상·크기. 주문의 options 중 하나");

export function createServer(store: Store, customer: string, role: Role, trace?: TraceTarget): McpServer {
  const server = new McpServer({ name: "pogeun-shop", version: "0.1.0" });
  const view = (order: Order): OrderView => ({ ...order, guide: orderGuide(order, kstDate(now())) });

  const findDocs = async (query: string, callId: unknown): Promise<DocHit[] | undefined> => {
    const from = mark();
    try {
      const docs = await searchDocs(query, store.orders(customer).map((o) => o.product));
      recordRetrieval(trace, callId, "docs", from, docs);
      return docs;
    } catch (error) {
      recordRetrieval(trace, callId, "docs", from, error as Error);
      console.error(`문서 검색 실패: ${(error as Error).message}`);
      return undefined;
    }
  };

  server.registerTool(
    "search_faq",
    {
      title: "가게 정책 찾기",
      description: "포근상점의 배송, 배송비, 취소, 반품, 교환, 불량, 환불, 세탁, 상담 시간 안내를 찾는다. 같은 말로 찾은 가게 문서도 docs에 함께 준다. 한 번에 한 주제씩 짧게 찾는다. results와 docs가 다르면 results가 맞다.",
      inputSchema: z.object({ query: z.string().min(1).max(200).describe("찾을 내용") }),
      annotations: READ_ONLY,
    },
    // 안내만 보고 '적혀 있지 않다'고 하는 일이 없게 문서도 늘 함께 준다. 모델이 두 번째 검색을 잊어도 된다
    async ({ query }, ctx) => {
      const docs = await findDocs(query, ctx.mcpReq._meta?.[CALL_ID]);
      const from = mark();
      const results = search(query);
      recordRetrieval(trace, ctx.mcpReq._meta?.[CALL_ID], "faq", from, results);
      return ok({ results: results.map(({ id, title, text }) => ({ id, title, text })), ...(docs ? { docs } : { docs_note: NO_DOCS }) } satisfies FaqResult);
    },
  );

  server.registerTool(
    "search_docs",
    {
      title: "가게 문서 찾기",
      description: "가게 문서에서 상품의 소재·무게·크기·가격, 관리 방법, 결제 수단, 쿠폰·적립금·회원, 선물 포장, 운송장 조회, 배송지 변경, 반품 보내는 방법, 배송 지연 같은 공지, 전시장, 대량 구매를 찾는다. 질문과 관계없는 문서도 항상 함께 나온다. 글 안에 답이 있는지 직접 읽고 판단한다. note가 있으면 따른다.",
      inputSchema: z.object({ query: z.string().trim().min(1).max(200).describe("찾을 내용. 상품 이름을 알면 넣는다") }),
      annotations: READ_ONLY,
    },
    async ({ query }, ctx) => {
      const docs = await findDocs(query, ctx.mcpReq._meta?.[CALL_ID]);
      return docs ? ok({ docs } satisfies DocsResult) : fail(NO_DOCS);
    },
  );

  server.registerTool(
    "calc_date",
    {
      title: "날짜 계산",
      description: "주문의 guide에 없는 날짜를 센다. 아직 받지 않았거나 '받는다면', '도착한다면'처럼 가정한 날짜의 마지막 날을 물을 때 쓴다.",
      inputSchema: z.object({
        rule: z.enum(["received", "return_checked", "days", "business_days"]).describe("received 상품을 받은 날 기준 반품·교환·불량 접수 마지막 날. return_checked 반품 상품이 도착해 확인이 끝난 날 기준 환불 마지막 날. days 며칠 뒤. business_days 영업일로 며칠 뒤"),
        from: z.iso.date().describe("기준이 되는 날. 예: 2026-12-29"),
        count: z.number().int().min(0).max(400).optional().describe("days나 business_days일 때 더할 날 수. 안내나 문서에 적힌 수만 쓴다"),
      }),
      annotations: READ_ONLY,
    },
    async ({ rule, from, count }) => {
      if (count === undefined && (rule === "days" || rule === "business_days")) return fail("더할 날 수(count)가 필요합니다.");
      const result = calcDate(rule, from, kstDate(now()), count);
      return result ? ok(result) : fail("공휴일을 확인할 수 없는 기간이라 날짜를 셀 수 없습니다. '영업일 며칠'이라고만 말하세요.");
    },
  );

  server.registerTool(
    "calc_amount",
    {
      title: "금액 계산",
      description: "새로 살 때 여러 개의 값, 할인된 값, 배송비를 더한 값, 계약금이나 적립금처럼 합계의 몇 %인 금액을 계산한다. 가격과 할인율은 문서에서 먼저 찾는다. 환불받을 금액에는 쓰지 않는다. 지난 주문을 더해 회원 등급을 따지는 데도 쓰지 않는다. 등급을 정하는 구매 금액은 여기서 볼 수 없다.",
      inputSchema: z.object({
        items: z.array(z.object({ unit_price: z.number().int().min(0).max(10_000_000).describe("문서에 적힌 하나의 정가(원)"), count: z.number().int().min(1).max(10_000) })).min(1).max(20),
        discount_percent: z.number().int().min(0).max(100).optional().describe("모든 상품에 똑같이 적용되는 할인율. 문서에 적힌 것만 쓴다"),
        shipping: z.number().int().min(0).max(1_000_000).optional().describe("quote_shipping이나 안내에 나온 배송비(원). 물었을 때만"),
        part_percent: z.number().int().min(0).max(100).optional().describe("합계의 몇 %를 함께 알고 싶을 때. 예: 계약금 비율, 적립률"),
      }),
      annotations: READ_ONLY,
    },
    async ({ items, discount_percent, shipping, part_percent }) => ok(calcAmount({ items: items.map((i) => ({ unitPrice: i.unit_price, count: i.count })), discountPercent: discount_percent, shipping, partPercent: part_percent })),
  );

  server.registerTool(
    "quote_shipping",
    {
      title: "배송비·도착일 계산",
      description: "새로 살 때의 배송비, 당일 출고 여부, 도착 예정일을 계산한다. 이미 산 주문은 lookup_orders를 쓴다. 토퍼의 배송 기간과 지역별 배송 지연은 여기 들어 있지 않으니 search_docs로 찾는다.",
      inputSchema: z.object({
        amount: z.number().int().min(0).max(100_000_000).optional().describe("상품값 합계(원). 금액을 말하지 않았으면 비운다. '5만 원 넘으면'은 50000"),
        remote: z.boolean().describe("제주나 도서산간이면 true"),
        pay_at: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/).optional().describe("결제할 한국 날짜와 시각. 예: 2026-12-28T15:00. 말하지 않았으면 비운다(지금)"),
      }),
      annotations: READ_ONLY,
    },
    async ({ amount, remote, pay_at }) => ok({ ...quoteShipping(pay_at ?? kstTime(now()), remote, amount), note: NOT_COUNTED }),
  );

  registerAppTool(
    server,
    "lookup_orders",
    {
      title: "내 주문 보기",
      description: "지금 상담 중인 고객의 주문과 배송 상태를 본다. guide에 그 주문의 반품·교환·불량 접수 마지막 날과 도착 예정일이 계산돼 있다. 주문번호를 비우면 전체를 보여 준다. 고객이 상품 이름만 말했을 때도 이 도구로 주문번호를 찾는다.",
      inputSchema: z.object({ order_id: orderId.optional() }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: ORDER_CARD } },
    },
    async ({ order_id }) => {
      const orders = store.orders(customer).filter((o) => !order_id || o.id === order_id);
      return orders.length ? ok({ today: kstDate(now()), orders: orders.map(view) } satisfies OrdersResult) : fail(`${order_id ?? ""} 주문을 이 고객의 주문에서 찾을 수 없습니다.`);
    },
  );

  // 신청서를 여는 도구. 되는지와 배송비를 계산해 돌려줄 뿐, 아무것도 바꾸지 않는다.
  const preview = (id: string, request: RequestInput): CallToolResult => {
    const order = store.order(customer, id);
    // 불량은 상담원이 본 뒤에 교환이 정해지므로, 고른 옵션을 받아 두면 정해진 것처럼 보인다
    if (request.reason === "defect") request = { ...request, newOption: undefined };
    if (!order) return fail(`${id} 주문을 이 고객의 주문에서 찾을 수 없습니다.`);
    const decision = decide(order, request, kstDate(now()));
    return ok({ order: view(order), request, decision, note: NOTE[decision.outcome] + (decision.outcome === "ok" && decision.nextStatus === "반품접수" ? REFUND : "") } satisfies RequestResult);
  };

  registerAppTool(
    server,
    "request_cancel",
    {
      title: "취소 신청서 열기",
      description: "주문 취소 신청서를 고객 화면에 띄운다. 이 도구만으로 취소되지 않는다.",
      inputSchema: z.object({ order_id: orderId }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: REQUEST_FORM } },
    },
    async ({ order_id }) => preview(order_id, { kind: "cancel" }),
  );

  registerAppTool(
    server,
    "request_return",
    {
      title: "반품·교환 신청서 열기",
      description: "반품이나 교환 신청서를 고객 화면에 띄우고, 되는지와 배송비를 계산한다. 어느 주문인지 정해졌을 때 부른다. 이유나 사용 여부를 모르면 비워 둔다. 이 도구만으로 접수되지 않는다.",
      inputSchema: z.object({ order_id: orderId, kind: z.enum(["return", "exchange"]).describe("return 반품, exchange 교환"), reason: reason.optional(), used: used.optional(), new_option: newOption.optional() }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: REQUEST_FORM } },
    },
    async ({ order_id, kind, reason, used, new_option }) => preview(order_id, { kind, reason, used, newOption: new_option }),
  );

  if (role === "customer") {
    registerAppTool(
      server,
      "confirm_request",
      {
        title: "신청 확정",
        description: "고객이 신청을 확정했을 때 화면이 부른다. 호스트는 부르기 전에 고객에게 직접 확인받아야 한다.",
        inputSchema: z.object({
          order_id: orderId, kind: z.enum(["cancel", "return", "exchange"]), reason: reason.optional(), used: used.optional(), new_option: newOption.optional(),
          shown_fee: z.number().int().describe("화면에 보여 준 배송비"),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        _meta: { ui: { visibility: ["app"] } },
      },
      async ({ order_id, kind, reason, used, new_option, shown_fee }) => {
        const request: RequestInput = { kind, reason, used, newOption: new_option };
        const from = mark();
        let errorType: string | undefined = "exception";
        let result: ReturnType<Store["confirm"]>;
        try {
          result = store.confirm(customer, order_id, request, shown_fee);
          errorType = result.ok ? undefined : "refused";
        } finally {
          recordConfirm(trace, from, errorType);
        }
        return result.ok ? ok({ order: result.order, request, fee: shown_fee } satisfies ConfirmResult) : fail(result.message);
      },
    );
  }

  for (const uri of [ORDER_CARD, REQUEST_FORM]) {
    const file = new URL(`../dist/${uri.split("/").pop()}`, import.meta.url);
    registerAppResource(server, uri, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await readFile(file, "utf8"), _meta: { ui: { prefersBorder: false } } }],
    }));
  }
  return server;
}
