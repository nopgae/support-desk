// 문서 검색을 여러 대화가 함께 쓸 때의 메모리와 시간. AI는 부르지 않고 도구만 부른다.
// 사용: node eval/search-load.ts <own|shared> [이 폴더 대신 잴 폴더]
//   own: 대화마다 검색 프로그램을 하나씩 띄움(v2 폴더에서 쟀다. 이 저장소에는 없음), shared: 하나를 나눠 씀
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { SearchProcess } from "../src/search-process.ts";

const [mode = "shared", folder = join(import.meta.dirname, "..")] = process.argv.slice(2);
const EACH = 20;
const QUERIES = ["쿠폰은 며칠 안에 써야 하나요", "구스 이불 세탁", "대량 구매 계약금", "토퍼 두께", "카드 환불은 어떻게", "전시장 여는 시간", "후기 적립금", "방수 커버 다림질"];

const at = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * q) - 1] ?? NaN;
const ms = (x: number): string => (Number.isNaN(x) ? "-" : x >= 1000 ? `${(x / 1000).toFixed(1)}초` : `${Math.round(x)}ms`);
/** 이 시험이 띄운 파이썬만 센다. rss는 함께 쓰는 부분도 프로그램마다 센 값이고, footprint는 그 프로그램만 쓰는 값이다. */
function memory(): { count: number; rss: number; footprint: number } {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/));
  const family = new Set([String(process.pid)]);
  for (let before = 0; before !== family.size;) { before = family.size; for (const [pid, parent] of rows) if (family.has(parent!)) family.add(pid!); }
  const mine = rows.filter((row) => family.has(row[0]!) && row.includes("rag.py"));
  const footprint = mine.map(([pid]) => {
    const [, size, unit] = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync("footprint", ["-p", pid!], { encoding: "utf8" })) ?? [];
    return Number(size) * (unit === "GB" ? 1024 : unit === "KB" ? 1 / 1024 : 1);
  });
  return { count: mine.length, rss: mine.reduce((sum, row) => sum + Number(row[2]) / 1024, 0), footprint: footprint.reduce((a, b) => a + b, 0) };
}

async function open(): Promise<Client> {
  const client = new Client({ name: "load", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["src/stdio.ts"], cwd: resolve(folder), env: { ...(process.env as Record<string, string>), SHOP_DB: join(mkdtempSync(join(tmpdir(), "load-")), "shop.sqlite") } }));
  return client;
}
async function ask(client: Client, i: number): Promise<{ took: number; ok: boolean }> {
  const from = performance.now();
  const result = await client.callTool({ name: "search_docs", arguments: { query: QUERIES[i % QUERIES.length]! } });
  return { took: performance.now() - from, ok: !result.isError };
}

const search = mode === "shared" ? new SearchProcess() : undefined;
if (search) {
  process.env.SEARCH_SOCKET = await search.listen();
  await search.ask("준비");
}
console.log(`방식 ${mode}, 버전 ${execFileSync("git", ["-C", folder, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim()}, 대화마다 검색 1번 + ${EACH}번, AI 없음, ${new Date().toISOString()}`);
console.log("대화 | 검색 프로그램 | 메모리(rss 합) | 메모리(footprint 합) | 첫 검색 중앙값 | 첫 검색 최대 | 이후 중앙값 | 이후 p95 | 오류");
for (const n of [1, 4, 8]) {
  const clients = await Promise.all(Array.from({ length: n }, open));
  const first = await Promise.all(clients.map(ask));
  const later = (await Promise.all(clients.map(async (c, k) => {
    const out = [];
    for (let i = 0; i < EACH; i++) out.push(await ask(c, i + k));
    return out;
  }))).flat();
  const m = memory();
  const good = (xs: { took: number; ok: boolean }[]): number[] => xs.filter((x) => x.ok).map((x) => x.took);
  console.log([n, m.count, `${(m.rss / 1024).toFixed(1)}GB`, `${(m.footprint / 1024).toFixed(1)}GB`, ms(at(good(first), 0.5)), ms(at(good(first), 1)), ms(at(good(later), 0.5)), ms(at(good(later), 0.95)), `${[...first, ...later].filter((x) => !x.ok).length}/${n * (EACH + 1)}`].join(" | "));
  if (n === 8 && search) {
    // 여덟 대화가 함께 묻는 도중에 검색 프로그램을 끈다
    const { pid } = search.health();
    const asked = Promise.all(clients.map(ask));
    while (search.health().waiting < 2) await sleep(0);
    process.kill(pid!);
    const from = performance.now(), hit = await asked;
    const again = await Promise.all(clients.map(ask));
    console.log(`검색 중에 끔: 8개 중 ${hit.filter((x) => !x.ok).length}개가 '찾을 수 없음'으로 끝남(가장 늦은 답 ${ms(Math.max(...hit.map((x) => x.took)))}). 바로 다시 물은 8개는 ${again.filter((x) => x.ok).length}개 성공, 끈 뒤 ${ms(performance.now() - from)}. 다시 뜬 횟수 ${search.health().restarts}`);
  }
  await Promise.all(clients.map((c) => c.close()));
  await sleep(1500);
}
search?.stop();
await sleep(500);
console.log(`끝난 뒤 남은 검색 프로그램 ${memory().count}개`);
