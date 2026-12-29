import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { Conversation, type AgentEvent } from "../src/agent.ts";
import { Store } from "../src/store.ts";

// 받은 말을 그대로 돌려주는 가짜 claude. 모델에게 실제로 무엇이 가는지 본다.
const FAKE = `#!/usr/bin/env node
const at = process.argv.indexOf("--system-prompt");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const text = JSON.stringify({ system: process.argv[at + 1], heard: JSON.parse(line).message.content });
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }));
  console.log(JSON.stringify({ type: "result", is_error: false }));
});
`;

process.env.SHOP_NOW = "2026-12-28T11:20:00+09:00";
test("고객이 확정하면 다음 말에 가게 알림이 한 번만 함께 간다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-fake-"));
  writeFileSync(join(dir, "claude"), FAKE);
  chmodSync(join(dir, "claude"), 0o755);
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
  const db = join(dir, "shop.sqlite");
  const store = new Store(db);
  store.seed();
  const chat = new Conversation(db);
  const say = async (text: string): Promise<{ system: string; heard: string; events: AgentEvent[] }> => {
    const events: AgentEvent[] = [];
    await chat.send(text, (e) => events.push(e));
    const last = events.at(-1)!;
    assert.ok(last.type === "text");
    return { ...JSON.parse(last.text), events };
  };
  try {
    const first = await say("교환할래요");
    assert.equal(first.heard, "교환할래요");
    assert.match(first.system, /1월 1일\(금\) 쉼, 1월 2일\(토\) 쉼, 1월 3일\(일\) 쉼, 1월 4일\(월\),/); // 다음 상담일을 모델이 세지 않게

    assert.ok(store.confirm("C1", "P-1003", { kind: "exchange", reason: "change_of_mind", used: false, newOption: "하늘색 킹" }, 6000).ok);
    const { system, heard, events } = await say("접수 잘 됐어요?");
    const [notice, customer] = heard.split("\n\n");
    const tag = notice!.match(/^\[가게 알림 \w{8}\]/)![0];
    assert.ok(system.includes(tag), "모델이 진짜 알림을 알아볼 표시를 시스템 프롬프트가 알려 준다");
    assert.match(notice!, /P-1003 사계절 이불 교환 \(하늘색 킹\) 신청을 확정.*'교환접수'/);
    assert.equal(customer, "접수 잘 됐어요?");
    assert.equal(events[0]!.type, "notice");
    assert.equal((await say("고마워요")).heard, "고마워요");
  } finally {
    chat.close();
  }
});
