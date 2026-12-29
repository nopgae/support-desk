// 검색만 따로 잰다. 고객 질문을 그대로 넣었을 때 답이 있는 FAQ가 몇 번째로 나오는가.
//   npm run eval:search
import { CASES, type Say } from "./cases.ts";
import { bigrams, FAQ, search, words, type Faq } from "../src/search.ts";

// 질문 → 답이 들어 있는 FAQ. 답이 FAQ에 없는 Q16·Q17과 주문을 봐야 하는 Q20은 뺐다.
const GOLD: Record<string, string[]> = {
  Q1: ["F2"], Q2: ["F1"], Q3: ["F2"], Q4: ["F9"], Q5: ["F9"], Q6: ["F10"], Q7: ["F4"], Q8: ["F7"], Q9: ["F4"], Q10: ["F4", "F6"],
  Q11: ["F5"], Q12: ["F3"], Q13: ["F3"], Q14: ["F8"], Q15: ["F6"], Q18: ["F6"], Q19: ["F7", "F10"],
};

const PLAIN: Faq[] = FAQ.map(({ id, title, text }) => ({ id, title, text }));

export function measure(tokenize: (s: string) => string[], docs: Faq[]): { first: number; top3: number; total: number; misses: string[] } {
  const ranks = Object.entries(GOLD).map(([id, gold]) => {
    const query = (CASES.find((c) => c.id === id)!.turns[0] as Say).say;
    return { id, query, rank: search(query, docs.length, docs, tokenize).findIndex((h) => gold.includes(h.id)) + 1 };
  });
  return {
    first: ranks.filter((r) => r.rank === 1).length,
    top3: ranks.filter((r) => r.rank >= 1 && r.rank <= 3).length,
    total: ranks.length,
    misses: ranks.filter((r) => r.rank < 1 || r.rank > 3).map((r) => `${r.id} "${r.query}" ${r.rank ? `${r.rank}위` : "안 나옴"}`),
  };
}

export const SETUPS = [
  ["띄어쓰기로 자르기", words, PLAIN],
  ["두 글자씩 자르기", bigrams, PLAIN],
  ["두 글자씩 자르기 + 찾는 말 추가(사용 중)", bigrams, FAQ],
] as const;

if (import.meta.main) {
  for (const [name, tokenize, docs] of SETUPS) {
    const m = measure(tokenize, docs);
    console.log(`${name}: 1위 ${m.first}/${m.total}, 3위 안 ${m.top3}/${m.total}`);
    for (const miss of m.misses) console.log(`  놓침 ${miss}`);
  }
}
