import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { askShared, SearchProcess } from "../src/search-process.ts";

// 받은 질문을 제목으로 돌려주는 가짜 검색 프로그램. '멈춰'에는 답하지 않고 '죽어'에는 꺼진다
const FAKE = [process.execPath, "-e", `
let busy = false;
require("node:readline").createInterface({ input: process.stdin }).on("line", (q) => {
  if (q === "죽어") process.exit(1);
  if (q === "멈춰") busy = true;
  if (!busy) console.log(JSON.stringify({ results: [{ id: "x", title: q }] }));
});`];
const title = async (p: Promise<{ title: string }[]>): Promise<string> => (await p)[0]!.title;
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await sleep(30);
  assert.ok(ok());
}

test("여러 대화가 한꺼번에 물어도 답이 섞이지 않고 프로그램은 하나다", async () => {
  const search = new SearchProcess(FAKE);
  const socket = await search.listen();
  const asked = Array.from({ length: 12 }, (_, i) => `질문\n${i}`);
  assert.deepEqual(await Promise.all(asked.map((q) => title(askShared(socket, q)))), asked.map((q) => q.replace("\n", " ")));
  assert.deepEqual([search.health().state, search.health().restarts], ["ready", 0]);
  search.stop();
  await assert.rejects(askShared(socket, "끝난 뒤"));
});

test("답하는 중에 죽으면 기다리던 질문은 실패하고, 스스로 다시 떠서 다음 질문에 답한다", async () => {
  const search = new SearchProcess(FAKE);
  await search.ask("준비");
  await assert.rejects(search.ask("죽어"), /멈췄습니다/);
  assert.equal(await title(search.ask("다시")), "다시");
  assert.equal(search.health().restarts, 1);
  search.stop();
});

test("답이 없으면 시간이 지나 다시 띄우고, 너무 많이 기다리면 바로 거절한다", async () => {
  const search = new SearchProcess(FAKE, { answerMs: 200, waiting: 2 });
  await search.ask("준비");
  const stuck = [search.ask("멈춰"), search.ask("뒤")].map((p) => assert.rejects(p, /멈췄습니다/));
  await assert.rejects(search.ask("셋째"), /너무 많습니다/);
  await Promise.all(stuck);
  assert.equal(await title(search.ask("다시")), "다시");
  search.stop();
});

test("쉬는 동안 멈춰도 알아채고 다시 띄운다", async () => {
  const search = new SearchProcess(FAKE, { answerMs: 150, checkMs: 50 });
  await search.ask("준비");
  const { pid } = search.health();
  process.kill(pid!, "SIGSTOP");
  setTimeout(() => process.kill(pid!, "SIGCONT"), 400); // 멈춘 프로그램은 깨어나야 종료 신호를 받는다
  await until(() => search.health().restarts === 1 && search.health().state === "ready");
  search.stop();
});

test("켜지지 못하면 되풀이해 띄우지 않고 바로 알려 준다", async () => {
  const search = new SearchProcess([process.execPath, "-e", "process.exit(1)"]);
  await until(() => search.health().state === "down");
  await assert.rejects(search.ask("질문"), /꺼져 있습니다/);
  assert.equal(search.health().restarts, 0);
  search.stop();
  const missing = new SearchProcess(["/없는/파이썬"]);
  await assert.rejects(missing.ask("질문"), /멈췄습니다|꺼져 있습니다/);
  missing.stop();
});
