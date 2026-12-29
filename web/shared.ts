// 화면 두 개가 함께 쓰는 것: 요소 만들기, 돈·날짜 쓰기, 상품 그림, 상태 표시, 호스트 연결
import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import type { Order, OrderStatus, Reason, RequestKind } from "../src/policy.ts";

export const WORD: Record<RequestKind, string> = { cancel: "취소", return: "반품", exchange: "교환" };
export const REASON_TEXT: Record<Reason, string> = { change_of_mind: "마음이 바뀌었어요", defect: "불량이에요", wrong_item: "다른 상품이 왔어요" };

type Child = Node | string | false | undefined;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Omit<HTMLElementTagNameMap[K], "style">> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.filter((c): c is Node | string => c !== false && c !== undefined));
  return el;
}

export const won = (n: number): string => `${n.toLocaleString("ko-KR")}원`;
export const day = (date: string): string => { const [, m, d] = date.split("-"); return `${Number(m)}월 ${Number(d)}일`; };

export function statusPill(status: OrderStatus): HTMLElement {
  const tone = status === "취소됨" ? "off" : status === "배송완료" ? "good" : status === "결제완료" || status === "배송중" ? "" : "wait";
  return h("span", { className: `status ${tone}` }, status);
}

/** 상품 종류와 색으로 그린 그림. 사진 대신 쓴다. */
export function picture(order: Order): SVGSVGElement {
  const color = order.option.includes("하늘") ? "#a9c8ea" : order.option.includes("회색") ? "#b5bcc7" : "#efe6d2";
  const pillow = /베개/.test(order.product);
  const shape = pillow
    ? `<path d="M11 21q19-6 38 0 5 1 4 6-3 7 0 14 1 5-4 6-19 5-38 0-5-1-4-6 3-7 0-14-1-5 4-6z" fill="${color}" stroke="#15233a" stroke-width="1.5"/><path d="M17 27q13-3 26 0" fill="none" stroke="#15233a" stroke-opacity=".35" stroke-width="1.5" stroke-linecap="round"/>`
    : `<path d="M9 38q0-4 4-4h34q4 0 4 4v9H9z" fill="${color}" stroke="#15233a" stroke-width="1.5"/><path d="M9 29q0-4 4-4h34q4 0 4 4v7H9z" fill="${color}" stroke="#15233a" stroke-width="1.5"/><path d="M9 20q0-5 5-5h32q5 0 5 5v7H9z" fill="${color}" stroke="#15233a" stroke-width="1.5"/><path d="M20 15v12M30 15v12M40 15v12M20 27v9M30 27v9M40 27v9M20 36v11M30 36v11M40 36v11" stroke="#15233a" stroke-opacity=".25"/>`;
  const svg = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60">${shape}</svg>`, "image/svg+xml").documentElement as unknown as SVGSVGElement;
  svg.classList.add("thumb");
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

/** 호스트(상담 화면)와 연결한다. 도구 결과가 오면 onResult를 부른다. */
export async function connectHost(name: string, onResult: (data: unknown, error?: string) => void): Promise<App> {
  const app = new App({ name, version: "0.1.0" });
  app.ontoolresult = (result) => {
    const text = result.content?.find((c) => c.type === "text")?.text;
    if (result.isError) onResult(undefined, text ?? "불러오지 못했어요.");
    else onResult(result.structuredContent);
  };
  app.onhostcontextchanged = (ctx) => { if (ctx.theme) applyDocumentTheme(ctx.theme); };
  await app.connect();
  const theme = app.getHostContext()?.theme;
  if (theme) applyDocumentTheme(theme);
  return app;
}
