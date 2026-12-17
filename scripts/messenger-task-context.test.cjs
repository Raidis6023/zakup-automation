const assert = require("node:assert/strict");
const { orderNumber, threadRoots } = require("../app/messenger/discussion.ts");
const { taskContext } = require("../app/tasks/taskContext.ts");

assert.equal(orderNumber("Обсуждение заказа"), undefined);
assert.equal(orderNumber("Поставка 2026"), undefined);
assert.equal(orderNumber("Заказ №123-45"), "123-45");
assert.equal(orderNumber("ВЭД · ЗАКАЗ #72"), "72");
const roots = threadRoots([{ id: 1 }, { id: 2 }, { id: 3, quote: { id: 1 } }, { id: 4, quote: { id: 3 } }]);
assert.deepEqual([...roots.values()], [1, 2, 1, 1]);
const source = "/messenger?chat=12345678-1234-1234-1234-123456789abc&message=26";
const header = "Срок · 22.12.2026\nПредложенный исполнитель · Иван\nИсточник · " + source + "\n";
assert.deepEqual(taskContext(header + "Тест"), { header, deadline: "22.12.2026", person: "Иван", source, text: "Тест" });
assert.equal(taskContext("Источник · https://example.com\n").source, undefined);
assert.equal(taskContext("Обычный комментарий").text, "Обычный комментарий");
console.log("PASS order numbers, nested replies, task context and restricted message links");
