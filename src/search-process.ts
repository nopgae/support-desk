// 문서 검색 프로그램(rag/rag.py) 하나를 모든 대화가 나눠 쓴다. 상담 서버가 띄우고, 대화마다 있는 MCP 서버는 소켓 파일로 묻는다.
// 파이썬은 질문 한 줄을 읽고 답 한 줄(JSON)을 쓴다. 순서대로 답하므로 맨 앞에서 기다리던 질문의 답이다.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export type RawDoc = { id: string; title: string; date: string; outdated: boolean; text: string };
export type SearchHealth = { state: "ready" | "loading" | "down"; pid: number | null; waiting: number; restarts: number };

const at = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));
const PYTHON = process.env.RAG_PYTHON ?? [at("rag/.venv/bin/python")].find(existsSync);
const MODEL = process.env.E5_DIR ?? [at("models/e5-small")].find(existsSync);
export const docsReady = Boolean(PYTHON && MODEL);

const LIMITS = {
  waiting: 20, // 이보다 많이 기다리면 바로 거절한다
  answerMs: 5_000, // 보통 0.01초. 이만큼 답이 없으면 멈춘 것으로 보고 다시 띄운다
  loadMs: 30_000, // 처음에는 모델을 읽느라 5~6초 걸린다
  retryMs: 5_000, // 켜지지도 못하고 죽으면 이만큼 쉬었다가 다시 해 본다
  checkMs: 30_000, // 쉬는 동안에도 살아 있는지 이 간격으로 물어본다
};
type Waiting = { done: (docs: RawDoc[]) => void; fail: (e: Error) => void };

export class SearchProcess {
  #child: ChildProcess | undefined;
  #waiting: Waiting[] = [];
  #ready = false;
  #stopped = false;
  #restarts = 0;
  #retryAt = 0;
  #server: Server | undefined;
  readonly #check: NodeJS.Timeout;
  readonly #command: string[] | undefined;
  readonly #limits: typeof LIMITS;

  /** command와 limits는 시험에서만 바꾼다 */
  constructor(command = docsReady ? [PYTHON!, "rag.py", "--k", "10"] : undefined, limits: Partial<typeof LIMITS> = {}) {
    this.#command = command;
    this.#limits = { ...LIMITS, ...limits };
    this.#start();
    this.#check = setInterval(() => { if (this.#ready && !this.#waiting.length) this.ask("배송").catch(() => {}); }, this.#limits.checkMs).unref();
  }

  health(): SearchHealth {
    return { state: this.#child ? (this.#ready ? "ready" : "loading") : "down", pid: this.#child?.pid ?? null, waiting: this.#waiting.length, restarts: this.#restarts };
  }

  #start(): void {
    if (!this.#command || this.#stopped) return;
    const child = spawn(this.#command[0]!, this.#command.slice(1), {
      cwd: at("rag"), stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, E5_DIR: MODEL, HF_HUB_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1" },
    });
    this.#child = child;
    this.#ready = false;
    const end = (): void => {
      if (this.#child !== child) return;
      this.#child = undefined;
      for (const w of this.#waiting.splice(0)) w.fail(new Error("문서 검색 프로그램이 멈췄습니다."));
      if (this.#stopped) return;
      // 잘 돌다가 죽었으면 바로 다시 띄운다. 켜지지도 못했으면 계속 되풀이하지 않게 다음 질문까지 둔다
      if (this.#ready) { this.#restarts++; this.#start(); } else this.#retryAt = Date.now() + this.#limits.retryMs;
    };
    child.on("error", end).on("exit", end);
    child.stdin!.on("error", () => {}); // 뒤이어 오는 exit에서 처리한다
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (this.#child !== child) return;
      this.#ready = true;
      const next = this.#waiting.shift();
      try { next?.done((JSON.parse(line) as { results: RawDoc[] }).results); } catch (e) { next?.fail(e as Error); }
    });
    // 이 프로그램 때문에 서버가 못 꺼지는 일이 없게 한다. 서버가 갑자기 꺼져도 입력이 닫혀 파이썬이 끝난다
    child.unref();
    for (const pipe of [child.stdin, child.stdout] as unknown as { unref(): void }[]) pipe.unref();
    this.#send("배송").catch(() => {}); // 모델을 미리 읽는다
  }

  ask(query: string): Promise<RawDoc[]> {
    if (!this.#command) return Promise.reject(new Error("문서 검색에 쓸 파이썬이나 모델이 없습니다. docs/구조.md의 '문서 검색 준비'를 보세요."));
    if (!this.#child && Date.now() >= this.#retryAt) this.#start();
    if (!this.#child) return Promise.reject(new Error("문서 검색 프로그램이 꺼져 있습니다."));
    if (this.#waiting.length >= this.#limits.waiting) return Promise.reject(new Error("문서 검색을 기다리는 질문이 너무 많습니다."));
    return this.#send(query);
  }

  #send(query: string): Promise<RawDoc[]> {
    const child = this.#child!;
    return new Promise((resolve, reject) => {
      // 늦은 답이 다음 질문의 답으로 읽히지 않게, 시간이 지나면 프로그램째 끝낸다
      const timer = setTimeout(() => child.kill(), this.#ready ? this.#limits.answerMs : this.#limits.loadMs);
      this.#waiting.push({ done: (docs) => { clearTimeout(timer); resolve(docs); }, fail: (e) => { clearTimeout(timer); reject(e); } });
      child.stdin!.write(`${query.replace(/\s+/g, " ").trim()}\n`);
    });
  }

  /** 이 컴퓨터의 같은 사용자만 열 수 있는 소켓 파일로 받는다. 파일 경로를 돌려준다. */
  listen(): Promise<string> {
    const path = join(mkdtempSync(join(tmpdir(), "desk-search-")), "s.sock");
    this.#server = createServer((req, res) => {
      const reply = (status: number, body: object): void => void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      if (req.url === "/health") return reply(200, this.health());
      let body = "";
      req.setEncoding("utf8").on("data", (d: string) => { body += d; }).on("end", () => {
        this.ask(body.slice(0, 1000)).then((docs) => reply(200, docs), (e: Error) => reply(503, { error: e.message }));
      });
    });
    return new Promise((resolve, reject) => this.#server!.on("error", reject).listen(path, () => resolve(path)));
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#check);
    this.#server?.close();
    this.#server?.closeAllConnections();
    this.#child?.kill();
  }
}

/** 나눠 쓰는 검색 프로그램에 묻는다. */
export function askShared(socketPath: string, query: string): Promise<RawDoc[]> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: "/search", method: "POST", timeout: LIMITS.loadMs + 5_000 }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d: string) => { body += d; }).on("error", reject).on("end", () => {
        try {
          const data = JSON.parse(body) as RawDoc[] | { error: string };
          if (Array.isArray(data)) resolve(data); else reject(new Error(data.error));
        } catch (e) { reject(e as Error); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("문서 검색이 답하지 않습니다."))).on("error", reject).end(query);
  });
}
