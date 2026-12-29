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
  | { outcome: "ok"; fee: number; nextStatus: OrderStatus; message: string }
  | { outcome: "need_info"; missing: ("reason" | "used" | "newOption")[]; message: string }
  | { outcome: "denied"; message: string }
  | { outcome: "human"; message: string };

export const RETURN_DAYS = 7;
export const DEFECT_DAYS = 30;
export const RETURN_FEE = 6000;
export const REFUND_BUSINESS_DAYS = 3;
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}
export function shippingFee(itemsTotal: number, remote: boolean): number {
  return (itemsTotal >= 50_000 ? 0 : 3000) + (remote ? 3000 : 0);
}

const addDays = (date: string, days: number): string => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string): string => "일월화수목금토"[new Date(date).getUTCDay()]!;
export const dateLabel = (date: string): string => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일(${weekday(date)})`;
const won = (n: number): string => `${n.toLocaleString("ko-KR")}원`;
const ARRIVAL = { normal: [1, 2], remote: [3, 5] } as const;
const arrival = (shippedOn: string, remote: boolean): { from: string; to: string } => {
  const [from, to] = ARRIVAL[remote ? "remote" : "normal"];
  return { from: addDays(shippedOn, from), to: addDays(shippedOn, to) };
};
export function orderDates(order: Order): { returnUntil: string | null; defectUntil: string | null; arrives: { from: string; to: string } | null } {
  const received = order.status === "배송완료" ? order.deliveredOn : null;
  return {
    returnUntil: received && addDays(received, RETURN_DAYS),
    defectUntil: received && addDays(received, DEFECT_DAYS),
    arrives: order.status === "배송중" && order.shippedOn ? arrival(order.shippedOn, false) : null,
  };
}
const CALENDAR = { from: "2026-10-10", to: "2027-04-30" };
const HOLIDAYS = ["2026-12-25", "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-01"];
export const isBusinessDay = (date: string): boolean => !"토일".includes(weekday(date)) && !HOLIDAYS.includes(date);
export function addBusinessDays(date: string, n: number): string | null {
  let day = date;
  for (let left = n; left > 0;) {
    day = addDays(day, 1);
    if (day > CALENDAR.to) return null;
    if (isBusinessDay(day)) left--;
  }
  return date < CALENDAR.from || day > CALENDAR.to ? null : day;
}

export type ShippingQuote = { fee: number | null; shipsOn: string | null; arrives: { from: string; to: string } | null; message: string };
export function quoteShipping(payAt: string, remote: boolean, amount?: number): ShippingQuote {
  const [date = "", time = ""] = payAt.split("T");
  const sameDay = isBusinessDay(date) && time < "14:00";
  const shipsOn = sameDay ? date : addBusinessDays(date, 1);
  const arrives = shipsOn ? arrival(shipsOn, remote) : null;
  const fee = amount === undefined ? null : shippingFee(amount, remote);
  const base = (amount ?? 0) >= 50_000 ? "5만 원 이상이라 기본 배송비 무료" : "기본 배송비 3,000원";
  const [min, max] = ARRIVAL[remote ? "remote" : "normal"];
  return {
    fee, shipsOn, arrives,
    message: [
      fee !== null && `상품값 ${won(amount!)}이면 배송비는 ${won(fee)}이에요(${base}${remote ? ", 제주·도서산간 추가 3,000원" : ""}). 상품값과 더하면 ${won(amount! + fee)}이에요.`,
      `${dateLabel(date)} ${time}에 결제하면 ${sameDay ? "그날 출고되고" : `그날 출고되지 않아요. 평일 오후 2시 전에 결제해야 그날 출고돼요. ${shipsOn ? `이 주문은 다음 영업일인 ${dateLabel(shipsOn)}에 출고되고` : "다음 영업일에 출고되고"}`}, ${arrives ? `${dateLabel(arrives.from)}~${dateLabel(arrives.to)}에 도착할 예정이에요.` : `출고한 뒤 ${min}~${max}일 걸려요.`}`,
    ].filter(Boolean).join(" "),
  };
}

export function decide(order: Order, input: RequestInput, today: string): Decision {
  const decision = input.kind === "cancel" ? decideCancel(order) : decideReturn(order, input, today);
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

