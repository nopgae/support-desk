import "./base.css";
import "./request-form.css";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ConfirmResult, RequestResult } from "../src/mcp.ts";
import type { Reason, RequestInput } from "../src/policy.ts";
import { connectHost, h, picture, REASON_TEXT, statusPill, won, WORD } from "./shared.ts";

const root = document.getElementById("root")!;
const REASONS = Object.entries(REASON_TEXT) as [Reason, string][];
const body = (...children: (Node | string | false | undefined)[]): void => {
  root.removeAttribute("aria-busy");
  root.replaceChildren(h("div", { className: "label-body" }, ...children.filter((c) => c !== false && c !== undefined)));
};
const errorText = (r: CallToolResult): string => r.content.find((c) => c.type === "text")?.text ?? "처리하지 못했어요.";

function choices<T extends string>(title: string, name: string, items: [T, string][], picked: T | undefined, onPick: (value: T) => void): HTMLElement {
  return h("fieldset", {}, h("legend", {}, title), h("div", { className: "choices" }, ...items.map(([value, text]) => {
    const input = h("input", { type: "radio", name, value, checked: value === picked });
    input.onchange = () => onPick(value);
    return h("label", {}, input, text);
  })));
}

/** 고객이 고른 것이 바뀌면 서버에 다시 물어본다. 되는지와 배송비는 화면이 계산하지 않는다. */
async function refresh(orderId: string, request: RequestInput, focus: string): Promise<void> {
  const { kind, reason, used, newOption } = request;
  root.setAttribute("aria-busy", "true");
  try {
    const result = await app.callServerTool({ name: "request_return", arguments: { order_id: orderId, kind, reason, used, new_option: newOption } });
    if (result.isError) throw new Error(errorText(result));
    render(result.structuredContent);
    root.querySelector<HTMLInputElement>(focus)?.focus();
  } catch (e) {
    showError(e);
  }
}

function showError(e: unknown): void {
  root.removeAttribute("aria-busy");
  const slot = root.querySelector("#error");
  if (slot) slot.textContent = e instanceof Error ? e.message : "처리하지 못했어요. 다시 눌러 주세요.";
}

function render(data: unknown, error?: string): void {
  if (error) return body(error);
  const { order, request, decision } = data as RequestResult;
  const word = WORD[request.kind];
  const pick = (change: Partial<RequestInput>, focus: string): void => void refresh(order.id, { ...request, ...change }, focus);
  const isReturn = request.kind !== "cancel";
  // 이유를 바꾸면 되는 경우가 있으므로, 받은 상품이면 거절된 뒤에도 고를 수 있게 둔다
  const canChoose = isReturn && order.status === "배송완료";
  const button = h("button", { className: "button primary confirm", type: "submit" });

  const form = h("form", {},
    canChoose && choices("무엇을 할까요?", "kind", [["return", "반품"], ["exchange", "교환"]], request.kind, (kind) => pick({ kind }, `[value=${kind}]`)),
    canChoose && choices("이유", "reason", REASONS, request.reason, (reason) => pick({ reason }, `[value=${reason}]`)),
    canChoose && !!request.reason && request.reason !== "defect" && choices("포장을 뜯어 사용했나요?", "used", [["no", "아니요"], ["yes", "사용했어요"]],
      request.used === undefined ? undefined : request.used ? "yes" : "no", (used) => pick({ used: used === "yes" }, `[name=used][value=${used}]`)),
    canChoose && request.kind === "exchange" && ((request.reason === "change_of_mind" && request.used === false) || (decision.outcome === "need_info" && decision.missing.includes("newOption"))) && choices("받고 싶은 옵션", "option",
      order.options.filter((o) => o !== order.option).map((o) => [o, o]), request.newOption, (newOption) => pick({ newOption }, `[value="${newOption}"]`)),
    h("div", { className: `verdict ${decision.outcome}` },
      decision.outcome === "ok" && h("p", { className: "fee" }, "낼 배송비", h("strong", {}, won(decision.fee))),
      h("p", {}, decision.message),
      decision.outcome === "human" && h("p", {}, "상담 시간은 평일 10시~17시예요(점심 12시~13시).")),
    decision.outcome === "ok" && h("div", {}, button, h("p", { className: "hint" }, "누르면 한 번 더 확인해요. 그 전에는 아무것도 바뀌지 않아요.")),
    h("p", { id: "error", className: "error" }),
  );
  form.querySelector(".verdict")!.setAttribute("role", "status");
  form.querySelector("#error")!.setAttribute("role", "alert");

  if (decision.outcome === "ok") {
    const { fee } = decision;
    const idle = request.kind === "cancel" ? "주문 취소 확정" : fee ? `배송비 ${won(fee)} 확인, ${word} 신청 확정` : `${word} 신청 확정`;
    button.textContent = idle;
    form.onsubmit = async (event) => {
      event.preventDefault();
      button.disabled = true;
      button.textContent = "처리하는 중";
      try {
        const { kind, reason, used, newOption } = request;
        const result = await app.callServerTool({ name: "confirm_request", arguments: { order_id: order.id, kind, reason, used, new_option: newOption, shown_fee: fee } },
          { timeout: 10 * 60_000 }); // 상담 화면이 고객에게 확인받는 시간까지
        if (result.isError) throw new Error(errorText(result));
        renderDone(result.structuredContent as unknown as ConfirmResult);
      } catch (e) {
        button.disabled = false;
        button.textContent = idle;
        showError(e);
      }
    };
  }

  body(
    h("h1", {}, `${word} 신청서`),
    h("div", { className: "row" }, picture(order), h("div", {},
      h("h2", { className: "product" }, order.product), h("p", {}, `${order.option}, ${won(order.paid)}`), h("p", { className: "sub" }, order.id, " ", statusPill(order.status)))),
    canChoose && h("p", { className: "sub" }, order.guide),
    form,
  );
}

function renderDone({ order, request, fee }: ConfirmResult): void {
  const next = order.status === "취소됨" ? "결제 취소는 카드사에 따라 더 걸릴 수 있어요."
    : order.status === "불량확인중" ? "상담원에게 불량 사진을 보내 주세요. 확인한 뒤 교환이나 환불을 안내해요."
    : order.status === "반품접수" ? "상품이 도착하면 확인한 뒤 영업일 3일 안에 환불해요."
    : "궁금한 점은 상담 시간(평일 10시~17시)에 물어봐 주세요.";
  const row = (name: string, value: string): Node[] => [h("dt", {}, name), h("dd", {}, value)];
  const title = h("h1", { tabIndex: -1 }, order.status === "취소됨" ? "주문을 취소했어요" : order.status === "불량확인중" ? "불량을 접수했어요" : `${WORD[request.kind]} 신청을 접수했어요`);
  body(h("div", { className: "done" }, title,
    h("dl", {}, ...row("상품", `${order.product} ${order.option}`), ...(request.kind === "exchange" && request.newOption ? row("바꿀 옵션", request.newOption) : []), ...row("주문번호", order.id), ...row("지금 상태", order.status), ...row("낼 배송비", won(fee))),
    h("p", {}, next)));
  title.focus();
}

const app = await connectHost("request-form", render);
