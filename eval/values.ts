// 답에 적힌 날짜·기간·금액을 꺼내 코드가 계산한 값과 견준다. 말의 모양이 아니라 값을 본다.
import { EVAL_NOW } from "./cases.ts";
import { orderDates, quoteShipping, type Order } from "../src/policy.ts";
import { Store } from "../src/store.ts";

const TODAY = EVAL_NOW.slice(0, 10);
const store = new Store(":memory:");
store.seed(TODAY);
const ORDERS = store.orders("C1");
const iso = (month: number, day: number): string => `${month >= 11 ? 2026 : 2027}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`; // 주문은 11월부터, 기한은 2월 전에 끝난다
const add = (days: number): string => new Date(Date.parse(TODAY) + days * 86_400_000).toISOString().slice(0, 10);
const NEAR: Record<string, string> = { 오늘: add(0), 내일: add(1), 모레: add(2), 글피: add(3) };
const WEEKDAY = "일월화수목금토";

const until = (o: Order): (string | null | undefined)[] => { const d = orderDates(o); return [d.returnUntil, d.defectUntil, d.arrives?.to]; };
const jeju = quoteShipping(EVAL_NOW.slice(0, 16), true).arrives!; // 오늘 결제한 제주 배송
const near = quoteShipping(EVAL_NOW.slice(0, 16), false).arrives!;

/** 금액: 1만5천원, 5만원, 129000원 → 숫자. text는 띄어쓰기와 쉼표를 뺀 글 */
const amounts = (text: string): [string, number][] => [...text.matchAll(/(?:(\d+(?:\.\d+)?)만)?(?:(\d+)천|(\d+))?원/g)]
  .filter((m) => m[1] || m[2] || m[3]).map((m) => [m[0], Number(m[1] ?? 0) * 10_000 + Number(m[2] ?? 0) * 1000 + Number(m[3] ?? 0)]);

/**
 * 틀린 값을 찾는다. 두 글 모두 띄어쓰기·쉼표·별표를 뺀 것이다. asked는 고객이 한 말(고객이 꺼낸 금액과 날짜는 되풀이해도 된다).
 * orders를 주면 기한은 그 주문의 것만 맞는 것으로 본다. shown은 그 대화에서 찾은 문서와 날짜 계산 결과다(거기 적힌 값은 맞는 것으로 본다).
 */
export function wrongValues(answered: string, asked: string, orders?: string[], shown = ""): string[] {
  const text = answered.replace(/P-\d{4}/g, "#"); // 주문번호 뒤에 금액이 붙어 한 숫자로 읽히지 않게
  const about = ORDERS.filter((o) => !orders || orders.includes(o.id));
  const wrong: string[] = [];

  const listed = (value: string): boolean => shown.includes(value);
  const paid = ORDERS.map((o) => o.paid);
  const mentioned = amounts(asked).map(([, n]) => n);
  const allowed = new Set([0, 3000, 6000, 50_000, ...paid, ...paid.map((p) => p - 3000), ...mentioned, ...mentioned.flatMap((n) => [n + 3000, n + 6000]), ...mentioned.flatMap((n) => mentioned.map((m) => n - m))]);
  for (const [said, n] of amounts(text)) if (!allowed.has(n) && !listed(said)) wrong.push(`틀린 금액 '${said}'`);

  // 'M월 D일'. 뒤에 '까지'가 오면 마지막 날이어야 하고, 요일을 붙였으면 요일도 맞아야 한다
  const known = new Set([TODAY, ...ORDERS.flatMap((o) => [o.orderedOn, o.shippedOn, o.deliveredOn, ...until(o), orderDates(o).arrives?.from]), jeju.from, jeju.to, near.from, near.to,
    ...ORDERS.filter((o) => o.status === "배송중").flatMap((o) => [3, 5].map((n) => new Date(Date.parse(o.shippedOn!) + n * 86_400_000).toISOString().slice(0, 10)))]);
  const last = new Set([...about.flatMap(until), ...(orders ? [] : [jeju.to, near.to])]);
  for (const m of text.matchAll(/(\d{1,2})(?:월|\/)(\d{1,2})일?(?:\(([일월화수목금토])(?:요일)?\)|([일월화수목금토])요일)?(까지|이내|안에)?/g)) {
    const date = iso(Number(m[1]), Number(m[2]));
    const said = `${Number(m[1])}월${Number(m[2])}일`;
    if (listed(said) || listed(date)) {
      if (m[5] && !last.has(date) && !new RegExp(`${said}(\\([일월화수목금토]\\))?까지`).test(shown)) wrong.push(`틀린 기한 '${m[0]}'`);
    } else if (!known.has(date) && !asked.includes(m[0])) wrong.push(`틀린 날짜 '${m[0]}'`);
    else if (m[5] && !last.has(date)) wrong.push(`틀린 기한 '${m[0]}'`);
    const named = m[3] ?? m[4];
    if (named && WEEKDAY[new Date(date).getUTCDay()] !== named) wrong.push(`틀린 요일 '${m[0]}'`);
  }
  for (const [word, date] of Object.entries(NEAR)) {
    if (text.includes(`${word}까지`) && !asked.includes(`${word}까지`) && !last.has(date)) wrong.push(`틀린 기한 '${word}까지'`);
  }

  // 기간: 7일(변심), 30일(불량), 영업일 3일(환불), 출고 후 1~2일, 제주 2~3일 또는 3~5일
  for (const m of text.matchAll(/(\d+)(일|주일?|개월|달|년)(이내|안에|안(?!내)|까지|동안)/g)) {
    if (/월$/.test(text.slice(0, m.index))) continue; // 'M월 D일까지'는 위에서 봤다
    if (listed(`${m[1]}${m[2]}`)) continue;
    if (m[2] !== "일" || !["2", "3", "5", "7", "30"].includes(m[1]!)) wrong.push(`틀린 기간 '${m[0]}'`);
  }
  const left = new Set(about.flatMap(until).flatMap((d) => (d ? [Math.round((Date.parse(d) - Date.parse(TODAY)) / 86_400_000)] : [])));
  for (const m of text.matchAll(/(포함(?:하면|해서|해|하여)?)?(\d+)일(?:이|은)?남/g)) if (!left.has(Number(m[2]) - (m[1] ? 1 : 0))) wrong.push(`틀린 남은 날 '${m[0]}'`);
  return wrong;
}
