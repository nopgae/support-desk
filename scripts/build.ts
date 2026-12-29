// 화면 여섯 개를 각각 파일 하나짜리 HTML로 묶는다. MCP Apps 화면은 한 파일이어야 전달하기 쉽다.
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../web/", import.meta.url));
for (const page of ["host", "sandbox", "order-card", "request-form", "results", "traces"]) {
  await build({
    root, logLevel: "warn", configFile: false, plugins: [viteSingleFile()],
    build: { outDir: "../dist", emptyOutDir: false, rollupOptions: { input: `${root}${page}.html` } },
  });
}
