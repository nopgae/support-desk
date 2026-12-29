// 가짜 주문을 담은 SQLite. 주문 상태를 바꾸는 함수는 confirm() 하나뿐이다.
import { DatabaseSync } from "node:sqlite";
import { decide, shippingFee, type Decision, type Order, type RequestInput } from "./policy.ts";

export const DEMO_CUSTOMER = "C1";

/** 한국 시간 기준 날짜와 시각. 시험에서는 SHOP_NOW로 고정한다. */
export const now = (): Date => (process.env.SHOP_NOW ? new Date(process.env.SHOP_NOW) : new Date());
export const kstDate = (d: Date): string => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
export const kstTime = (d: Date): string => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16);

export type Confirmation = { n: number; order: Order; request: RequestInput; fee: number };

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // 에이전트 쪽 프로세스와 화면 쪽 프로세스가 같은 파일을 함께 연다
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, customer TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS confirmations (order_id TEXT NOT NULL, at TEXT NOT NULL, request TEXT NOT NULL, fee INTEGER NOT NULL);
    `);
  }

  /** 주문을 처음 상태로 되돌린다. 날짜는 오늘을 기준으로 만든다. */
  seed(today: string = kstDate(now())): void {
    const ago = (days: number): string => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
    const duvet = ["하늘색 퀸", "하늘색 킹", "아이보리 퀸", "아이보리 킹"];
    const cover = ["하늘색", "아이보리", "회색"];
    type Row = [customer: string, id: string, product: string, option: string, options: string[], price: number, status: Order["status"], ordered: number, shipped: number | null, delivered: number | null, exchanged?: boolean];
    const rows: Row[] = [
      ["C1", "P-1001", "구름 이불", "하늘색 퀸", duvet, 89_000, "결제완료", 0, null, null],
      ["C1", "P-1002", "메밀 베개", "회색", cover, 24_000, "배송중", 2, 1, null],
      ["C1", "P-1003", "사계절 이불", "아이보리 퀸", duvet, 129_000, "배송완료", 6, 5, 3],
      ["C1", "P-1004", "베개 커버 2장", "하늘색", cover, 32_000, "배송완료", 13, 12, 10],
      ["C1", "P-1005", "여름 이불", "하늘색 퀸", duvet, 59_000, "배송완료", 12, 11, 5, true],
      ["C1", "P-1006", "겨울 이불", "아이보리 킹", duvet, 159_000, "배송완료", 38, 37, 35],
      ["C2", "P-2001", "구름 이불", "아이보리 킹", duvet, 99_000, "배송완료", 5, 4, 2],
    ];
    this.db.exec("DELETE FROM orders; DELETE FROM confirmations;");
    const insert = this.db.prepare("INSERT INTO orders VALUES (?, ?, ?)");
    for (const [customer, id, product, option, options, price, status, ordered, shipped, delivered, exchanged = false] of rows) {
      const order: Order = {
        id, product, option, options, status, paid: price + shippingFee(price, false),
        orderedOn: ago(ordered), shippedOn: shipped === null ? null : ago(shipped), deliveredOn: delivered === null ? null : ago(delivered),
        exchangedBefore: exchanged,
      };
      insert.run(id, customer, JSON.stringify(order));
    }
  }

  orders(customer: string): Order[] {
    return this.db.prepare("SELECT json FROM orders WHERE customer = ? ORDER BY id").all(customer).map((row) => JSON.parse(String(row.json)) as Order);
  }

  /** 남의 주문은 없는 주문과 똑같이 undefined다. */
  order(customer: string, id: string): Order | undefined {
    return this.orders(customer).find((o) => o.id === id);
  }

  /** after번 뒤에 고객이 확정한 신청들. 주문은 지금 상태로 준다. */
  confirmations(customer: string, after: number): Confirmation[] {
    return this.db.prepare("SELECT rowid AS n, order_id, request, fee FROM confirmations WHERE rowid > ? ORDER BY rowid").all(after).flatMap((row) => {
      const order = this.order(customer, String(row.order_id));
      return order ? [{ n: Number(row.n), order, request: JSON.parse(String(row.request)) as RequestInput, fee: Number(row.fee) }] : [];
    });
  }

  /**
   * 고객이 확정했을 때만 부른다. 화면이 보여 준 금액(shownFee)과 지금 계산한 금액이 다르면 바꾸지 않는다.
   * 읽기·판단·쓰기를 한 거래로 묶어서, 두 번 눌러도 한 번만 처리된다.
   */
  confirm(customer: string, id: string, input: RequestInput, shownFee: number, at: Date = now()): { ok: true; order: Order } | { ok: false; message: string } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.#confirm(customer, id, input, shownFee, at);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  #confirm(customer: string, id: string, input: RequestInput, shownFee: number, at: Date): ReturnType<Store["confirm"]> {
    const order = this.order(customer, id);
    if (!order) return { ok: false, message: `${id} 주문을 찾을 수 없어요.` };
    const decision: Decision = decide(order, input, kstDate(at));
    if (decision.outcome !== "ok") return { ok: false, message: decision.message };
    if (decision.fee !== shownFee) return { ok: false, message: "배송비가 화면과 달라졌어요. 신청서를 다시 열어 주세요." };
    const updated: Order = { ...order, status: decision.nextStatus };
    this.db.prepare("UPDATE orders SET json = ? WHERE id = ?").run(JSON.stringify(updated), id);
    this.db.prepare("INSERT INTO confirmations VALUES (?, ?, ?, ?)").run(id, at.toISOString(), JSON.stringify(input), decision.fee);
    return { ok: true, order: updated };
  }
}
