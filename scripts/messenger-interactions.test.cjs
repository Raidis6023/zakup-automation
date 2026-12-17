// Pure UI behavior, with local calendar boundaries independent of the timezone of CI.
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const source = fs.readFileSync("app/messenger/chatInteractions.ts", "utf8");
const api = {};
new Function(
  "exports",
  ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText,
)(api);

const now = new Date(2027, 0, 1, 0, 1);
assert.equal(api.chatTimestamp(new Date(2027, 0, 1, 0, 0).toISOString(), now), "00:00");
assert.equal(api.chatTimestamp(new Date(2026, 11, 31, 0, 0).toISOString(), now), "Вчера");
assert.equal(api.chatTimestamp(new Date(2026, 11, 30, 23, 59).toISOString(), now), "Давно");
assert.equal(api.chatTimestamp("invalid", now), "");
assert.equal(api.mentionAt("test@panda.ru", 10), null);
assert.equal(api.mentionAt("Привет @", 8).query, "");
assert.deepEqual(api.mentionAt("@Ив", 3), { start: 0, end: 3, query: "ив" });
assert.deepEqual(api.insertMention("А @Ив тут", 2, 5, "Иван Петров"), {
  text: "А @Иван Петров тут",
  caret: 15,
});
assert.deepEqual(api.insertMention("@", 0, 1, "Лев"), { text: "@Лев ", caret: 5 });
console.log("PASS messenger calendar labels, mention detection, editing at cursor and email exclusions");
