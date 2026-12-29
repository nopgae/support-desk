// 정책 판단. 모델이 아니라 이 순수 함수들이 되는지, 얼마인지를 정한다. DB도 시계도 모른다.
export type OrderStatus = "결제완료" | "배송중" | "배송완료" | "취소됨" | "반품접수" | "교환접수" | "불량확인중";
export type RequestKind = "cancel" | "return" | "exchange";
export type Reason = "change_of_mind" | "defect" | "wrong_item";

export type Order = {
  id: string;
  product: string;
  option: string;
  options: string[]; // 같은 상품에서 고를 수 있는 색상·크기
  paid: number; // 배송비를 포함해 결제한 금액
  status: OrderStatus;
  orderedOn: string; // YYYY-MM-DD, 한국 날짜
  shippedOn: string | null;
  deliveredOn: string | null;
  exchangedBefore: boolean;
};

export type RequestInput = { kind: RequestKind; reason?: Reason; used?: boolean; newOption?: string };

export type Decision =
  // 지금 확정할 수 있음
  | { outcome: "ok"; fee: number; nextStatus: OrderStatus; message: string }
  // 더 물어봐야 정할 수 있음
  | { outcome: "need_info"; missing: ("reason" | "used" | "newOption")[]; message: string }
  // 규정상 안 됨
  | { outcome: "denied"; message: string }
  // 규정에 답이 없어 사람이 정해야 함
  | { outcome: "human"; message: string };

export const RETURN_DAYS = 7;
export const DEFECT_DAYS = 30;
export const RETURN_FEE = 6000;
export const REFUND_BUSINESS_DAYS = 3;

/** 두 날짜(YYYY-MM-DD) 사이의 날 수. 받은 당일은 0이다. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** 주문할 때의 배송비: 3,000원, 5만 원 이상 무료, 제주·도서산간은 3,000원 추가 */
export function shippingFee(itemsTotal: number, remote: boolean): number {
  return (itemsTotal >= 50_000 ? 0 : 3000) + (remote ? 3000 : 0);
}

const addDays = (date: string, days: number): string => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string): string => "일월화수목금토"[new Date(date).getUTCDay()]!;
/** 2027-01-01 → 1월 1일(금) */
export const dateLabel = (date: string): string => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일(${weekday(date)})`;
const won = (n: number): string => `${n.toLocaleString("ko-KR")}원`;

// 출고 후 1~2일. 제주·도서산간은 2~3일 더 걸려 3~5일
const ARRIVAL = { normal: [1, 2], remote: [3, 5] } as const;
const arrival = (shippedOn: string, remote: boolean): { from: string; to: string } => {
  const [from, to] = ARRIVAL[remote ? "remote" : "normal"];
  return { from: addDays(shippedOn, from), to: addDays(shippedOn, to) };
};

/** 주문마다 정해지는 마지막 날과 도착 예정일. 해당이 없으면 null */
export function orderDates(order: Order): { returnUntil: string | null; defectUntil: string | null; arrives: { from: string; to: string } | null } {
  const received = order.status === "배송완료" ? order.deliveredOn : null;
  return {
    returnUntil: received && addDays(received, RETURN_DAYS),
    defectUntil: received && addDays(received, DEFECT_DAYS),
    arrives: order.status === "배송중" && order.shippedOn ? arrival(order.shippedOn, false) : null,
  };
}

/** 위 날짜를 고객에게 그대로 전할 수 있는 말로 쓴다. 모델이 날짜를 세지 않게 하려는 것이다. */
export function orderGuide(order: Order, today: string): string {
  const { returnUntil, defectUntil, arrives } = orderDates(order);
  const until = (date: string): string => {
    const left = daysBetween(today, date);
    return left < 0 ? `${dateLabel(date)}에 끝났어요` : `${dateLabel(date)}까지예요(${left ? `${left}일 남음` : "오늘이 마지막 날"})`;
  };
  if (returnUntil && defectUntil) {
    return `${dateLabel(order.deliveredOn!)}에 받았어요. 단순 변심 ${order.exchangedBefore ? "반품은" : "반품·교환은"} ${until(returnUntil)}. 불량 접수는 ${until(defectUntil)}.${order.exchangedBefore ? " 교환은 이미 한 번 해서 더 할 수 없어요." : ""}`;
  }
  if (arrives) {
    const far = arrival(order.shippedOn!, true);
    return `${dateLabel(order.shippedOn!)}에 출고됐고 ${dateLabel(arrives.from)}~${dateLabel(arrives.to)}에 도착할 예정이에요. 제주·도서산간은 ${dateLabel(far.from)}~${dateLabel(far.to)}이에요.`;
  }
  return order.status === "결제완료" ? "아직 출고 전이라 도착 날짜는 정해지지 않았어요." : "";
}

// shortcut: 아래 기간의 평일 공휴일만 적어 두었다. 2027년 4월 뒤에도 쓰려면 공휴일 달력을 붙인다.
const CALENDAR = { from: "2026-10-10", to: "2027-04-30" };
const HOLIDAYS = ["2026-12-25", "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-01"];
export const isBusinessDay = (date: string): boolean => !"토일".includes(weekday(date)) && !HOLIDAYS.includes(date);
/** date 다음 날부터 세어 n번째 영업일. 공휴일을 모르는 기간이면 null */
export function addBusinessDays(date: string, n: number): string | null {
  let day = date;
  for (let left = n; left > 0;) {
    day = addDays(day, 1);
    if (day > CALENDAR.to) return null;
    if (isBusinessDay(day)) left--;
  }
  return date < CALENDAR.from || day > CALENDAR.to ? null : day;
}

export type DateRule = "received" | "return_checked" | "days" | "business_days";
/** 아직 주문 자료에 없는 날짜를 기준으로 마지막 날을 센다. 기준일은 0일이다. */
export function calcDate(rule: DateRule, from: string, today: string, count = 0): { until: string; message: string } | null {
  const past = (date: string): string => (date < today ? "(이미 지났어요)" : "");
  if (rule === "received") {
    const [until, defect] = [addDays(from, RETURN_DAYS), addDays(from, DEFECT_DAYS)];
    return { until, message: `${dateLabel(from)}에 받으면 단순 변심 반품·교환은 ${dateLabel(until)}까지예요${past(until)}. 불량 접수는 ${dateLabel(defect)}까지예요${past(defect)}.` };
  }
  if (rule === "days") return { until: addDays(from, count), message: `${dateLabel(from)}에서 ${count}일 뒤는 ${dateLabel(addDays(from, count))}이에요.` };
  const until = addBusinessDays(from, rule === "return_checked" ? REFUND_BUSINESS_DAYS : count);
  if (!until) return null;
  return { until, message: rule === "return_checked"
    ? `반품 상품을 ${dateLabel(from)}에 확인하면 환불은 늦어도 ${dateLabel(until)}까지 처리해요(영업일 ${REFUND_BUSINESS_DAYS}일). 카드 취소는 카드사에 따라 더 걸릴 수 있어요.`
    : `${dateLabel(from)}에서 영업일 ${count}일 뒤는 ${dateLabel(until)}이에요(주말과 공휴일은 빼고 셈).` };
}

export type ShippingQuote = { fee: number | null; shipsOn: string | null; arrives: { from: string; to: string } | null; message: string };

/** 사기 전의 배송비와 도착 예정일. payAt은 한국 시간 YYYY-MM-DDTHH:MM, amount는 상품값 합계다. */
export function quoteShipping(payAt: string, remote: boolean, amount?: number): ShippingQuote {
  const [date = "", time = ""] = payAt.split("T");
  const sameDay = isBusinessDay(date) && time < "14:00";
  const shipsOn = sameDay ? date : addBusinessDays(date, 1);
  const arrives = shipsOn ? arrival(shipsOn, remote) : null;
  const fee = amount === undefined ? null : shippingFee(amount, remote);
  const base = (amount ?? 0) >= 50_000 ? "5만 원 이상이라 기본 배송비 무료" : "기본 배송비 3,000원";
  const [min, max] = ARRIVAL[remote ? "remote" : "normal"];
  // 지금 시각만 적으면 모델이 그 시각을 마감으로, 도착일에 제주 추가 기간을 또 더해 말했다. 마감과 '이미 넣음'을 함께 적는다
  return {
    fee, shipsOn, arrives,
    message: [
      fee !== null && `상품값 ${won(amount!)}이면 배송비는 ${won(fee)}이에요(${base}${remote ? ", 제주·도서산간 추가 3,000원" : ""}). 상품값과 더하면 ${won(amount! + fee)}이에요.`,
      `${sameDay ? `${dateLabel(date)}은 오후 2시 전에 결제하면 그날 출고되고` : `${dateLabel(date)} ${time}에 결제하면 그날 출고되지 않아요. 평일 오후 2시 전에 결제해야 그날 출고돼요. ${shipsOn ? `이 주문은 다음 영업일인 ${dateLabel(shipsOn)}에 출고되고` : "다음 영업일에 출고되고"}`}, ${arrives ? `${dateLabel(arrives.from)}~${dateLabel(arrives.to)}에 도착할 예정이에요${remote ? "(제주·도서산간에 더 걸리는 날을 이미 넣은 날짜)" : ""}.` : `출고한 뒤 ${min}~${max}일 걸려요.`}`,
    ].filter(Boolean).join(" "),
  };
}

export function decide(order: Order, input: RequestInput, today: string): Decision {
  const decision = input.kind === "cancel" ? decideCancel(order) : decideReturn(order, input, today);
  // 이유가 무엇이든 그 상품에 없는 옵션으로는 확정할 수 없다
  if (decision.outcome === "ok" && input.newOption !== undefined && !order.options.includes(input.newOption)) {
    return { outcome: "need_info", missing: ["newOption"], message: `없는 옵션이에요. ${order.options.join(", ")} 중에서 골라 주세요.` };
  }
  return decision;
}

function decideCancel(order: Order): Decision {
  switch (order.status) {
    case "결제완료":
      return { outcome: "ok", fee: 0, nextStatus: "취소됨", message: "아직 출고 전이라 취소할 수 있어요. 드는 비용은 없어요." };
    case "배송중":
      return { outcome: "denied", message: "이미 출고돼서 취소할 수 없어요. 상품을 받은 뒤 반품해 주세요." };
    case "배송완료":
      return { outcome: "denied", message: "이미 배송이 끝나서 취소할 수 없어요. 반품으로 신청해 주세요." };
    default:
      return alreadyRequested(order);
  }
}

function decideReturn(order: Order, { kind, reason, used, newOption }: RequestInput, today: string): Decision {
  const word = kind === "exchange" ? "교환" : "반품";
  if (order.status === "결제완료") return { outcome: "denied", message: `아직 출고 전이에요. ${word} 대신 주문을 취소할 수 있어요.` };
  if (order.status === "배송중") return { outcome: "denied", message: `상품을 받은 뒤에 ${word}을 신청할 수 있어요.` };
  if (order.status !== "배송완료" || !order.deliveredOn) return alreadyRequested(order);

  if (!reason) return { outcome: "need_info", missing: ["reason"], message: `${word}하려는 이유를 골라 주세요.` };
  const days = daysBetween(order.deliveredOn, today);

  // 불량은 사용했어도 되고 기한도 길지만, 상담원이 사진을 본 뒤에 교환·환불이 정해진다
  if (reason === "defect") {
    return days <= DEFECT_DAYS
      ? { outcome: "ok", fee: 0, nextStatus: "불량확인중", message: `불량은 배송비가 들지 않아요. 상담원이 사진을 확인한 뒤 교환이나 환불을 안내해요.${kind === "exchange" ? " 색상이나 크기는 지금 고르지 않아요." : ""}` }
      : { outcome: "denied", message: `불량 접수는 받은 날부터 ${DEFECT_DAYS}일까지예요. 받은 지 ${days}일이 지났어요.` };
  }
  if (days > RETURN_DAYS) {
    return reason === "wrong_item"
      ? { outcome: "human", message: `잘못 온 상품인데 받은 지 ${days}일이 지났어요. 정해진 규정이 없어 상담원이 확인해야 해요.` }
      : { outcome: "denied", message: `${word}은 받은 날부터 ${RETURN_DAYS}일까지예요. 받은 지 ${days}일이 지났어요.` };
  }
  if (kind === "exchange" && order.exchangedBefore) return { outcome: "denied", message: "교환은 한 번만 할 수 있어요. 이 주문은 이미 교환했어요." };
  if (used === undefined) return { outcome: "need_info", missing: ["used"], message: "포장을 뜯어 사용했는지 알려 주세요." };
  if (used) {
    return reason === "wrong_item"
      ? { outcome: "human", message: "잘못 온 상품을 이미 사용한 경우는 정해진 규정이 없어 상담원이 확인해야 해요." }
      : { outcome: "denied", message: `포장을 뜯어 사용한 침구는 위생 문제로 ${word}할 수 없어요. 불량이라면 이유를 불량으로 바꿔 주세요.` };
  }
  if (kind === "exchange" && !(newOption && newOption !== order.option && order.options.includes(newOption))) {
    // 잘못 온 상품은 주문한 옵션 그대로 다시 받는다
    if (reason !== "wrong_item") return { outcome: "need_info", missing: ["newOption"], message: "어떤 색상이나 크기로 바꿀지 골라 주세요." };
  }
  const fee = reason === "wrong_item" ? 0 : RETURN_FEE;
  return {
    outcome: "ok",
    fee,
    nextStatus: kind === "exchange" ? "교환접수" : "반품접수",
    message: fee ? `${word}할 수 있어요. 왕복 배송비 6,000원은 고객님이 내요.` : `${word}할 수 있어요. 잘못 보낸 상품이라 배송비는 저희가 내요.${kind === "exchange" && !newOption ? " 처음 주문한 색상과 크기로 다시 보내요." : ""}`,
  };
}

function alreadyRequested(order: Order): Decision {
  return { outcome: "denied", message: `이미 '${order.status}' 상태인 주문이라 새로 신청할 수 없어요.` };
}

export type AmountInput = { items: { unitPrice: number; count: number }[]; discountPercent?: number; shipping?: number; partPercent?: number };
/** 여러 개의 값, 할인, 배송비, 계약금 같은 일부 금액을 계산한다. 원 아래는 버린다. */
export function calcAmount({ items, discountPercent = 0, shipping = 0, partPercent }: AmountInput): { total: number; part: number | null; message: string } {
  // 0.1 같은 소수 오차가 끼지 않게, 퍼센트를 곱한 뒤 100으로 나눈다
  const percentOf = (amount: number, percent: number): number => Math.floor((amount * percent) / 100);
  const goods = items.reduce((sum, { unitPrice, count }) => sum + unitPrice * count, 0);
  const discounted = goods - percentOf(goods, discountPercent);
  const total = discounted + shipping;
  const part = partPercent === undefined ? null : percentOf(total, partPercent);
  const message = [
    `${items.map(({ unitPrice, count }) => `${won(unitPrice)} ${count}개`).join(", ")}: 상품값 ${won(goods)}`,
    discountPercent && `${discountPercent}% 할인하면 ${won(discounted)}`,
    shipping && `배송비 ${won(shipping)}을 더하면 ${won(total)}`,
    part !== null && `${won(total)}의 ${partPercent}%는 ${won(part)}`,
  ].filter(Boolean).join(". ") + ".";
  return { total, part, message };
}
