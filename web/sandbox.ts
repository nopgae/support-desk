// 상담 화면(바깥)과 MCP Apps 화면(안쪽) 사이의 틀. 공식 예제(ext-apps/examples/basic-host)의 방식을 줄여 썼다.
// 다른 출처에서 열리므로 안쪽 화면은 상담 화면의 쿠키나 내용에 손댈 수 없고, 정해진 메시지만 오간다.
const host = new URL(document.referrer).origin;
if (new URL(host).hostname !== location.hostname || host === location.origin) throw new Error("허용하지 않은 곳에서 열었습니다.");

const inner = document.createElement("iframe");
inner.title = "신청 화면";
inner.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
document.body.append(inner);

window.addEventListener("message", ({ source, origin, data }: MessageEvent) => {
  if (source === window.parent && origin === host) {
    if (data?.method === "ui/notifications/sandbox-resource-ready") {
      const doc = inner.contentDocument!;
      doc.open();
      doc.write(data.params.html);
      doc.close();
    } else {
      inner.contentWindow!.postMessage(data, location.origin);
    }
  } else if (source === inner.contentWindow && origin === location.origin) {
    window.parent.postMessage(data, host);
  }
});

window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/sandbox-proxy-ready", params: {} }, host);
