# 포근상점 상담 데스크

**이불 가게의 고객 상담 AI입니다.** 고객이 물으면 AI가 가게 안내, 문서, 주문을 찾아 답하고, 취소·반품·교환 신청서를 대화 안에 띄웁니다. 신청은 고객이 화면에서 확정해야 접수됩니다. AI 연결에는 확정 도구가 아예 없어 AI 혼자서는 주문을 바꿀 수 없습니다.

![AI가 띄운 취소 신청서와 그 아래의 답](docs/shots/desktop-6-chat.png)

| 새 대화 40개를 3번씩 | 통과 | 3번 모두 통과한 대화 |
|---|---|---|
| **3판** | **120번 중 109번** (95% 구간 83~98%) | 40개 중 34개 (71~93%) |

**통과한 109번 중 25번의 답에도 틀리거나 근거 없는 말이 있습니다.** 예: "오늘 11시 20분 전에 결제하시면 당일 출고"(실제 마감은 오후 2시).

이 점수는 이렇게 읽어 주세요.

- **3판의 점수이고, 지금 코드(4판)의 점수가 아닙니다.** 4판은 3판에서 배송 문구 하나를 고쳤습니다. 새 대화로 재지 않아 점수가 없습니다.
- **채점은 코드와 Claude가 했습니다.** 문제도 Claude가 만들었습니다. 사람은 채점하지 않았습니다.

**상태**: 연습용입니다. 가게, 주문, 문서는 모두 가짜이고 실제 회사와 관계가 없습니다. 배포하지 않았고 실제 고객이 쓴 적이 없습니다. 로그인이 없어 내 컴퓨터(127.0.0.1)에서만 열립니다.

코드와 문서는 Claude Code와 함께 작성했습니다(커밋의 `Co-Authored-By`).

> **In English:** A customer-support agent for a fictional bedding shop. It looks up policies, 66 documents and orders over MCP, and opens cancel/return/exchange forms inside the chat (MCP Apps). The model has no tool to confirm a request; only the customer's screen does. Version 3 passed 109 of 120 runs (40 new conversations, 3 runs each; 34 of 40 passed every time), but 25 of the passing answers still contained a wrong or unsupported statement. The questions were written by Claude and graded by code and Claude, not by people. The current code is version 4, which fixes one shipping message in version 3 and has no score on new conversations. It is not deployed, has no login, and runs only on 127.0.0.1. Built with Claude Code. MIT license.

## 실행

Node 24 이상과 로그인된 [Claude Code](https://claude.com/claude-code)가 필요합니다. API 키는 쓰지 않지만 Claude Code 사용량을 씁니다. macOS에서만 확인했습니다.

```bash
npm install
npm test           # AI를 쓰지 않는 시험. 문서 검색을 준비하지 않았으면 1개는 건너뜀
npm start          # http://127.0.0.1:4310  (평가 결과는 /results, 단계별 시간은 /traces)
```

상품이나 쿠폰을 묻는 질문에는 문서 검색이 필요합니다. 없으면 "지금은 문서를 찾을 수 없다"고 답하고 나머지는 그대로 됩니다. 파이썬 3.12와 모델 파일(약 490MB, MIT)을 받습니다. 모델은 저장소에 들어 있지 않습니다.

```bash
python3.12 -m venv rag/.venv && rag/.venv/bin/pip install -r rag/requirements.txt
rag/.venv/bin/hf download intfloat/multilingual-e5-small \
  config.json model.safetensors tokenizer.json tokenizer_config.json special_tokens_map.json sentencepiece.bpe.model \
  --revision 614241f622f53c4eeff9890bdc4f31cfecc418b3 --local-dir models/e5-small
```

이미 다른 곳에 있으면 `RAG_PYTHON`(파이썬 경로)과 `E5_DIR`(모델 폴더)로 알려 주세요. 나머지 명령은 [여기](docs/구조.md#명령)에 있습니다.

## 어떻게 나눴나

| 누가 | 하는 일 |
|---|---|
| AI(claude-haiku-5-5) | 질문을 알아듣고, 도구를 골라 부르고, 결과를 말로 전함 |
| 코드 | 되는지, 배송비, 날짜를 계산함 |
| 고객 | 확인 창에서 눌러 확정함 |

도구는 MCP 서버로, 신청서는 MCP Apps 화면으로 만들었습니다. 상품과 쿠폰 같은 문서 66개는 낱말 검색(BM25)과 뜻 검색(multilingual-e5-small)을 합쳐 찾습니다.

| 찾은 문서를 펼친 모습 | 확정하기 전에 다시 묻는 창 |
|---|---|
| <img src="docs/shots/desktop-12-documents.png" alt="질문 아래에 찾은 문서 네 개와 AI의 답이 보이는 상담 화면" width="560"> | <img src="docs/shots/mobile-11-confirm.png" alt="상품, 이유, 낼 배송비 6,000원을 보여 주고 돌아가기와 확정 버튼이 있는 휴대폰 화면" width="220"> |

## 점수 더 보기

- **3판이 떨어진 11번 중 7번은 답이 맞았습니다.** 채점 규칙이 좁아 떨어뜨린 것입니다. 바로잡으면 120번 중 116번이지만, Claude가 결과를 본 뒤 바로잡은 값이라 대표값으로 쓰지 않습니다.
- 대화 5개는 앞에서 쓴 것과 거의 같습니다. 빼면 105번 중 100번, 35개 중 31개입니다.
- **4판에서 고친 것은 하나입니다.** 배송 계산 도구가 지금 시각만 알려 줘서 AI가 그것을 결제 마감처럼 말했습니다. 도구가 "오후 2시 전"을 적게 했습니다. 같은 대화를 다시 물었을 때 마감을 틀리거나 빠뜨린 답이 5번에서 0번이 됐지만, 이미 본 문제이고 고친 Claude가 읽고 센 것이라 성적이 아닙니다.
- **2판은 다른 새 대화 40개에서 120번 중 113번, 40개 중 36개였습니다.** 문제가 달라 3판과 비교할 수 없습니다. 어느 판이 나은지는 이 숫자로 모릅니다.
- 1판은 2판과 같은 대화 40개를 한 번씩 물어 9개를 통과했습니다. 채점 규칙이 잘못 통과시킨 3개를 빼면 6개입니다. 2판이 좋아진 것은 거의 모두 문서를 연결한 덕분입니다. 문서 없이 답할 수 있는 5개는 1판과 2판이 똑같이 다 맞혔습니다.
- 3판부터 검색 프로그램 하나를 모든 대화가 나눠 씁니다. 4판에서 다시 재니 대화가 여덟 개여도 0.9GB입니다(`node eval/search-load.ts shared`). 2판은 대화마다 하나씩 띄워 8.1GB였는데, 그 코드가 이 저장소에 없어 여기서 다시 잴 수는 없습니다.

![새 문제 점수와 종류별 막대가 보이는 평가 결과 화면](docs/shots/desktop-9-results.png)

저장된 대화에서 점수를 다시 계산하려면 `node eval/sealed3/summary.ts 9853221`(3판), `node eval/sealed2/summary.ts 5784dad`(2판), `node eval/sealed2/summary.ts cfaa9d9`(1판)를 돌리세요. AI를 쓰지 않습니다. 종류별 점수, 틀린 말, 앞 판의 시험은 [평가 자세히](docs/평가.md)에 있습니다. 문서에서 v1~v4는 1판~4판입니다. 이 저장소는 작업 기록 없이 새로 시작해서, 문제를 먼저 만들고 돌렸다는 순서를 커밋으로 확인할 수는 없습니다.

## 어디서 느렸나

![대화 하나를 단계별 시간 막대로 펼친 직원용 화면](docs/shots/desktop-17-trace.png)

직원용 화면(`/traces`)에서 대화를 고르면 모델 호출, 도구, 검색, 신청서 단계별 시간과 실패한 단계, 모델에게 준 문서 번호가 보입니다.

- **손님이 쓴 글, AI의 답, 도구에 넣은 값은 남기지 않습니다.** 가짜 이름·주소·전화번호로 대화한 뒤 기록 파일의 바이트를 뒤져 확인합니다(`test/trace.test.ts`). Claude Code도 대화를 저장하지 않게 띄웁니다. 질문은 답을 만들려고 모델(Anthropic)로 보냅니다.
- 기록은 내 컴퓨터의 `trace.sqlite`에만 쌓입니다. 기록이 실패해도 상담은 계속됩니다. `TRACE_DB=off`로 끕니다.
- 4판으로 짧은 대화 8개(답 10번)를 재니 **모델 호출이 시간의 91%**였고, 문서 검색은 0.4%였습니다. 표본이 작아 경향만 보여 줍니다(`node eval/trace-live.ts`).
- 이름은 OpenTelemetry GenAI 의미 규약 [v0.1.0](https://github.com/open-telemetry/semantic-conventions-genai/releases/tag/v0.1.0)(2026-11-21)을 따랐습니다. 아직 개발 단계(Development)라 바뀔 수 있어 `src/trace-names.ts` 한 파일에 모았습니다. OpenTelemetry 프로그램은 쓰지 않아 다른 관측 도구로 바로 보낼 수는 없습니다.

## 한계

- 실제 고객, 실제 주문, 운영 경험이 없습니다.
- 답이 문서에 있는데도 모른다고 하거나, 문서에 없는 까닭과 확인할 곳을 덧붙일 때가 있습니다. 4판에서도 남아 있습니다.
- 말투와 지어낸 내용을 따로 본 AI 채점은 사람 답과 맞춰 보지 않아 근거로 쓸 수 없습니다.
- 상담원에게 넘기거나 불량 사진을 받는 기능이 없습니다.

더 보기: [구조와 안전장치](docs/구조.md), [평가 자세히](docs/평가.md)

## License

MIT ([LICENSE](LICENSE)). 문서 검색 모델 [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)도 MIT이고, 모델 파일은 들어 있지 않습니다.
