// Checks the recorded reference against the current repository. No access to PANDA required.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import compareFrames from "../docs/ui-passport/compare.js";
const root = fileURLToPath(new URL("../", import.meta.url));
const base = path.join(root, "docs/ui-passport");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const book = read("docs/ui-passport/README.md");
const web = read("docs/ui-passport/passport.js");
const css = read("docs/ui-passport/passport.css");
const source = read("app/ui/tokens.css");
const theme = read("app/ui/theme-palettes.ts");
const styles = source.split('html[data-theme="dark"]');
const property = (text, key) => {
  const match = text.match(new RegExp("--" + key + ":\\s*([^;]+);"));
  assert.ok(match, key);
  return match[1].trim();
};

for (const [, dest] of book.matchAll(/\]\(([^)]+)\)/g)) {
  if (!dest.startsWith("https://")) assert.ok(fs.existsSync(path.join(base, dest)), dest);
}
for (const [, dest] of web.matchAll(/"([\w./-]+\.(?:tsx|css))"/g)) {
  assert.ok(fs.existsSync(path.join(root, "app", dest)), dest);
}
assert.match(read("AGENTS.md"), /docs\/ui-passport\/README\.md/);
assert.match(theme, /defaultPalette = "graphite-copper"/);
const palette = theme.split("id: defaultPalette")[1].split("},")[0];
const colors = [...book.matchAll(/\x60--ui-theme-([a-z-]+)\x60 \| (#[\da-f]{6}) \| (#[\da-f]{6})/g)];
assert.equal(colors.length, 10);
const [night, day] = css.split(":root[data-theme=light]");
for (const [, role, light, dark] of colors) {
  assert.equal(property(styles[0], "ui-theme-" + role), light);
  assert.equal(property(styles[1] + styles[0], "ui-theme-" + role), dark);
  assert.equal(property(night, role), dark);
  assert.equal(property(day.split("}")[0] + night, role), light);
}
for (const [i, mode] of ["light", "dark"].entries()) {
  const line = palette.split(mode + ": [")[1].split("]")[0];
  assert.deepEqual(line.match(/#[\da-f]{6}/g), colors.map(entry => entry[i+2]));
}
for (const [key, value] of Object.entries({
  "sidebar-expanded":264, "sidebar-collapsed":64, "topbar-height":48,
  "control-height":36, "control-height-compact":32, "control-radius":8,
  "control-gap":8, "surface-radius":12, "surface-section-gap":18, "surface-grid-gap":12,
  "panel-header-height":72, "panel-icon-size":42, "table-header-height":36,
  "table-row-height":36, "dialog-small":420, "dialog-default":560, "dialog-wide":760
})) assert.equal(property(source, "ui-" + key), value + "px", key);
for (const [role, size] of Object.entries({
  page:"650 24px/30px", section:"650 18px/24px", panel:"600 16px/22px",
  body:"400 14px/20px", metric:"600 20px/26px", control:"600 13px/18px",
  table:"400 13px/18px", label:"500 12px/16px", meta:"400 11px/15px"
})) assert.equal(property(source, "ui-font-" + role), size + " var(--ui-font-family)", role);

async function checkImages() {
  const folder = path.join(base, "shots");
  const actual = fs.readdirSync(folder).sort();
  const expected = ["orders-dark.jpg", "orders-light.jpg"];
  for (const [, key] of web.matchAll(/^  \["([a-z-]+)", "[^"]+", "[^"]+", "\//gm)) {
    if (key.endsWith("-dark")) expected.push(key + ".jpg");
    else expected.push(key + "-dark.jpg", key + "-light.jpg");
  }
  for (const width of [1920, 1050, 650, 390]) expected.push("ved-" + width + ".jpg");
  assert.deepEqual(actual, expected.sort());
  const sizes = new Map();
  for (const name of actual) {
    const image = sharp(path.join(folder, name), {failOn:"warning"});
    const meta = await image.metadata();
    assert.equal(meta.format, "jpeg", name);
    assert.ok(!meta.exif && !meta.xmp, name + " contains metadata");
    await image.raw().toBuffer();
    sizes.set(name, [meta.width, meta.height]);
    if (name.endsWith("-light.jpg")) {
      assert.deepEqual(sizes.get(name.replace("-light", "-dark")), sizes.get(name), name);
    }
  }
  const load = async name => {
    const {data,info} = await sharp(path.join(folder, name)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    return {width:info.width, height:info.height, read:() => ({data:Buffer.from(data)})};
  };
  const dark = await load("orders-dark.jpg");
  const light = await load("orders-light.jpg");
  assert.equal(compareFrames(dark, dark).count, 0);
  assert.ok(compareFrames(dark, light).count > 0.95 * dark.width * dark.height);
  assert.match(compareFrames(dark, await load("ved-390.jpg")).error, /Размеры различаются/);
  const pixel = value => ({width:1, height:1, read:() => ({data:[value,0,0,255]})});
  assert.equal(compareFrames(pixel(0), pixel(24)).count, 0);
  assert.equal(compareFrames(pixel(0), pixel(25)).count, 1);
  console.log("PASS ui-passport ·", actual.length, "screenshots, links, fonts, dimensions, both themes and image comparison");
}
checkImages().catch(error => { console.error(error); process.exitCode = 1; });
