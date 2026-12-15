import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/stdio.ts", "src/http.ts"],
  format: ["esm"],
  dts: { entry: ["src/index.ts"] },
  clean: true,
  target: "node18",
  sourcemap: false,
  minify: false,
  splitting: true,
});
