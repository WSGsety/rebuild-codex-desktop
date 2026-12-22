const test = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("acorn");
const { addCompatLayer, removeExecutionAlias } = require("./patch-skydive-portable");

const SPAWN = [
  "const child=(0,le.spawn)(s,[],{cwd:tR().dirname(s),stdio:\"ignore\",windowsHide:!0,",
  "env:{SystemRoot:process.env.SystemRoot,USERPROFILE:process.env.USERPROFILE,",
  "SKYDIVE_SETTINGS_SOCKET:t,SKYDIVE_SETTINGS_TOKEN:r}});",
].join("");

test("Skydive direct-spawn 的 env 加入 RunAsInvoker 兼容层", () => {
  const result = addCompatLayer(SPAWN);

  assert.equal(result.changed, true);
  assert.match(
    result.source,
    /env:\{__COMPAT_LAYER:"RunAsInvoker",SystemRoot:process\.env\.SystemRoot/,
  );
  assert.doesNotThrow(() => parse(result.source, { ecmaVersion: "latest" }));
});

test("Skydive 兼容层补丁可重复执行", () => {
  const once = addCompatLayer(SPAWN).source;

  const again = addCompatLayer(once);

  assert.equal(again.changed, false);
  assert.equal(again.source, once);
});

test("只修改 Skydive 的 env，不改其他 spawn 调用", () => {
  const other = SPAWN.replace("SKYDIVE_SETTINGS_SOCKET", "UNRELATED_PIPE");
  assert.equal(addCompatLayer(other).changed, false);
});

test("没有 Skydive 的旧版构建不报错也不改动", () => {
  const old = "const x={env:{SystemRoot:process.env.SystemRoot,FOO:1}};";

  const result = addCompatLayer(old);

  assert.equal(result.changed, false);
  assert.equal(result.source, old);
});

test("移除执行别名字段且保留其他包字段", () => {
  const pkg = {
    name: "openai-codex-electron",
    version: "26.1215.41732",
    codexSkydiveExecutionAlias: "openai-skydive-taskbar.exe",
    codexWindowsAppContainedCore: "0",
  };

  const result = removeExecutionAlias(pkg);

  assert.equal(result.changed, true);
  assert.equal("codexSkydiveExecutionAlias" in result.pkg, false);
  assert.equal(result.pkg.codexWindowsAppContainedCore, "0");
  assert.equal(pkg.codexSkydiveExecutionAlias, "openai-skydive-taskbar.exe");
});

test("移除执行别名字段可重复执行", () => {
  const once = removeExecutionAlias({ codexSkydiveExecutionAlias: "x.exe" }).pkg;

  const again = removeExecutionAlias(once);

  assert.equal(again.changed, false);
  assert.deepEqual(again.pkg, once);
});
