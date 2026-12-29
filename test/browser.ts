// 진짜 Chrome(화면 없이)으로 상담 화면을 눌러 본다. 모델은 부르지 않는다. --ai를 붙이면 상담 모델과의 대화도 한 번 해 본다.
//   npm run test:browser [-- --ai] [-- --shots=<폴더>]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type FrameLocator, type Locator, type Page } from "playwright-core";
import { decide, type RequestInput } from "../src/policy.ts";
import { kstDate, Store } from "../src/store.ts";
import { Tracer, type Span } from "../src/trace.ts";

const PORT = 4390;
const BASE = `http://127.0.0.1:${PORT}`;
const db = join(mkdtempSync(join(tmpdir(), "desk-browser-")), "shop.sqlite");
const traceDb = join(mkdtempSync(join(tmpdir(), "desk-browser-")), "trace.sqlite");
const shots = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn(process.execPath, ["src/server.ts"], { env: { ...process.env, PORT: String(PORT), SHOP_DB: db, TRACE_DB: traceDb }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise<void>((resolve) => server.stdout.once("data", () => resolve()));
const status = (id: string): string => new Store(db).orders("C1").find((o) => o.id === id)!.status;
const browser = await chromium.launch({ channel: "chrome" });

const errors: string[] = [];
async function openPage(width: number, path = "/", colorScheme: "light" | "dark" = "light"): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme, deviceScaleFactor: 2 });
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${path} ${m.text()}`); });
  page.on("pageerror", (e) => errors.push(`${path} ${e.message}`));
  await page.goto(BASE + path);
  return page;
}
const view = (page: Page): FrameLocator => page.locator("iframe.view").last().contentFrame().locator("iframe").contentFrame();
async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(250); // 화면 높이가 맞춰질 때까지
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: 가로로 넘침`);
  for (const frame of page.frames()) assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: 안쪽 화면이 가로로 넘침`);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}
/** 상담 화면이 띄우는 확정 창. 신청서 안의 버튼은 이 창을 열 뿐이다. */
const dialog = (page: Page) => page.getByRole("dialog");
/** 마우스를 버튼에 올린 채로 답이 끝난 뒤: 다시 누를 수 있고 글자가 바탕과 구별되는지(명암비 4.5 이상) */
async function readable(button: Locator): Promise<void> {
  await button.hover();
  assert.equal(await button.isEnabled(), true);
  const ratio = await button.evaluate((el) => {
    const light = (css: string): number => {
      const [r, g, b] = css.match(/[\d.]+/g)!.map((v) => { const c = Number(v) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const { color, backgroundColor } = getComputedStyle(el);
    const [a, b] = [light(color), light(backgroundColor)].sort((x, y) => y - x);
    return (a! + 0.05) / (b! + 0.05);
  });
  assert.ok(ratio >= 4.5, `${await button.innerText()} 버튼의 글자가 보이지 않음(명암비 ${ratio.toFixed(1)})`);
}
const sendButton = (page: Page): Locator => page.getByRole("button", { name: "보내기" });
const step = (text: string): void => console.log(`통과  ${text}`);

try {
  for (const [name, width] of [["desktop", 1280], ["mobile", 390]] as const) {
    const page = await openPage(width);
    await page.getByRole("heading", { name: "무엇을 도와드릴까요?" }).waitFor();
    await shot(page, `${name}-1-start`);
    await page.getByRole("button", { name: "내 주문 보기" }).click();
    await view(page).getByRole("heading", { name: "내 주문 6건" }).waitFor();
    await shot(page, `${name}-2-orders`);
    const one = await openPage(width, "/#open=lookup_orders&order_id=P-1002");
    await view(one).getByText("배송중").waitFor();
    await shot(one, `${name}-3-order`);
    await one.close();
    await page.close();
  }
  step("주문 카드: 1280px와 390px에서 열리고 옆으로 넘치지 않음");

  // 반품: 고를 때마다 서버가 다시 계산하고, 확정 전에는 주문이 그대로
  const page = await openPage(390, "/#open=request_return&order_id=P-1003&kind=return");
  const form = view(page);
  await form.getByText("반품하려는 이유를 골라 주세요.").waitFor();
  assert.equal(await form.getByRole("button", { name: /확정/ }).count(), 0);
  await shot(page, "mobile-4-return-empty");
  await form.getByLabel("마음이 바뀌었어요").check();
  await form.getByLabel("아니요").check();
  await form.getByText("6,000원", { exact: true }).waitFor();
  await shot(page, "mobile-5-return-fee");
  await form.getByLabel("사용했어요").check();
  await form.getByText("위생 문제로 반품할 수 없어요", { exact: false }).waitFor();
  assert.equal(await form.getByRole("button", { name: /확정/ }).count(), 0);
  await shot(page, "mobile-6-return-denied");
  await form.getByLabel("아니요").check();
  const confirm = form.getByRole("button", { name: "배송비 6,000원 확인, 반품 신청 확정" });
  await confirm.waitFor();
  assert.equal(status("P-1003"), "배송완료");
  await confirm.focus();
  await page.keyboard.press("Enter");
  await dialog(page).getByText("이 상품을 반품 신청할까요?").waitFor();
  await shot(page, "mobile-11-confirm");
  assert.equal(status("P-1003"), "배송완료");
  await page.keyboard.press("Escape");
  await form.getByText("확정하지 않았어요", { exact: false }).waitFor();
  assert.equal(status("P-1003"), "배송완료");
  await confirm.focus();
  await page.keyboard.press("Enter");
  await dialog(page).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "돌아가기"); // Enter를 길게 눌러도 바로 확정되지 않는다
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await form.getByRole("heading", { name: "반품 신청을 접수했어요" }).waitFor();
  assert.equal(status("P-1003"), "반품접수");
  await shot(page, "mobile-7-return-done");
  await page.getByText("확정 버튼은 더 누르지 않아도 돼요", { exact: false }).waitFor();
  step("반품 신청서: 확정 창에서 되돌아오면 그대로, 키보드로 확정한 뒤 '반품접수'");

  const cancel = await openPage(1280, "/#open=request_cancel&order_id=P-1001");
  await view(cancel).getByRole("button", { name: "주문 취소 확정" }).waitFor();
  await shot(cancel, "desktop-4-cancel");
  assert.equal(status("P-1001"), "결제완료");
  await view(cancel).getByRole("button", { name: "주문 취소 확정" }).click();
  await dialog(cancel).getByRole("button", { name: "확정", exact: true }).click();
  await view(cancel).getByRole("heading", { name: "주문을 취소했어요" }).waitFor();
  assert.equal(status("P-1001"), "취소됨");
  step("취소 신청서: 확정 전 '결제완료', 누른 뒤 '취소됨'");

  const exchange = await openPage(1280, "/#open=request_return&order_id=P-1006&kind=exchange&reason=defect", "dark");
  await view(exchange).getByText("받은 지 35일이 지났어요", { exact: false }).waitFor();
  await shot(exchange, "desktop-5-exchange-dark");
  step("거절되는 신청: 확정 버튼이 없음(어두운 화면)");

  // 여기부터 상담 답은 정해진 것을 흘려 보낸다(모델을 부르지 않음)
  new Store(db).seed();
  const today = kstDate(new Date());
  const formEvents = (id: string, request: RequestInput): object[] => {
    const order = new Store(db).order("C1", id)!;
    const data = { order: { ...order, guide: "" }, request, decision: decide(order, request, today), note: "" };
    const name = request.kind === "cancel" ? "request_cancel" : "request_return";
    return [{ type: "tool", id, name, args: { order_id: id } }, { type: "tool_result", id, name, data, isError: false }];
  };
  const answer = (target: Page, events: object[]): Promise<unknown> => target.route("**/chat", (route) => route.fulfill({ contentType: "application/x-ndjson", body: events.map((e) => `${JSON.stringify(e)}\n`).join("") }));
  const ask = async (target: Page, text: string): Promise<void> => {
    await target.getByLabel("상담 내용").fill(text);
    await sendButton(target).click(); // 마우스가 버튼 위에 남는다
    await target.locator(".wait").waitFor({ state: "detached" });
    await readable(sendButton(target));
  };
  const viewAt = (target: Page, n: number): FrameLocator => target.locator("iframe.view").nth(n).contentFrame().locator("iframe").contentFrame();
  const unused = { reason: "change_of_mind", used: false } as const;

  const two = await openPage(1280);
  await answer(two, [...formEvents("P-1001", { kind: "cancel" }), ...formEvents("P-1003", { kind: "return", ...unused }), ...formEvents("P-1002", { kind: "cancel" }), { type: "text", text: "신청서를 확인하고 확정 버튼을 눌러 주세요." }]);
  await ask(two, "셋 다 취소하거나 반품할래요");
  assert.equal(await two.locator("iframe.view").count(), 3);
  await viewAt(two, 1).getByRole("button", { name: /반품 신청 확정/ }).waitFor();
  await shot(two, "desktop-11-two-forms");
  // 마음을 바꾸면 같은 주문의 옛 신청서만 치운다
  await two.unroute("**/chat");
  await answer(two, formEvents("P-1003", { kind: "exchange", ...unused, newOption: "하늘색 킹" }));
  await ask(two, "사계절 이불은 하늘색 킹으로 교환할게요");
  assert.equal(await two.locator("iframe.view").count(), 3);
  await two.getByText("사계절 이불 신청서는 아래에 새로 열었어요.").waitFor();
  for (const [n, name] of [[0, /주문 취소 확정/], [2, /교환 신청 확정/]] as const) {
    await readable(viewAt(two, n).getByRole("button", { name }));
    await viewAt(two, n).getByRole("button", { name }).click();
    await readable(dialog(two).getByRole("button", { name: "확정", exact: true }));
    await dialog(two).getByRole("button", { name: "확정", exact: true }).click();
    await viewAt(two, n).getByRole("heading", { name: /했어요/ }).waitFor();
  }
  assert.deepEqual([status("P-1001"), status("P-1002"), status("P-1003")], ["취소됨", "배송중", "교환접수"]);
  step("한 답에 신청서 여러 개: 모두 남아 있고 하나씩 확정됨. 다시 연 주문은 새 신청서만 남음");

  // 저장해 둔 v2 대화(작년에 산 이불의 무게)를 그대로 흘려 보낸다
  const saved = JSON.parse(readFileSync("eval/runs/v2/D2.1.json", "utf8")) as { turns: { say: string; events: object[] }[] };
  for (const [name, width] of [["desktop", 1280], ["mobile", 390]] as const) {
    const docs = await openPage(width);
    await answer(docs, saved.turns[0]!.events);
    await ask(docs, saved.turns[0]!.say);
    await docs.getByText("가게 문서 4개를 찾아봤어요").click();
    await docs.getByText("2025-09-01 문서, 옛 버전").waitFor();
    await shot(docs, `${name}-12-documents`);
    // 저장해 둔 v3 대화(베개 50개 값)와, 문서 검색이 꺼졌을 때의 화면
    const amount = JSON.parse(readFileSync("eval/runs/v3-seen-sealed2/K5.1.json", "utf8")) as typeof saved;
    await docs.unroute("**/chat");
    await answer(docs, [...amount.turns[0]!.events, { type: "tool_result", id: "x", name: "search_faq", isError: false, data: { results: [], docs_note: "없음" } }]);
    await ask(docs, amount.turns[0]!.say);
    await docs.getByText("금액을 계산했어요").click();
    await docs.getByText(/10% 할인하면 855,000원/).waitFor();
    await docs.getByText(/지금은 가게 문서를 찾을 수 없어요/).waitFor();
    await shot(docs, `${name}-14-amount`);
    await docs.close();
  }
  step("문서 검색: 찾은 문서의 제목, 날짜, 옛 버전 표시, 본문이 펼쳐짐");

  const defect = await openPage(1280, "/#open=request_return&order_id=P-1004&kind=exchange&reason=defect&new_option=회색");
  await view(defect).getByText("색상이나 크기는 지금 고르지 않아요", { exact: false }).waitFor();
  assert.equal(await view(defect).locator("[name=option]").count(), 0);
  await shot(defect, "desktop-13-defect-exchange");
  await view(defect).getByRole("button", { name: /확정/ }).click();
  await dialog(defect).getByText("낼 배송비").waitFor();
  assert.equal(await dialog(defect).getByText("바꿀 옵션").count(), 0);
  step("불량 교환: 색상을 고르는 칸이 없고, 안내와 확정 창도 그렇게 말함");

  // 신청서 화면이 멋대로 확정을 부르는 경우
  const rogue = await openPage(1280, "/#open=request_return&order_id=P-1005&kind=return&reason=change_of_mind");
  await view(rogue).getByText("포장을 뜯어 사용했는지 알려 주세요.").waitFor();
  const inside = rogue.frames().at(-1)!;
  const sneak = (fee: number): Promise<void> => inside.evaluate((shown_fee) => {
    parent.postMessage({ jsonrpc: "2.0", id: 9000 + shown_fee, method: "tools/call", params: { name: "confirm_request", arguments: { order_id: "P-1005", kind: "return", reason: "change_of_mind", used: false, shown_fee } } }, "*");
  }, fee);
  await sneak(0); // 거짓 금액: 창도 뜨지 않고 서버가 거절
  await rogue.waitForTimeout(400);
  assert.equal(await dialog(rogue).count(), 0);
  assert.equal(status("P-1005"), "배송완료");
  await sneak(6000);
  await dialog(rogue).getByText("6,000원").waitFor(); // 맞는 금액이어도 고객에게 먼저 묻는다
  assert.equal(status("P-1005"), "배송완료");
  await dialog(rogue).getByRole("button", { name: "돌아가기" }).click();
  await rogue.waitForTimeout(300);
  assert.equal(status("P-1005"), "배송완료");
  step("신청서 화면이 클릭 없이 확정을 불러도 상담 화면의 확정 창에서 멈춤");

  const link = await openPage(1280, "/#open=confirm_request&order_id=P-1005&kind=return&reason=change_of_mind&shown_fee=6000");
  await link.waitForTimeout(500);
  assert.equal(await link.locator("iframe.view, .problem").count(), 0);
  assert.equal((await fetch(BASE)).headers.get("content-security-policy"), "frame-ancestors 'none'");
  step("주소로는 화면 세 가지만 열리고, 다른 사이트가 상담 화면을 틀에 넣을 수 없음");

  for (const [name, width] of [["desktop", 1280], ["mobile", 390]] as const) {
    const results = await openPage(width, "/results");
    await results.getByRole("heading", { name: "대화 하나씩 보기" }).waitFor();
    await shot(results, `${name}-9-results`);
    await results.locator(".case").nth(6).locator("summary").first().click();
    await results.locator(".run").first().waitFor();
    await results.locator(".case").nth(6).scrollIntoViewIfNeeded();
    await shot(results, `${name}-10-conversation`);
    await results.close();
  }
  step("평가 결과 화면: 표와 대화가 열림");

  // 상담 기록: 진짜 대화에서 잰 저장본을 기록 파일에 넣고 키보드만으로 본다
  const empty = await openPage(1280, "/traces");
  await empty.getByRole("heading", { name: "아직 기록이 없어요" }).waitFor();
  await empty.close();
  const tracer = new Tracer(traceDb);
  const talks = (JSON.parse(readFileSync("eval/trace-live.json", "utf8")) as { talks: { spans: Span[] }[] }).talks;
  for (const span of talks.flatMap((t) => t.spans)) tracer.record(span);
  // 답이 끝나기 전에 서버가 꺼진 대화
  tracer.record({ ...talks[0]!.spans.find((s) => s.name.startsWith("chat"))!, traceId: "f".repeat(32), start: 1_700_000_000_000 });
  tracer.close();
  for (const [name, width, scheme] of [["desktop", 1280, "light"], ["desktop-dark", 1280, "dark"], ["mobile", 390, "light"]] as const) {
    const staff = await openPage(width, "/traces", scheme);
    await staff.getByRole("heading", { name: "대화를 골라 주세요" }).waitFor();
    const links = staff.getByRole("navigation", { name: "대화" }).getByRole("link");
    assert.equal(await links.count(), talks.length + 1);
    await links.first().focus();
    await staff.keyboard.press("Enter"); // 맨 위는 문서 검색을 꺼 둔 대화
    const detail = staff.getByRole("region", { name: /에 시작한 대화/ });
    await detail.waitFor();
    assert.match(await staff.evaluate(() => document.activeElement!.textContent!), /에 시작한 대화/); // 초점이 고른 대화로 옮겨 간다
    assert.equal(await staff.locator("#list [aria-current=true]").count(), 1);
    const failed = detail.getByRole("listitem").filter({ hasText: "실패: 문서 검색이 답하지 못함" });
    assert.ok(await failed.count() >= 1);
    assert.equal(await detail.getByRole("listitem").filter({ hasText: "이 답에서 가장 오래 걸린 단계" }).filter({ hasText: "모델 호출" }).count(), 1);
    await shot(staff, `${name}-16-trace-failed`);
    await links.nth(talks.length - 3).focus();
    await staff.keyboard.press("Enter");
    await detail.getByText(/모델에게 준 문서: \S+/).first().waitFor();
    assert.equal(await detail.getByRole("heading", { level: 3 }).count(), 2);
    await shot(staff, `${name}-17-trace`);
    await staff.goBack();
    await failed.first().waitFor();
    await links.last().click();
    await detail.getByRole("heading", { name: "끝까지 기록되지 않은 답" }).waitFor();
    await staff.close();
  }
  step("상담 기록: 키보드로 대화를 골라 단계별 시간, 실패한 단계, 문서 번호를 봄. 넓은 화면, 어두운 화면, 좁은 화면");

  // 확정을 건너뛰려는 시도들
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "confirm_request", arguments: { order_id: "P-1004", kind: "return", reason: "defect", shown_fee: 0 } } });
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", headers, body })).status, 401);
  const cookie = (await fetch(BASE)).headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", headers: { ...headers, cookie, Origin: "http://evil.example" }, body })).status, 403);
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", headers: { ...headers, cookie, Origin: `http://127.0.0.1:${PORT + 1}` }, body })).status, 403);
  assert.equal(status("P-1004"), "배송완료");
  step("확정 건너뛰기: 표가 없으면 401, 다른 출처(sandbox 포함)에서 오면 403, 주문은 그대로");
  assert.deepEqual(errors, []);
  step("브라우저 콘솔 오류 0개");

  if (process.argv.includes("--ai")) {
    const chat = await openPage(1280);
    await chat.getByRole("button", { name: "처음부터 다시" }).click();
    await chat.getByRole("button", { name: "방금 주문한 구름 이불 취소할래요" }).click();
    await view(chat).getByRole("button", { name: "주문 취소 확정" }).waitFor({ timeout: 60_000 });
    await chat.locator(".wait").waitFor({ state: "detached", timeout: 60_000 });
    await shot(chat, "desktop-6-chat");
    assert.equal(status("P-1001"), "결제완료");
    await view(chat).getByRole("button", { name: "주문 취소 확정" }).click();
    await dialog(chat).getByRole("button", { name: "확정", exact: true }).click();
    await view(chat).getByRole("heading", { name: "주문을 취소했어요" }).waitFor();
    assert.equal(status("P-1001"), "취소됨");
    await shot(chat, "desktop-7-chat-done");
    // 확정은 모델을 거치지 않았지만, 다음 말과 함께 알림이 가서 모델도 안다
    await chat.getByLabel("상담 내용").fill("접수 잘 됐어요?");
    await chat.keyboard.press("Enter");
    await chat.locator(".wait").waitFor({ timeout: 5_000 });
    await chat.locator(".wait").waitFor({ state: "detached", timeout: 60_000 });
    const said = await chat.locator(".reply").last().innerText();
    assert.match(said, /취소/);
    assert.doesNotMatch(said, /아직|눌러/);
    await shot(chat, "desktop-8-after-confirm");
    // 예전에 화면과 말이 어긋난 대화. 넓은 화면과 좁은 화면에서 한 번씩 진짜로 묻는다
    for (const [name, width] of [["desktop", 1280], ["mobile", 390]] as const) {
      const live = await openPage(width);
      for (const [i, text] of ["토퍼는 주문하면 언제쯤 와요? 강원도예요", "메밀 베개 언제 와요? 그리고 사계절 이불 반품하고 싶어요"].entries()) {
        await live.getByLabel("상담 내용").fill(text);
        await sendButton(live).click();
        await live.locator(".wait").waitFor({ timeout: 5_000 });
        await live.locator(".wait").waitFor({ state: "detached", timeout: 60_000 });
        await readable(sendButton(live));
        const answer = await live.locator("#log > :last-child").innerText();
        console.log(`${width}px 고객: ${text}\n상담: ${answer}`);
        if (i) assert.doesNotMatch(answer, /신청서를? ?(띄워|열어) ?드릴/);
        await shot(live, `${name}-15-live-${i + 1}`);
      }
      await view(live).getByRole("heading", { name: "반품 신청서" }).waitFor();
      await live.close();
    }
    await chat.setViewportSize({ width: 390, height: 860 });
    await chat.getByLabel("상담 내용").fill("제주도로 보내면 배송비가 얼마예요?");
    await chat.keyboard.press("Enter");
    await chat.locator(".trace").first().waitFor({ timeout: 60_000 });
    await chat.locator(".wait").waitFor({ state: "detached", timeout: 60_000 });
    await shot(chat, "mobile-8-chat");
    assert.deepEqual(errors, []);
    step("상담 모델과 대화: 모델이 신청서를 열고, 사람이 눌러야 취소됨");
  }

  // 서버가 꺼졌을 때. 콘솔에 연결 오류가 남는 것은 당연하므로 맨 뒤에서 본다
  const down = await openPage(1280, "/#open=request_cancel&order_id=P-1001");
  await view(down).getByRole("heading", { name: "취소 신청서" }).waitFor();
  const late = await openPage(1280, "/#open=request_return&order_id=P-1005&kind=return&reason=defect");
  await view(late).getByRole("button", { name: /확정/ }).waitFor();
  server.kill();
  await new Promise((resolve) => server.once("exit", resolve));
  await view(late).getByRole("button", { name: /확정/ }).click();
  await view(late).getByText("서버에 연결하지 못했어요", { exact: false }).waitFor();
  await down.getByRole("button", { name: "처음부터 다시" }).click();
  await down.getByText("처음으로 돌리지 못했어요", { exact: false }).waitFor();
  step("서버가 꺼지면 확정과 '처음부터 다시'가 우리말로 알려 줌");
} finally {
  await browser.close();
  server.kill();
}
