"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const sourcePath = path.join(root, "app/HomeTasksData.ts");
const js = ts.transpileModule(fs.readFileSync(sourcePath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const loaded = new Module(sourcePath, module);
loaded.filename = sourcePath;
loaded.paths = Module._nodeModulePaths(path.dirname(sourcePath));
loaded._compile(js, sourcePath);

const {
  buildAdminWorkspaceTasks, buildAdminActiveWorkspaceTasks,
  buildAdminUnacceptedWorkspaceTasks, buildMyWorkspaceTasks,
  isTaskIssuedToAnotherDepartment
} = loaded.exports;

const task = (id, target, status, takenBy = null) => ({
  id, title: id, urgency: "current", created_by: "author",
  created_department: "analyst", target_department: target,
  assignee_id: takenBy, taken_by: takenBy, status,
  created_at: "2026-11-10T07:00:00Z", creator_name: "Автор",
  assignee_name: takenBy ? "Имя конкретного исполнителя" : null
});
const snapshot = {
  user_id: "admin1", department: "analyst", mode: "work", is_admin: true,
  tasks: [task("working", "analyst", "in_progress", "admin1")],
  admin_tasks: [
    task("admin-active", "admin", "in_progress", "admin2"),
    task("admin-pending", "admin", "not_started"),
    task("admin-done", "admin", "completed", "admin1")
  ],
  notes: []
};
const all = buildAdminWorkspaceTasks(snapshot);
assert.equal(all.length, 2, "badge should count accepted and pending admin tasks");
assert.deepEqual(all.map(x => x.action), ["finish", "take"]);
assert.ok(all.every(x => x.assignee === "Администраторы"));
assert.deepEqual(all.map(x => x.status), ["in_progress", "not_started"]);
assert.equal(buildAdminActiveWorkspaceTasks(snapshot).length, 1);
assert.equal(buildAdminUnacceptedWorkspaceTasks(snapshot).length, 1);
assert.equal(buildMyWorkspaceTasks(snapshot).length, 1);
assert.equal(buildMyWorkspaceTasks(snapshot)[0].id, "working");
assert.equal(buildAdminWorkspaceTasks({ ...snapshot, is_admin: false }).length, 0);
// Regression: historical procurement task must remain visible to author after role changes to analyst.
const priorRoleTask = task("historical-admin-task", "admin", "in_progress", "admin2");
priorRoleTask.created_by = "admin1";
priorRoleTask.created_department = "procurement";
assert.equal(isTaskIssuedToAnotherDepartment(priorRoleTask, "admin1", "analyst"), true);
assert.equal(isTaskIssuedToAnotherDepartment(priorRoleTask, "someone-else", "analyst"), false);
assert.equal(isTaskIssuedToAnotherDepartment(task("mine", "analyst", "not_started"), "author", "analyst"), false);
const right = fs.readFileSync(path.join(root, "app/HomeRightPanel.tsx"), "utf8");
assert.ok(!right.includes("home-right-panel-admin-status"), "no status line under task title");
assert.ok(right.includes("? adminAllTasks"), "work-mode Admin tab must use all admin tasks");
assert.ok(right.includes("tab.id === \"admin\" && adminTasksCount > 0"), "zero badge must disappear");
const board = fs.readFileSync(path.join(root, "app/tasks/TasksBoard.tsx"), "utf8");
assert.ok(board.includes('task.target_department === "admin" ? "Администраторы"'));
assert.ok(board.includes("task.created_by === snapshot.user_id && ("), "delete action only mounted for author");
assert.ok(board.includes("isTaskIssuedToAnotherDepartment(row, data.user_id, data.department)"));
const css = fs.readFileSync(path.join(root, "app/tasks/tasks.css"), "utf8");
assert.match(css, /thead th:nth-child\(n\+6\):nth-child\(-n\+9\)/);
assert.match(css, /\.tasks-finish-button \{ background: #11865d/);
// UI regressions: one action column, no browser confirmation and no tab wrapping.
assert.ok(!board.includes('"Действие", "Удалить"'), "remove the dedicated delete heading");
assert.ok(!board.includes('tasks-delete-cell'), "delete must use the action column");
assert.ok(board.includes('width: 202'), "action + delete widths must remain unchanged");
assert.ok(board.includes('colSpan={11}'), "empty task row must span 11 columns");
assert.ok(!board.includes('window.confirm("Удалить задачу'), "task deletion must not show a browser dialog");
assert.ok(board.includes('onClick={() => void onAction("delete", { id: task.id })}'));
assert.ok(board.includes('<dialog ref={dialog}') && board.includes('el.showModal()'));
assert.ok(!board.includes('tab === "other" && <tr'), "creation must not take a table row");
assert.ok(board.includes('onCancel=') && board.includes('onClick={() => setCreating(true)}'));
assert.ok(css.includes('@container taskBoard (width < 1771px)') && css.includes('@container taskBoard (width < 680px)'));
assert.ok(!css.includes('padding-right: 54px !important'), "action button must center in the full cell");
assert.match(css, /\.tasks-actions-cell\s*\{[^}]*text-align: center;[^}]*padding-right: 9px;/s);
assert.match(css, /\.tasks-table:not\(\.tasks-notes-table\) thead th:nth-child\(10\)/);
assert.match(css, /\.tasks-table:not\(\.tasks-notes-table\) thead th:last-child\s*\{/);
const panelCss = fs.readFileSync(path.join(root, "app/HomeRightPanel.css"), "utf8");
assert.match(panelCss, /home-right-panel--work \.home-right-panel-tabs\s*\{[^}]*flex-wrap: nowrap/s);
assert.match(panelCss, /home-right-panel--work \.home-right-panel-tab\s*\{[^}]*white-space: nowrap/s);
assert.match(panelCss, /home-right-panel--work \.home-right-panel-tabs\s*\{[^}]*justify-content: flex-start;[^}]*gap: 4px/s);
assert.ok(!panelCss.includes('justify-content: space-between;\n  gap: 2px;'), "tabs must not be spaced across entire panel");
assert.match(panelCss, /\.home-right-panel--work \.home-right-panel-tab--active\s*\{[^}]*background: var\(--ws-blue-soft\)/s);
assert.match(panelCss, /\.home-right-panel-admin-count-number\s*\{[^}]*translateY\(-1px\)/s);
assert.ok(right.includes('className="home-right-panel-admin-count-number"'), "badge digit needs its own alignment rule");
console.log("PASS Admin task UI: silent deletion, one action column, centered date and one-row tabs");
const rolesSource = fs.readFileSync(path.join(root, "app/tasks/TasksBoard.tsx"), "utf8");
assert.ok(rolesSource.includes('["category_manager", "Все КМ"]'), "common KM must be called Все КМ");
assert.ok(!rolesSource.includes('commercial_director'), "obsolete commercial director role must be unavailable to task authors");
assert.ok(!rolesSource.includes('Категорийные менеджеры (общий)'), "obsolete title must not show in the UI");
console.log("PASS Task departments: removed commercial director and renamed common category managers");
console.log("PASS Admin task refinements: centered action/header, compact single-row tabs, badge alignment and selected state");
// Layout and privacy regression checks for the personal notes task table.
const notesStart = board.indexOf('function NotesRow');
const notesEnd = board.indexOf('export default function TasksBoard');
const noteRow = board.slice(notesStart, notesEnd);
assert.ok(noteRow.includes('<TrashIcon />') && board.includes('import TrashIcon from "@/app/ui/TrashIcon"'), "notes must reuse the existing task trash icon");
assert.ok(noteRow.includes('className="tasks-delete-task"'), "notes must reuse the task delete style");
assert.ok(!noteRow.includes('window.confirm'), "delete personal notes immediately without browser confirmation");
assert.ok(!noteRow.includes('className="tasks-delete"'), "remove the inline × next to note text");
assert.ok(board.includes('<th>Статус</th><th>Действие</th>'), "notes need a final action column");
assert.ok(board.includes('colSpan={5}'), "notes empty state must span five columns");
assert.equal((board.match(/tasks-note-date-input/g) || []).length, 2, "both reminder inputs must use identical size styles");
assert.ok(board.includes('className={"tasks-toolbar" + (tab === "other" ?'), "recipient toolbar should be mode-specific");
assert.ok(board.includes("Отдел-получатель<select required"));
assert.match(css, /\.tasks-note-date > \.tasks-note-date-input\s*\{[^}]*width: 300px/s);
const commonKmMigration = fs.readFileSync(path.join(root, "supabase/migrations/20261111_shared_category_manager_task_access.sql"), "utf8");
assert.ok(commonKmMigration.includes("v_role='category_manager' and v_task.target_department='category_manager'"), "shared KM queue must be operable by category managers");
assert.ok(!commonKmMigration.includes("or v_role='manager'"), "unrelated departments cannot take shared KM jobs");
console.log("PASS Notes: reordered action column, consistent reminders and author-only trash");
console.log("PASS Admin queue: mixed statuses, badge, anonymous department assignment, work separation and styles");
