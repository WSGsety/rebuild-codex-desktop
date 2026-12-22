#!/usr/bin/env node
/**
 * Post-sync patch: 让 Windows 便携包的 Skydive 能启动
 *
 * 上游 26.1215 起 Windows 包带 _asar/package.json 的
 * codexSkydiveExecutionAlias。JS 据此走 windows-account.node 的 launchSkydive()：
 * 用 %LOCALAPPDATA%\Microsoft\WindowsApps\<alias> 执行别名启动 Skydive.exe，
 * 再用 GetPackageFullName()/QueryFullProcessImageNameW()/TokenUIAccess 检查新进程，
 * 要求它拥有 MSIX 包标识、镜像路径一致且带 UIAccess。
 *
 * 便携 7z 没有注册 MSIX。GetPackageFullName() 返回
 * APPMODEL_ERROR_NO_PACKAGE (0x80073D54，中文“该进程没有程序包标识符。”)，
 * Skydive 根本起不来。修复分两步，只作用于 win：
 *
 *  A. 从 _asar/package.json 移除 codexSkydiveExecutionAlias。JS 会改走上游已有的
 *     win32 direct-spawn 分支：child_process.spawn(resources/skydive/Skydive.exe)，
 *     通过 SKYDIVE_SETTINGS_SOCKET 环境变量握手，不再调用原生包激活。
 *  B. 给该子进程的 env 加 __COMPAT_LAYER:"RunAsInvoker"。Skydive.exe 的清单声明
 *     uiAccess="true"；在 MSIX 之外（非受信目录）CreateProcess 会以
 *     ERROR_ELEVATION_REQUIRED 拒绝该镜像。RunAsInvoker 让系统把清单视为
 *     asInvoker/uiAccess=false，于是能从便携目录启动，但不会取得 UIAccess
 *     （不能操作已提权窗口，普通桌面仍可用）。
 *
 * 两步缺一不可：只删别名，spawn 会撞 740；只加 compat，JS 仍走别名路径。
 *
 * Usage:
 *   node scripts/patch-skydive-portable.js [win]   # Apply patch
 *   node scripts/patch-skydive-portable.js --check # Dry-run
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { locateBundlesByContent, relPath, SRC_DIR } = require("./patch-util");

const FIELD = "codexSkydiveExecutionAlias";
const ENV_PREFIX = "env:{SystemRoot:process.env.SystemRoot";
const DIRECT_SPAWN_MARKER = "SKYDIVE_SETTINGS_SOCKET";
const COMPAT_LAYER = "__COMPAT_LAYER";
const COMPAT_LAYER_VALUE = "RunAsInvoker";
const COMPAT_MARKER = `env:{${COMPAT_LAYER}:`;

function syntaxOk(file) {
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

/** 在 Skydive direct-spawn 的 env 对象字面量里加 __COMPAT_LAYER。 */
function addCompatLayer(source) {
  if (!source.includes(DIRECT_SPAWN_MARKER)) return { source, changed: false };
  if (source.includes(COMPAT_MARKER)) return { source, changed: false };

  const first = source.indexOf(ENV_PREFIX);
  if (first === -1) {
    throw new Error("未找到 Skydive direct-spawn 的 env:{SystemRoot,...} 字面量");
  }
  if (source.indexOf(ENV_PREFIX, first + 1) !== -1) {
    throw new Error("Skydive direct-spawn 的 env 字面量出现多次，拒绝猜测要改哪一处");
  }

  const insertAt = first + "env:{".length;
  const source2 =
    source.slice(0, insertAt) +
    `${COMPAT_LAYER}:${JSON.stringify(COMPAT_LAYER_VALUE)},` +
    source.slice(insertAt);
  return { source: source2, changed: true };
}

/** 去掉 package.json 的 codexSkydiveExecutionAlias。 */
function removeExecutionAlias(pkg) {
  if (!(FIELD in pkg)) return { pkg, changed: false };
  const next = { ...pkg };
  delete next[FIELD];
  return { pkg: next, changed: true };
}

function main() {
  const args = process.argv.slice(2);
  const isCheck = args.includes("--check");
  const platform = args.find((a) => ["mac-arm64", "mac-x64", "win"].includes(a));

  if (platform && platform !== "win") {
    console.log(`   [skip] Skydive 便携修复只适用于 Windows（收到 ${platform}）`);
    return;
  }

  const pkgPath = path.join(SRC_DIR, "win", "_asar", "package.json");
  if (!fs.existsSync(pkgPath)) {
    console.log("   [skip] src/win/_asar/package.json not found; run sync-upstream first");
    return;
  }

  const skydiveExe = path.join(SRC_DIR, "win", "skydive", "Skydive.exe");
  if (!fs.existsSync(skydiveExe)) {
    console.log("   [skip] 该版本没有 Skydive.exe，无需处理");
    return;
  }

  console.log("\n-- Skydive 便携修复");

  // A. package.json：去掉执行别名，强制走上游已有的 win32 direct-spawn 分支。
  {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    const result = removeExecutionAlias(pkg);
    if (!result.changed) {
      console.log(`   [ok] ${FIELD} 已移除`);
    } else if (isCheck) {
      console.log(`   [?] ${FIELD}: 将移除（dry-run）`);
    } else {
      fs.writeFileSync(pkgPath, JSON.stringify(result.pkg, null, 2) + "\n", "utf-8");
      console.log(`   [ok] 已移除 ${FIELD}`);
    }
  }

  // B. direct-spawn env：让 Windows 忽略 Skydive.exe 清单里的 uiAccess=true。
  const bundles = locateBundlesByContent({
    dir: "build",
    platform: "win",
    // 已打补丁的包不再有 ENV_PREFIX，再次运行也应识别为已处理。
    filter: (s) => s.includes(DIRECT_SPAWN_MARKER) &&
      (s.includes(ENV_PREFIX) || s.includes(COMPAT_MARKER)),
  });

  if (bundles.length === 0) {
    throw new Error("未找到 Skydive direct-spawn 分支；上游布局可能已变化，拒绝继续");
  }

  for (const bundle of bundles) {
    console.log(`\n-- [win] ${relPath(bundle.path)}`);
    const original = fs.readFileSync(bundle.path, "utf-8");
    const result = addCompatLayer(original);

    if (!result.changed) {
      console.log(`   [ok] ${COMPAT_LAYER} 已存在`);
      continue;
    }
    if (isCheck) {
      console.log(`   [?] 将给 Skydive direct-spawn env 添加 ${COMPAT_LAYER}=${COMPAT_LAYER_VALUE}（dry-run）`);
      continue;
    }

    const tmp = `${bundle.path}.skydive-tmp.js`;
    fs.writeFileSync(tmp, result.source, "utf-8");
    if (!syntaxOk(tmp)) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`补丁产生了语法错误: ${relPath(bundle.path)}，已放弃写入`);
    }
    fs.renameSync(tmp, bundle.path);
    console.log(`   [ok] 已添加 ${COMPAT_LAYER}=${COMPAT_LAYER_VALUE}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[x] ${error.message}`);
    process.exit(1);
  }
}

module.exports = { addCompatLayer, removeExecutionAlias };
