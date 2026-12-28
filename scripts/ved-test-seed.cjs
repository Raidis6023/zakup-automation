// Replace only the reviewed bootstrap keys so tests run against fictitious rows.
module.exports = (sql, values) => {
  let index = 0;
  const result = sql.replace(/[a-f0-9]{64}/g, () =>
    require("node:crypto").createHash("sha256").update(values[index++]).digest("hex"));
  require("node:assert/strict").equal(index, values.length);
  return result;
};
