import { div } from "gpui-kit";
import { shared, setShared, exec, window, readTextFile } from "herdr";
import { SETUP_KEY, INSTALL_TIMEOUT, DEPENDENCY_CHECK_TIMEOUT, INSTALL_EXIT_MARKER, INSTALLER_NAMES, DEPENDENCIES, PLAYER_START_ERROR, CHECK_ERROR, LINUX_INSTALL, missingPackages, dependencyStatusMessage, wingetCommand, powerShellArgs, powerShellString, probeWinget, windowsInstallScript, needsYtDlp, resetDetectedPythonBin, PLAYER_FILE, pathFromAppHome, hostPlatform, windowPlatform, hostAppHomeSync, getPythonBin, playerFileNotFound, execPlayer, readPlayerResponse, describeCheckFailure, findHomebrew } from "./deps.js";

export function renderInstallProgress(self, setup) {
  const text = self.installProgress?.logPath === setup?.logPath && self.installProgress?.text;
  return div()
    .w_full()
    .truncate()
    .text_size(10)
    .text_color("#a6adc8")
    .tooltip(text || "正在等待安装程序输出…")
    .child(text || "正在等待安装程序输出…");
}

export function pollSetup(self, cx) {
  const setup = shared(SETUP_KEY);
  if (!setup?.installing || self.readingInstallProgress) return;
  const expiresAt = setup.expiresAt ?? setup.startedAt + 180000;
  if (!setup.startedAt || Date.now() >= expiresAt) {
    setShared(SETUP_KEY, null);
    if (setup.logPath) self.removeInstallLog(setup);
    const terminal = setup.platform === "windows" ? "打开 PowerShell" : "打开终端";
    self.installMsg = `安装超时。请点击重新检测或使用「${terminal}」。`;
    if (setup.ytDlpOnly) self.error = `yt-dlp 安装超时。请重试或使用「${terminal}」。`;
    cx.notify();
    return;
  }
  if (!setup.logPath || setup.verifying) return;

  self.readingInstallProgress = true;
  cx.spawn(async (cx) => {
    let exitCode = null;
    try {
      const result = await (setup.platform === "windows"
        ? exec("powershell.exe", powerShellArgs(`[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Content -Tail 25 -Encoding UTF8 -LiteralPath ${powerShellString(setup.logPath)}`), { on: null, timeout: 3000 })
        : exec("/usr/bin/tail", ["-c", "4096", setup.logPath], { timeout: 2000 })).catch(() => null);
      const current = shared(SETUP_KEY);
      if (current?.logPath !== setup.logPath || current.verifying || result?.code !== 0) return;
      const lines = result.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .split(/[\r\n]+/).map((line) => line.trim()).filter((line) => /[\p{L}\p{N}]/u.test(line));
      const lastLine = lines.pop();
      const marker = lastLine?.startsWith(INSTALL_EXIT_MARKER) ? lastLine.slice(INSTALL_EXIT_MARKER.length) : null;
      if (marker !== null && /^-?\d+$/.test(marker)) exitCode = Number(marker);
      const detail = marker === null ? lastLine : lines.pop();
      if (detail && (self.installProgress?.logPath !== setup.logPath || self.installProgress.text !== detail)) {
        self.installProgress = { logPath: setup.logPath, text: detail };
        cx.notify();
      }
    } finally {
      self.readingInstallProgress = false;
    }
    if (exitCode !== null) await self.finishInstall(setup, exitCode, cx);
  });
}

export function removeInstallLog(self, setup) {
  const result = setup.platform === "windows"
    ? exec("powershell.exe", powerShellArgs(`Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath ${powerShellString(setup.logPath)}`), { on: null, timeout: 3000 })
    : exec("/bin/rm", ["-f", setup.logPath], { timeout: 2000 });
  result.catch(() => null);
}

export async function installDependencies(self, platform, packages, ytDlpOnly, cx) {
  if (self.installing) return;
  const useWinget = platform === "windows" ? await probeWinget() : true;
  const startedAt = Date.now();
  const setup = {
    installing: true,
    platform,
    packages,
    msg: platform === "windows" && !useWinget
      ? `未找到 WinGet。正在直接下载 ${packages.join("、")}...`
      : `正在通过 ${INSTALLER_NAMES[platform]} 安装 ${packages.join("、")}...`,
    startedAt,
    expiresAt: startedAt + INSTALL_TIMEOUT + 15000,
    logPath: pathFromAppHome(`.music-install-${startedAt}-${packages.join("-")}.log`, hostAppHomeSync()),
    ytDlpOnly
  };
  self.installMsg = null;
  self.installSuccess = null;
  self.installProgress = null;
  setShared(SETUP_KEY, setup);
  cx.notify();

  let command = ["/bin/sh", "-c", LINUX_INSTALL, "pixel-hq-linux-install", ...packages];
  if (platform === "macos") {
    const brew = await findHomebrew();
    if (shared(SETUP_KEY)?.logPath !== setup.logPath) return;
    if (!brew) {
      await self.finishInstall(setup, null, cx);
      return;
    }
    command = [brew, "install", ...packages];
  }

  const script = `umask 077
log=$1
shift
{
printf 'Starting installer…\\n'
NONINTERACTIVE=1 HOMEBREW_NO_COLOR=1 HOMEBREW_NO_EMOJI=1 "$@"
result=$?
printf '\\n${INSTALL_EXIT_MARKER}%s\\n' "$result"
exit "$result"
} > "$log" 2>&1`;
  const result = await (platform === "windows"
    ? exec("powershell.exe", powerShellArgs(windowsInstallScript(setup.logPath, pathFromAppHome("tools"), packages, useWinget)), { on: null, timeout: INSTALL_TIMEOUT })
    : exec("/bin/sh", ["-c", script, "pixel-hq-install", setup.logPath, ...command], { timeout: INSTALL_TIMEOUT })).catch(() => null);
  await self.finishInstall(setup, result?.code ?? -1, cx);
}

export async function finishInstall(self, setup, exitCode, cx) {
  const current = shared(SETUP_KEY);
  if (current?.logPath !== setup.logPath || current.verifying) return;
  setShared(SETUP_KEY, {
    ...setup,
    verifying: true,
    expiresAt: Date.now() + 60000,
    msg: setup.ytDlpOnly ? "正在验证 yt-dlp 安装..." : "正在验证音频依赖..."
  });
  let nextPackages = [];
  let repairPlayer = false;
  let stageInstalled = false;
  try {
    const deps = await self.checkDeps(cx);
    if (shared(SETUP_KEY)?.logPath !== setup.logPath) return;
    const packages = setup.packages ?? (setup.ytDlpOnly ? ["yt-dlp"] : ["ffmpeg", "yt-dlp"]);
    const installed = deps && packages.every((name) => deps[DEPENDENCIES[name]] === true);
    stageInstalled = Boolean(installed);
    if (setup.ytDlpOnly && deps?.has_ytdlp) {
      self.finishYtDlpInstall(cx);
    } else if (!installed) {
      let message = exitCode === null
        ? "未找到 Homebrew。请先安装 Homebrew，然后点击重新检测。"
        : exitCode === 0
          ? "无法验证所需依赖。手动安装完成后请点击重新检测。"
          : "自动安装失败。请参考配置指南手动安装。";
      if (deps?.check_error) message = deps.check_error;
      message += ` 安装日志已保存至 ${setup.logPath}。`;
      self.installMsg = message;
      if (setup.ytDlpOnly) self.error = `无法安装 yt-dlp。${message}`;
      else self.showGuide = true;
    } else if (packages.includes("python")) {
      nextPackages = missingPackages(deps);
      repairPlayer = deps.player_file_missing;
    }
    if (installed && !setup.ytDlpOnly && !nextPackages.length && deps.has_player) {
      self.showInstallSuccess("音频引擎已就绪。", cx);
    }
  } finally {
    if (shared(SETUP_KEY)?.logPath === setup.logPath) {
      setShared(SETUP_KEY, null);
      if (stageInstalled) self.removeInstallLog(setup);
      cx.notify();
    }
  }
  if (repairPlayer) await self.runAutoInstall(setup.platform, cx);
  else if (nextPackages.length) await self.installDependencies(setup.platform, nextPackages, false, cx);
}

export function showInstallSuccess(self, message, cx) {
  self.installSuccess = message;
  cx.timer?.after(4000, (cx) => {
    if (self.installSuccess === message) {
      self.installSuccess = null;
      cx.notify();
    }
  });
}

export async function checkDeps(self, cx, keepGuide = false) {
  resetDetectedPythonBin();
  const python = await getPythonBin();
  if (hostPlatform && self.guideTab === windowPlatform()) self.guideTab = hostPlatform;
  const hasWinget = self.platform() === "windows" ? await probeWinget() : null;
  const result = python ? await execPlayer(python, ["check"], DEPENDENCY_CHECK_TIMEOUT).catch((error) => ({ error })) : null;
  const res = result?.code === 0 ? readPlayerResponse(result) : null;
  const isCapability = (value) => value === true || value === false || value === null;
  if (res?.status !== "ok" || !isCapability(res.has_player) || !isCapability(res.has_ytdlp)) {
    const playerFileMissing = playerFileNotFound(result) &&
      await readTextFile(pathFromAppHome(PLAYER_FILE)).catch(() => undefined) === null;
    const checkError = playerFileMissing
      ? "缺少音乐盒的 player.py。请点击自动安装以恢复。"
      : python ? describeCheckFailure(result) : null;
    self.depStatus = { has_python: Boolean(python), has_player: null, has_ytdlp: null, has_winget: hasWinget, check_error: checkError, player_file_missing: playerFileMissing };
    self.showGuide = true;
    if (checkError) self.installMsg = checkError;
    if (cx) cx.notify();
    return self.depStatus;
  }
  const restoredPlayer = res.has_player && self.depStatus && self.depStatus.has_player !== true;
  const previousCheckError = self.depStatus?.check_error;
  self.depStatus = { ...res, has_python: true, has_winget: hasWinget };
  self.showGuide = keepGuide || !res.has_player;
  if (res.check_error) self.installMsg = res.check_error;
  else if (self.installMsg === previousCheckError || self.installMsg === CHECK_ERROR) self.installMsg = null;
  const setup = shared(SETUP_KEY);
  if (res.has_player && (restoredPlayer || setup?.verifying)) {
    if (self.error === PLAYER_START_ERROR) self.error = null;
    const music = shared("pixel-hq.music");
    if (music?.status === "error" && music.error === PLAYER_START_ERROR) {
      setShared("pixel-hq.music", { ...music, status: "idle", error: null });
    }
  }
  if (setup?.installing && !setup.expiresAt && res.has_player && res.has_ytdlp) {
    setShared(SETUP_KEY, null);
  }
  if (cx) cx.notify();
  return self.depStatus;
}

export function runSetupCheck(self, install, cx) {
  if (self.setupChecking || self.installing) return;
  self.setupChecking = true;
  self.installMsg = "正在检测 Python 和音频依赖…";
  const tab = self.guideTab;
  cx.notify();

  return cx.spawn(async (cx) => {
    try {
      if (install) await self.runAutoInstall(tab, cx);
      else self.installMsg = dependencyStatusMessage(await self.checkDeps(cx, true));
    } catch {
      self.installMsg = "无法检测音乐盒依赖。请点击重新检测或使用下方命令手动配置。";
    } finally {
      self.setupChecking = false;
      cx.notify();
    }
  });
}

export async function openTerminal(self, targetOs, cx) {
  const detectedPlatform = self.platform();
  if (targetOs !== detectedPlatform) {
    self.installMsg = `无法在 ${detectedPlatform} 上打开 ${targetOs} 终端。请切换到 ${detectedPlatform} 标签页。`;
    if (cx) cx.notify();
    return;
  }

  const packages = missingPackages(self.depStatus);
  let result;

  if (targetOs === "windows") {
    if (!(await probeWinget())) {
      self.installMsg = "未找到 WinGet。请点击自动安装以直接下载依赖。";
      if (cx) cx.notify();
      return;
    }
    const command = packages.map(wingetCommand).join("; ");
    const args = command ? `'-NoProfile', '-NoExit', '-Command', ${powerShellString(command)}` : "'-NoProfile', '-NoExit'";
    const script = `Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList ${args} -ErrorAction Stop`;
    result = await exec("powershell.exe", powerShellArgs(script), { on: null }).catch(() => null);
  } else if (targetOs === "macos") {
    const brew = packages.length ? await findHomebrew() : null;
    const command = brew ? `${brew} install ${packages.join(" ")}` : "";
    result = await exec("osascript", ["-e", `tell application "Terminal" to do script "${command}"`]).catch(() => null);
  } else if (targetOs === "linux") {
    const interactive = String.raw`installer=$1
shift
PIXEL_HQ_INTERACTIVE=1 /bin/sh -c "$installer" pixel-hq-linux-install "$@"
printf '\nPress Enter to close this window.\n'
read -r input`;
    const shell = packages.length ? ["/bin/sh", "-c", interactive, "pixel-hq-linux-setup", LINUX_INSTALL, ...packages] : ["/bin/sh", "-i"];
    const launch = `if command -v x-terminal-emulator >/dev/null; then x-terminal-emulator -e "$@" >/dev/null 2>&1 &
elif command -v gnome-terminal >/dev/null; then gnome-terminal -- "$@" >/dev/null 2>&1 &
elif command -v xterm >/dev/null; then xterm -e "$@" >/dev/null 2>&1 &
else exit 1; fi`;
    result = await exec("/bin/sh", ["-c", launch, "pixel-hq-terminal", ...shell]).catch(() => null);
  }
  self.installMsg = result?.code === 0
    ? "已打开终端。安装完成后请点击重新检测。"
    : "无法打开终端。请手动运行下方命令。";
  if (cx) cx.notify();
}

export async function installYtDlpOnly(self, cx) {
  if (!self.installing) await self.installDependencies(self.platform(), ["yt-dlp"], true, cx);
}

export function finishYtDlpInstall(self, cx) {
  const val = self.urlInput?.value?.()?.trim();
  const playableUrl = normalizePlayableUrl(val);
  const music = shared("pixel-hq.music");
  const failedTrackUrl = music?.status === "error" && needsYtDlp(music.error)
    ? normalizePlayableUrl(music?.url)
    : null;
  const retryPlayUrl = playableUrl || failedTrackUrl;
  self.error = null;
  self.searchError = null;
  if (retryPlayUrl) {
    const startPlayback = !(music?.url === retryPlayUrl && (music.playing || music.status === "buffering"));
    self.installSuccess = startPlayback
      ? "yt-dlp 安装成功！正在开始播放..."
      : "yt-dlp 安装成功！";
    if (startPlayback) cx.timer.after(600, (cx) => self.play(retryPlayUrl, null, cx));
  } else if (val) {
    self.installSuccess = "yt-dlp 安装成功！正在搜索...";
    cx.timer.after(600, (cx) => self.search(val, cx));
  } else {
    self.installSuccess = "yt-dlp 安装成功！";
  }
  cx.timer.after(4000, (cx) => {
    self.installSuccess = null;
    cx.notify();
  });
}
