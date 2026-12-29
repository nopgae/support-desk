// 상담 화면. MCP Apps의 '호스트' 역할: 도구에 딸린 ui:// 화면을 sandbox에 띄우고 메시지를 이어 준다.
import "./base.css";
import "./host.css";
import { Client, StreamableHTTPClientTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { AppBridge, getToolUiResourceUri, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { AgentEvent } from "../src/agent.ts";
import type { ConfirmResult, FaqResult, RequestResult } from "../src/mcp.ts";
import { h, REASON_TEXT, won, WORD } from "./shared.ts";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const log = $("log");
const input = $<HTMLTextAreaElement>("text");
const SANDBOX = `${location.protocol}//${location.hostname}:${Number(location.port) + 1}/sandbox.html`;
const SUGGESTIONS = ["사계절 이불 반품하고 싶어요", "방금 주문한 구름 이불 취소할래요", "제주도로 보내면 배송비가 얼마예요?", "베개 솜은 빨아도 돼요?"];

const client = new Client({ name: "support-desk-host", version: "0.1.0" });
const ready = client.connect(new StreamableHTTPClientTransport(new URL("/mcp", location.href)))
  .then(() => client.listTools())
  .then(({ tools }) => new Map(tools.map((tool) => [tool.name, getToolUiResourceUri(tool)])));

function add<T extends HTMLElement>(el: T): T {
  $("welcome")?.remove();
  log.append(el);
  el.scrollIntoView({ block: "nearest" });
  return el;
}

/**
 * 확정 창. 신청서는 도구를 부를 수 있는 바깥 화면이라, 그 말만 믿지 않고 상담 화면이 직접 고객에게 묻는다.
 * 적힌 내용도 신청서가 보낸 값이 아니라 서버가 방금 계산한 값이다.
 */
async function askCustomer(args: Record<string, unknown>): Promise<CallToolResult> {
  const dialog = $<HTMLDialogElement>("confirm");
  const refuse = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
  if (dialog.open) return refuse("먼저 열린 확정 창을 닫아 주세요.");
  const { shown_fee, ...rest } = args;
  const cancel = rest.kind === "cancel";
  const preview = await client.callTool(cancel ? { name: "request_cancel", arguments: { order_id: rest.order_id } } : { name: "request_return", arguments: rest }) as CallToolResult;
  const { order, request, decision } = (preview.structuredContent ?? {}) as Partial<RequestResult>;
  // 확정할 수 없는 신청이면 묻지 않는다. 서버가 까닭과 함께 거절한다
  if (order && request && decision?.outcome === "ok" && decision.fee === shown_fee) {
    const facts: [string, string | undefined][] = [["상품", `${order.product} ${order.option}`], ["바꿀 옵션", request.kind === "exchange" ? request.newOption : undefined],
      ["이유", request.reason && REASON_TEXT[request.reason]], ["낼 배송비", won(decision.fee)]];
    $("confirm-title").textContent = cancel ? "이 주문을 취소할까요?" : `이 상품을 ${WORD[request.kind]} 신청할까요?`;
    $("confirm-facts").replaceChildren(...facts.flatMap(([name, value]) => (value ? [h("dt", {}, name), h("dd", {}, value)] : [])));
    dialog.returnValue = "no";
    dialog.showModal();
    await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
    if (dialog.returnValue !== "yes") return refuse("확정하지 않았어요. 바뀐 것은 없어요.");
  }
  return await client.callTool({ name: "confirm_request", arguments: args }) as CallToolResult;
}

/** 도구 결과를 그 도구의 ui:// 화면으로 보여 준다. */
async function showView(tool: string, args: Record<string, unknown>, result: CallToolResult): Promise<HTMLElement | undefined> {
  const uri = (await ready).get(tool);
  if (!uri) return undefined;
  const content = (await client.readResource({ uri })).contents[0]!;
  const html = "text" in content ? content.text : "";

  const frame = h("iframe", { className: "view", title: tool === "lookup_orders" ? "주문 내용" : "신청서" });
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  const loaded = new Promise<void>((resolve) => {
    const listen = ({ source, data }: MessageEvent): void => {
      if (source !== frame.contentWindow || data?.method !== "ui/notifications/sandbox-proxy-ready") return;
      window.removeEventListener("message", listen);
      resolve();
    };
    window.addEventListener("message", listen);
  });
  frame.src = SANDBOX;
  add(frame);
  await loaded;

  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const bridge = new AppBridge(null, { name: "support-desk-host", version: "0.1.0" }, { serverTools: {}, message: {} }, { hostContext: { theme: dark ? "dark" : "light", platform: "web", displayMode: "inline" } });
  bridge.oncalltool = async ({ name, arguments: input = {} }) => {
    try {
      if (name !== "confirm_request") return await client.callTool({ name, arguments: input }) as CallToolResult;
      const done = await askCustomer(input);
      if (!done.isError) {
        const { order, request } = done.structuredContent as unknown as ConfirmResult;
        forms.delete(order.id); // 접수된 신청서는 기록으로 남긴다
        add(h("p", { className: "settled" }, `${order.product} ${WORD[request.kind]} 신청이 접수됐어요. 확정 버튼은 더 누르지 않아도 돼요.`));
      }
      return done;
    } catch {
      return { content: [{ type: "text", text: "서버에 연결하지 못했어요. 바뀌었는지 '내 주문 보기'로 확인해 주세요." }], isError: true };
    }
  };
  let placed = false;
  bridge.onsizechange = async ({ height }) => {
    if (!height) return;
    frame.style.height = `${Math.ceil(height)}px`;
    // 처음 뜰 때만 화면의 윗부분이 보이게 맞춘다. 그 뒤에는 고객이 보던 자리를 옮기지 않는다
    if (!placed) frame.scrollIntoView({ block: height > log.clientHeight ? "start" : "nearest" });
    placed = true;
  };
  bridge.onmessage = async ({ content }) => {
    const text = content.find((c) => c.type === "text")?.text;
    if (text && !busy) void send(text);
    return { isError: busy };
  };
  bridge.oninitialized = () => {
    void bridge.sendToolInput({ arguments: args });
    void bridge.sendToolResult(result);
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  await bridge.sendSandboxResourceReady({ html });
  return frame;
}

/** 모델이 자주 쓰는 굵은 글씨와 목록만 알아듣는다. HTML로 해석하지 않으므로 태그가 섞여도 글자로 보인다. */
function reply(text: string): HTMLElement {
  const inline = (line: string): Node[] => line.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? h("b", {}, part) : document.createTextNode(part)));
  const box = h("div", { className: "reply" });
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const item = line.match(/^(?:[-*•]|\d+\.)\s+(.*)/);
    if (!item) box.append(h("p", {}, ...inline(line)));
    else {
      if (box.lastElementChild?.tagName !== "UL") box.append(h("ul"));
      box.lastElementChild!.append(h("li", {}, ...inline(item[1]!)));
    }
  }
  return box;
}

/** 답의 근거: 어떤 안내를 찾아봤는지, 코드가 무엇을 계산했는지 펼쳐 볼 수 있게 한다. */
function trace(name: string, data: unknown): HTMLElement[] {
  const box = (summary: string, ...inside: HTMLElement[]): HTMLElement => h("div", { className: "trace" }, h("details", {}, h("summary", {}, summary), ...inside));
  const { results, docs, docs_note, message } = data as Partial<FaqResult> & { message?: string };
  if (message) return [box({ calc_date: "날짜를 계산했어요", calc_amount: "금액을 계산했어요" }[name] ?? "배송비와 도착일을 계산했어요", h("blockquote", {}, message))];
  return [
    ...(results?.[0] ? [box(`가게 안내를 찾아봤어요: ${results[0].title}`, h("blockquote", {}, results[0].text))] : []),
    ...(docs ? [box(`가게 문서 ${docs.length}개를 찾아봤어요`,
      h("p", {}, "질문과 관계없는 문서도 섞여 있을 수 있어요."),
      ...docs.map((d) => h("blockquote", {}, h("b", {}, d.title), h("small", {}, d.outdated ? `${d.date} 문서, 옛 버전` : `${d.date} 문서`), h("p", {}, d.text))))] : []),
    ...(docs_note ? [noDocs()] : []),
  ];
}
const noDocs = (): HTMLElement => h("p", { className: "trace" }, "지금은 가게 문서를 찾을 수 없어요. 상품이나 쿠폰 질문은 잠시 뒤 다시 물어봐 주세요.");

// 아직 확정하지 않은 신청서. 주문마다 하나만 두고, 새로 열리면 앞의 것을 치운다
const forms = new Map<string, HTMLElement>();
function keepForm(data: unknown, view: HTMLElement): void {
  const { order } = data as RequestResult;
  forms.get(order.id)?.replaceWith(h("p", { className: "settled" }, `${order.product} 신청서는 아래에 새로 열었어요.`));
  forms.set(order.id, view);
}

let busy = false;
function setBusy(on: boolean): void {
  busy = on;
  $<HTMLButtonElement>("send").disabled = $<HTMLButtonElement>("orders").disabled = on;
}

async function send(text: string): Promise<void> {
  if (busy) return;
  setBusy(true);
  add(h("div", { className: "me" }, h("p", {}, text)));
  const wait = add(h("p", { className: "wait" }, "확인하고 있어요"));
  const args = new Map<string, Record<string, unknown>>();
  let card: HTMLElement | undefined; // 주문 카드는 답 한 번에 하나만: 나중 화면이 앞의 카드를 대신한다
  const handle = async (event: AgentEvent | { type: "error"; text: string }): Promise<void> => {
    if (event.type === "text") add(reply(event.text));
    if (event.type === "error") add(h("p", { className: "problem" }, event.text)).setAttribute("role", "alert");
    if (event.type === "tool") args.set(event.id, event.args);
    if (event.type === "tool_result" && event.isError && event.name === "search_docs") add(noDocs());
    if (event.type === "tool_result" && !event.isError) {
      if (!event.name.startsWith("request_") && event.name !== "lookup_orders") trace(event.name, event.data).forEach(add);
      else {
        const next = await showView(event.name, args.get(event.id) ?? {}, { content: [], structuredContent: event.data as Record<string, unknown> });
        if (next) {
          card?.remove();
          card = event.name === "lookup_orders" ? next : undefined;
          if (!card) keepForm(event.data, next);
        }
      }
    }
    if (wait.isConnected) add(wait); // 기다리는 표시는 늘 맨 아래에
  };
  try {
    const response = await fetch("/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    if (!response.ok || !response.body) throw new Error((await response.json().catch(() => ({})) as { error?: string }).error ?? "답을 받지 못했어요.");
    let rest = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) await handle(JSON.parse(line));
    }
  } catch (e) {
    await handle({ type: "error", text: e instanceof TypeError ? "서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요." : (e as Error).message });
  }
  wait.remove();
  setBusy(false);
  input.focus({ preventScroll: true });
}

/** AI를 거치지 않고 도구를 바로 불러 화면을 연다. */
async function open(tool: string, args: Record<string, unknown>): Promise<void> {
  try {
    await ready;
    const result = await client.callTool({ name: tool, arguments: args }) as CallToolResult;
    const view = await showView(tool, args, result);
    if (view && tool !== "lookup_orders" && !result.isError) keepForm(result.structuredContent, view);
  } catch {
    add(h("p", { className: "problem" }, "화면을 열지 못했어요. 새로고침해 주세요.")).setAttribute("role", "alert");
  }
}

$("suggestions").append(...SUGGESTIONS.map((text) => {
  const button = h("button", { type: "button", className: "button" }, text);
  button.onclick = () => void send(text);
  return h("li", {}, button);
}));
$("composer").onsubmit = (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  void send(text);
};
input.onkeydown = (event) => {
  // 한글을 조합하는 중의 Enter는 글자를 끝내는 것이지 보내는 것이 아니다
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); $<HTMLFormElement>("composer").requestSubmit(); }
};
$("orders").onclick = () => void open("lookup_orders", {});
$("reset").onclick = async () => {
  const done = await fetch("/reset", { method: "POST" }).then((r) => r.ok, () => false);
  if (!done) return void add(h("p", { className: "problem" }, "처음으로 돌리지 못했어요. 서버가 켜져 있는지 확인해 주세요.")).setAttribute("role", "alert");
  history.replaceState(null, "", "/");
  location.reload();
};

// 화면만 바로 보기: /#open=request_return&order_id=P-1003&kind=return
const { open: tool, ...params } = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
if (["lookup_orders", "request_cancel", "request_return"].includes(tool ?? "")) void open(tool!, params);
