// Name the source behind a long-animation-frame script entry: the served
// bundle is minified, its char position means nothing to a reader.
// web-jank-probe.sh --map built the same sources with sourcemaps; the build
// ids differ, so the position is found by its code text, not its offset.
//
//   node map.cjs WEB_DIR SERVED_DIR MAP_ASSETS_DIR < R.json > R.json
const fs = require("node:fs");
const path = require("node:path");
const [web, served, mapped] = process.argv.slice(2);
const { SourceMapConsumer } = require(
  require.resolve("source-map-js", {
    paths: [web, path.join(web, "node_modules/.pnpm/node_modules")],
  }),
);
const run = JSON.parse(fs.readFileSync(0, "utf8"));
const bundles = fs
  .readdirSync(mapped)
  .filter(
    (f) => f.endsWith(".js") && fs.existsSync(path.join(mapped, f + ".map")),
  )
  .map((f) => ({
    code: fs.readFileSync(path.join(mapped, f), "utf8"),
    map: new SourceMapConsumer(
      JSON.parse(fs.readFileSync(path.join(mapped, f + ".map"), "utf8")),
    ),
  }));
for (const item of run.top ?? []) {
  const file = path.join(served, item.file || "-");
  if (!item.file || !fs.existsSync(file) || !(item.pos >= 0)) continue;
  const snippet = fs.readFileSync(file, "utf8").slice(item.pos, item.pos + 80);
  for (const b of bundles) {
    const at = b.code.indexOf(snippet);
    if (at < 0) continue;
    const before = b.code.slice(0, at);
    const line = before.split("\n").length;
    const column = at - before.lastIndexOf("\n") - 1;
    const o = b.map.originalPositionFor({ line, column });
    if (o.source)
      item.source = `${o.source.replace(/^.*?\/(web\/src|node_modules\/\.pnpm)\//, "$1/")}:${o.line}`;
    break;
  }
}
process.stdout.write(JSON.stringify(run));
