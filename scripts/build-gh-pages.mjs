import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

const root = process.cwd();
const apiDir = path.join(root, "src", "app", "api");
const stashDir = path.join(root, ".api-stash-static-build");
const outDir = path.join(root, "out");
const nextBin = path.join(root, "node_modules", ".bin", "next");

let moved = false;

try {
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  if (fs.existsSync(apiDir)) {
    fs.renameSync(apiDir, stashDir);
    moved = true;
  }

  execFileSync(nextBin, ["build"], {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      STATIC_EXPORT: "1",
      NEXT_PUBLIC_STATIC_DEMO: "1",
      NEXT_PUBLIC_BASE_PATH:
        process.env.NEXT_PUBLIC_BASE_PATH ?? "/vietnam-influencer-platform",
    },
  });

  // Ensure GitHub Pages serves _next/ assets without Jekyll filtering
  fs.writeFileSync(path.join(outDir, ".nojekyll"), "");
  const indexHtml = path.join(outDir, "index.html");
  if (fs.existsSync(indexHtml)) {
    fs.copyFileSync(indexHtml, path.join(outDir, "404.html"));
  }
  console.log("✔ Built static GitHub Pages bundle into ./out");
} finally {
  if (moved && fs.existsSync(stashDir)) {
    fs.renameSync(stashDir, apiDir);
  }
}
