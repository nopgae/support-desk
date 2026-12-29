// 모델이 쓰는 MCP 서버(stdio). 역할이 agent로 고정돼 있어 어떤 인자로도 확정 도구가 생기지 않는다.
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { warmDocs } from "./docs.ts";
import { createServer } from "./mcp.ts";
import { DEMO_CUSTOMER, Store } from "./store.ts";
import { Tracer } from "./trace.ts";

const store = new Store(process.env.SHOP_DB ?? fileURLToPath(new URL("../shop.sqlite", import.meta.url)));
if (store.orders(DEMO_CUSTOMER).length === 0) store.seed();
warmDocs();
const { TRACE_DB, TRACE_ID } = process.env;
const trace = TRACE_DB && TRACE_ID ? { tracer: new Tracer(TRACE_DB), id: TRACE_ID } : undefined;
await createServer(store, DEMO_CUSTOMER, "agent", trace).connect(new StdioServerTransport());
