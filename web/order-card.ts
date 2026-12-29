import "./base.css";
import "./order-card.css";
import type { OrderView, OrdersResult } from "../src/mcp.ts";
import { connectHost, day, h, picture, statusPill, won } from "./shared.ts";

const root = document.getElementById("root")!;

function steps(order: OrderView): HTMLElement {
  const step = (name: string, date: string | null): HTMLElement =>
    h("li", { className: date ? "done" : "" }, h("b", {}, name), date ? day(date) : "아직");
  return h("ol", { className: "steps" }, step("주문", order.orderedOn), step("출고", order.shippedOn), step("받음", order.deliveredOn));
}

/** 버튼은 주문을 바꾸지 않는다. 고객 대신 대화창에 말을 적어 줄 뿐이다. */
function actions(order: OrderView): HTMLElement | false {
  const ask = (label: string, text: string): HTMLButtonElement => {
    const button = h("button", { className: "button", type: "button" }, label);
    button.setAttribute("aria-label", `${order.product} ${label}`);
    button.onclick = () => void app.sendMessage({ role: "user", content: [{ type: "text", text }] });
    return button;
  };
  const name = `${order.id} ${order.product}`;
  if (order.status === "결제완료") return h("div", { className: "actions" }, ask("취소", `${name} 주문을 취소하고 싶어요`));
  if (order.status === "배송완료") return h("div", { className: "actions" }, ask("반품", `${name} 반품하고 싶어요`), ask("교환", `${name} 교환하고 싶어요`));
  return false;
}

function render(data: unknown, error?: string): void {
  root.removeAttribute("aria-busy");
  if (error) return root.replaceChildren(h("div", { className: "label-body" }, error));
  const { orders } = data as OrdersResult;
  const single = orders.length === 1;
  const newest = [...orders].sort((a, b) => b.orderedOn.localeCompare(a.orderedOn));
  root.replaceChildren(h("div", { className: "label-body" },
    h("h1", {}, single ? "주문 내용" : `내 주문 ${orders.length}건`),
    h("ul", { className: "orders" }, ...newest.map((order) => h("li", {},
      h("div", { className: "row" }, picture(order), h("div", { className: "info" },
        h("h2", { className: "name" }, order.product, statusPill(order.status)),
        h("p", {}, `${order.option}, ${won(order.paid)}`),
        h("p", { className: "sub" }, `${order.id}${single ? "" : `, ${day(order.orderedOn)} 주문`}`)),
        !single && actions(order)),
      single && steps(order),
      single && !!order.guide && h("p", { className: "guide" }, order.guide),
      single && actions(order)))),
  ));
}

const app = await connectHost("order-card", render);
