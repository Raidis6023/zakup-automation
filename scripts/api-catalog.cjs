// Only build-time templates can be persisted. Never infer names from live URLs.
const fs = require("node:fs");
const ts = require("typescript");
const files = fs.readdirSync("app/api", { recursive: true })
  .map(name => "app/api/" + name.replaceAll("\\", "/"))
  .filter(name => name.endsWith("/route.ts")).sort();
const program = ts.createProgram(files, { noResolve: true, noLib: true, types: [] });
const checker = program.getTypeChecker();
const routes = {};
for (const file of files) {
  const route = file.slice(3, -"/route.ts".length).replace(/\/\([^/]+\)/g, "");
  const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(file));
  const methods = checker.getExportsOfModule(moduleSymbol).map(e => e.name)
    .filter(m => /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/.test(m)).sort();
  if (!methods.length || routes[route] || route.includes("...")) throw Error("Check API template " + route);
  routes[route] = methods;
}
const lines = Object.keys(routes).sort().map(route => '  ' + JSON.stringify(route) + ': ' + JSON.stringify(routes[route]));
const target = "lib/api-usage/routes.json";
const data = "{\n" + lines.join(",\n") + "\n}\n";
if (!fs.existsSync(target) || fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n") !== data) {
  fs.writeFileSync(target, data);
}
console.log("API templates", files.length, "methods", Object.values(routes).flat().length);
