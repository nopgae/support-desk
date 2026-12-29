// 웹 서버 두 개를 127.0.0.1에만 연다.
//  4310: 상담 화면, 고객용 MCP(/mcp), 상담 모델과의 대화(/chat), 평가 결과(/results)
//  4311: MCP Apps 화면을 가두는 sandbox. 규격대로 상담 화면과 출처(origin)를 다르게 둔다.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import express, { type NextFunction, type Request, type Response } from "express";
import { Conversation, type AgentEvent } from "./agent.ts";
import { createServer } from "./mcp.ts";
import { SearchProcess } from "./search-process.ts";
import { DEMO_CUSTOMER, Store } from "./store.ts";
import { Tracer } from "./trace.ts";

const PORT = Number(process.env.PORT ?? 4310);
const HOST = "127.0.0.1";
const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const DB = process.env.SHOP_DB ?? fileURLToPath(new URL("../shop.sqlite", import.meta.url));

const store = new Store(DB);
store.seed(); // 켤 때마다 가짜 주문을 처음 상태로

// 단계마다 걸린 시간과 실패. 손님이 쓴 글은 들어가지 않는다(trace.ts). TRACE_DB=off면 남기지 않는다
const TRACE_DB = process.env.TRACE_DB ?? fileURLToPath(new URL("../trace.sqlite", import.meta.url));
const tracer = TRACE_DB === "off" ? undefined : new Tracer(TRACE_DB);

const search = new SearchProcess();
process.env.SEARCH_SOCKET = await search.listen(); // 대화마다 뜨는 MCP 서버가 물려받는다

// 고객이 화면을 열면 받는 표. 로그인 대신 쓰며, 이 표가 있어야 고객용 MCP와 대화를 쓸 수 있다.
// shortcut: 여는 사람은 모두 데모 고객 한 명이다. 실제 고객을 받으려면 진짜 로그인으로 바꾼다.
const sessions = new Map<string, { chat?: Conversation }>();
const COOKIE = "desk_session";
const sessionId = (req: Request): string | undefined => req.headers.cookie?.match(new RegExp(`${COOKIE}=([\\w-]+)`))?.[1];

function customerOnly(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return void res.status(403).json({ error: "다른 사이트에서 온 요청은 받지 않습니다." });
  if (!sessions.has(sessionId(req) ?? "")) return void res.status(401).json({ error: "상담 화면을 새로고침해 주세요." });
  next();
}

const app = createMcpExpressApp({ host: HOST });
// 다른 사이트가 상담 화면을 투명하게 겹쳐 놓고 누르게 하지 못하게 한다
app.use((_req, res, next) => { res.set("Content-Security-Policy", "frame-ancestors 'none'"); next(); });

app.get("/", (req, res) => {
  if (!sessions.has(sessionId(req) ?? "")) {
    const id = randomUUID();
    sessions.set(id, {});
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: "strict" });
  }
  res.set("Cache-Control", "no-store").sendFile("host.html", { root: DIST });
});

// 고객용 MCP. 확정 도구가 있는 유일한 연결이다.
app.all("/mcp", customerOnly, async (req, res) => {
  const server = createServer(store, DEMO_CUSTOMER, "customer", sessions.get(sessionId(req)!)?.chat?.trace);
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// 고객 말을 상담 모델에 보내고, 생기는 일을 한 줄에 하나씩(JSON) 흘려 보낸다.
app.post("/chat", customerOnly, async (req, res) => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 1000) : "";
  if (!text) return void res.status(400).json({ error: "내용을 적어 주세요." });
  const session = sessions.get(sessionId(req)!)!;
  if (!session.chat || session.chat.closed) session.chat = new Conversation(DB, tracer);
  res.type("application/x-ndjson");
  const write = (event: AgentEvent | { type: "error"; text: string }): void => void res.write(`${JSON.stringify(event)}\n`);
  try {
    await session.chat.send(text, write);
  } catch (error) {
    console.error(error);
    write({ type: "error", text: "답을 만들지 못했어요. 잠시 뒤 다시 보내 주세요." });
  }
  res.end();
});

app.post("/reset", customerOnly, (_req, res) => {
  // 주문은 모두가 함께 쓰므로, 처음으로 돌리면 다른 창의 대화도 끝낸다
  for (const session of sessions.values()) { session.chat?.close(); delete session.chat; }
  store.seed();
  res.json({ ok: true });
});

app.get("/health", (_req, res) => void res.json({ search: search.health() }));

app.get("/results", (_req, res) => res.sendFile("results.html", { root: DIST }));
app.get("/results.json", async (_req, res) => {
  const { report } = await import("../eval/report.ts");
  res.json(report());
});

// 직원용. shortcut: /results처럼 이 컴퓨터에서 누구나 열린다. 실제로 쓰려면 직원 로그인을 붙인다.
app.get("/traces", (_req, res) => res.sendFile("traces.html", { root: DIST }));
app.get("/traces.json", (_req, res) => void res.json({ on: tracer !== undefined, conversations: tracer?.conversations() ?? [] }));
app.get("/traces/:id.json", (req, res) => void res.json(tracer?.spans(req.params.id) ?? []));

const sandbox = express();
sandbox.get("/sandbox.html", (_req, res) => {
  // 신청서 화면은 바깥 주소에 접속할 일이 없으므로 전부 막는다
  res.set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
  res.set("Cache-Control", "no-store").sendFile("sandbox.html", { root: DIST });
});

const listeners = [
  app.listen(PORT, HOST, () => console.log(`상담 화면  http://${HOST}:${PORT}\n평가 결과  http://${HOST}:${PORT}/results\n상담 기록  http://${HOST}:${PORT}/traces\n끄기       Ctrl+C`)),
  sandbox.listen(PORT + 1, HOST),
];
for (const listener of listeners) listener.on("error", (e: NodeJS.ErrnoException) => { console.error(e.code === "EADDRINUSE" ? `포트 ${PORT} 또는 ${PORT + 1}을 이미 쓰고 있습니다. PORT=4400 npm start 처럼 바꿔 보세요.` : e); process.exit(1); });

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
  for (const { chat } of sessions.values()) chat?.close();
  tracer?.close();
  search.stop();
  process.exit(0);
});
