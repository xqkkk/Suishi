#!/usr/bin/env python3
"""Build the local macOS app (Suishi.app) using Python's standard library and macOS tools.

The source/data directory stays outside the app. Only the explicit resource
allowlist is copied; Windows dependencies and saved calendar data are untouched.
The bundle is named Suishi; Finder, Launchpad and the Dock show the localized
display name (岁时 on Chinese systems, Suishi otherwise). A previously installed
Chronicle.app is never touched by this builder.
"""

import argparse
import importlib.util
import ctypes
import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parent.parent
icon_spec = importlib.util.spec_from_file_location('chronicle_icon_resources', Path(__file__).with_name('icon_resources.py'))
icons = importlib.util.module_from_spec(icon_spec)
icon_spec.loader.exec_module(icons)
resource_spec = importlib.util.spec_from_file_location('chronicle_release_resources', Path(__file__).with_name('release_resources.py'))
release_resources = importlib.util.module_from_spec(resource_spec)
resource_spec.loader.exec_module(release_resources)
CACHE = ROOT / ".mac-build"
VERSION = "44.4.5"
APP_NAME = release_resources.PRODUCT_NAME
BUNDLE_ID = "com.calendar.desktop.mac"
HELPER_ID = "usage-capture"
# 本地临时签名默认以 cdhash 作为指定要求，每次重新打包都会变，macOS 便把已授予的
# “辅助功能”权限当作属于旧版本。改为按标识认定，升级后授权仍然有效。
APP_REQUIREMENT = 'designated => identifier "' + BUNDLE_ID + '"'
HELPER_REQUIREMENT = 'designated => identifier "' + HELPER_ID + '"'
RELEASE_URL = "https://github.com/electron/electron/releases/download/v" + VERSION
MIRROR_URL = "https://npmmirror.com/mirrors/electron/" + VERSION
# Pinned from Electron's official v44.4.5 SHASUMS256.txt, not from the mirror.
OFFICIAL_SHA256 = {
    "arm64": "a212eee63ba2f45fd83bd28f77a3e3313a336ad17a4c25adf617942eef5e0e2c",
    "x64": "778350cc572c36484dd56c130cae96ad1a9a5b695ba22dd06abd23ba0a46c9de",
}
RESOURCE_FILES = ("main.js", "index.html", "icon.png")
RESOURCE_DIRS = ("scripts", "shared", "styles", "vendor")


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(url, destination):
    """Keep incomplete downloads separate from reusable, verified cache files."""
    temporary = destination.with_name(destination.name + ".download-" + str(os.getpid()))
    try:
        run("/usr/bin/curl", "--fail", "--location", "--retry", "2",
            "--connect-timeout", "20", "--max-time", "600",
            "--output", temporary, url)
        os.replace(temporary, destination)
    finally:
        if temporary.exists():
            temporary.unlink()


def electron_archive(arch):
    filename = "electron-v{}-darwin-{}.zip".format(VERSION, arch)
    expected = OFFICIAL_SHA256[arch]
    checksum_file = CACHE / "SHASUMS256.official.txt"
    if not checksum_file.exists():
        try:
            download(RELEASE_URL + "/SHASUMS256.txt", checksum_file)
        except subprocess.CalledProcessError:
            print("官方校验清单下载暂不可用；使用脚本中固定的官方 SHA-256。", flush=True)
    if checksum_file.exists():
        checksums = {}
        for line in checksum_file.read_text(encoding="utf-8").splitlines():
            fields = line.split()
            if len(fields) == 2:
                checksums[fields[1].lstrip("*")] = fields[0]
        if checksums.get(filename) != expected:
            raise RuntimeError("官方校验清单与固定版本不一致，请检查 " + str(checksum_file))

    candidates = (CACHE / filename, CACHE / filename.replace(".zip", ".mirror.zip"))
    for candidate in candidates:
        if candidate.is_file() and sha256(candidate) == expected:
            print("Electron 官方 SHA-256 校验通过：" + candidate.name, flush=True)
            return candidate
    for base_url, destination in zip((RELEASE_URL, MIRROR_URL), candidates):
        print("下载 Electron：" + base_url, flush=True)
        try:
            download(base_url + "/" + filename, destination)
            if sha256(destination) != expected:
                raise RuntimeError("下载文件 SHA-256 不符：" + str(destination))
            print("Electron 官方 SHA-256 校验通过。", flush=True)
            return destination
        except (subprocess.CalledProcessError, RuntimeError) as error:
            print(str(error), file=sys.stderr, flush=True)
    raise RuntimeError("无法取得通过官方 SHA-256 校验的 Electron 安装包。")


def update_plist(path, values):
    with path.open("rb") as source:
        metadata = plistlib.load(source)
    metadata.update(values)
    metadata.pop("ElectronAsarIntegrity", None)
    with path.open("wb") as target:
        plistlib.dump(metadata, target, sort_keys=False)


def build_native_bridge(arch):
    headers = CACHE / "node-api-headers"
    headers.mkdir(exist_ok=True)
    base = "https://raw.githubusercontent.com/nodejs/node/v24.21.0/"
    for name in ("node_api.h", "node_api_types.h", "js_native_api.h", "js_native_api_types.h"):
        target = headers / name
        if not target.exists():
            download(base + "src/" + name, target)
    license_file = headers / "LICENSE"
    if not license_file.exists():
        download(base + "LICENSE", license_file)
    output = ROOT / "native/mac-desktop.node"
    run("/usr/bin/xcrun", "clang++", "-std=c++17", "-fobjc-arc", "-bundle",
        "-undefined", "dynamic_lookup", "-arch", "arm64" if arch == "arm64" else "x86_64",
        "-mmacosx-version-min=12.0", "-I", headers,
        "-framework", "Cocoa", "-framework", "CoreGraphics",
        ROOT / "native/mac-desktop.mm", "-o", output)
    return output


def build_usage_helper(arch):
    output = ROOT / "native/usage-capture"
    run("/usr/bin/xcrun", "clang++", "-std=c++17", "-fobjc-arc", "-O2",
        "-arch", "arm64" if arch == "arm64" else "x86_64", "-mmacosx-version-min=12.0",
        "-framework", "AppKit", "-framework", "ApplicationServices", "-framework", "IOKit",
        ROOT / "native/usage-capture.mm", "-o", output)
    # 在源目录里签好再复制进应用，应用内副本与 native/usage-capture 保持逐字节一致。
    run("/usr/bin/codesign", "--force", "--sign", "-", "--identifier", HELPER_ID,
        "-r=" + HELPER_REQUIREMENT, output)
    return output


def designated_requirement(path):
    result = subprocess.run(["/usr/bin/codesign", "-d", "-r-", str(path)], capture_output=True, text=True, check=True)
    lines = [line.strip() for line in (result.stdout + result.stderr).splitlines() if line.strip().startswith("designated =>")]
    return lines[-1] if lines else None


def sign_app(app):
    """先整体临时签名，再给主程序写入按标识认定的指定要求并重新封存资源。"""
    run("/usr/bin/codesign", "--force", "--deep", "--sign", "-", app)
    run("/usr/bin/codesign", "--force", "--sign", "-", "-r=" + APP_REQUIREMENT, app)
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", "--verbose=2", app)
    helper = app / "Contents/Resources/app/native/usage-capture"
    found = {"app": designated_requirement(app), "usageHelper": designated_requirement(helper)}
    expected = {"app": APP_REQUIREMENT, "usageHelper": HELPER_REQUIREMENT}
    if found != expected:
        raise RuntimeError("签名指定要求不符：" + json.dumps(found, ensure_ascii=False))
    return found


def copy_resources(app):
    resources = app / "Contents" / "Resources"
    default_app = resources / "default_app.asar"
    if default_app.exists():
        default_app.unlink()
    destination = resources / "app"
    destination.mkdir()
    for name in RESOURCE_FILES:
        shutil.copy2(ROOT / name, destination / name)
    for name in RESOURCE_DIRS:
        shutil.copytree(ROOT / name, destination / name, ignore=release_resources.copy_ignore)
    native = destination / "native"
    native.mkdir()
    shutil.copy2(ROOT / "native/mac-desktop.node", native / "mac-desktop.node")
    shutil.copy2(ROOT / "native/usage-capture", native / "usage-capture")
    # Menu-bar template images are optional and are the only extra root files.
    for image in ROOT.glob("*Template*.png"):
        shutil.copy2(image, destination / image.name)
    source_package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    package = {key: source_package[key] for key in ("name", "version", "main")}
    (destination / "package.json").write_text(
        json.dumps(package, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return package["version"]


PERMISSION_TEXT = {
    "zh": {
        "NSMicrophoneUsageDescription": "允许岁时为日记录制语音，录音由你主动开始并保存。",
        "NSCameraUsageDescription": "允许岁时在你选择拍摄时把照片或视频保存为日记附件。",
    },
    "en": {
        "NSMicrophoneUsageDescription": "Allow Suishi to record voice notes for your diary. Recording only starts when you start it.",
        "NSCameraUsageDescription": "Allow Suishi to save the photos or videos you take as diary attachments.",
    },
}


def localized_info_strings(language):
    """InfoPlist.strings 的内容：本地化应用名（Finder、程序坞、通知里显示）和权限说明。"""
    name = release_resources.DISPLAY_NAMES[language]
    values = {"CFBundleDisplayName": name, "CFBundleName": name, **PERMISSION_TEXT[language]}
    escape = lambda value: value.replace("\\", "\\\\").replace('"', '\\"')
    return "".join('"%s" = "%s";\n' % (key, escape(value)) for key, value in values.items())


def customize_bundles(app, app_version):
    contents = app / "Contents"
    (contents / "MacOS" / "Electron").rename(contents / "MacOS" / APP_NAME)
    # Info.plist 里的名称保持 ASCII 的 Suishi：Electron 按 CFBundleName 找“Suishi Helper”子程序。
    # 系统按 LSHasLocalizedDisplayName 改从各语言 InfoPlist.strings 读取显示名称。
    update_plist(contents / "Info.plist", {
        "CFBundleName": APP_NAME,
        "CFBundleDisplayName": APP_NAME,
        "LSHasLocalizedDisplayName": True,
        "CFBundleExecutable": APP_NAME,
        "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleIconFile": "calendar.icns",
        "CFBundleVersion": app_version,
        "CFBundleShortVersionString": app_version,
        "LSUIElement": True,
        "NSHighResolutionCapable": True,
        "NSMicrophoneUsageDescription": PERMISSION_TEXT["en"]["NSMicrophoneUsageDescription"],
        "NSCameraUsageDescription": PERMISSION_TEXT["en"]["NSCameraUsageDescription"],
    })
    # 应用名与系统权限弹窗按系统语言显示：中文系统是“岁时”和中文说明，其他语言默认英文（Info.plist 里是英文）。
    resources = contents / "Resources"
    for folder, language in release_resources.MAC_LOCALIZATIONS:
        target = resources / folder
        target.mkdir(exist_ok=True)
        (target / "InfoPlist.strings").write_text(localized_info_strings(language), encoding="utf-8")
    frameworks = contents / "Frameworks"
    for helper in sorted(frameworks.glob("Electron Helper*.app")):
        old_name = helper.stem
        helper_name = old_name.replace("Electron", APP_NAME, 1)
        suffix = old_name.removeprefix("Electron Helper").strip(" ()").lower()
        helper_id = BUNDLE_ID + ".helper" + ("." + suffix if suffix else "")
        (helper / "Contents" / "MacOS" / old_name).rename(
            helper / "Contents" / "MacOS" / helper_name)
        update_plist(helper / "Contents" / "Info.plist", {
            "CFBundleName": helper_name,
            "CFBundleDisplayName": helper_name,
            "CFBundleExecutable": helper_name,
            "CFBundleIdentifier": helper_id,
            "CFBundleVersion": app_version,
            "CFBundleShortVersionString": app_version,
            "LSUIElement": True,
        })
        helper.rename(frameworks / (helper_name + ".app"))


def build_icon(app, stage):
    icons.verify_generated_icons(ROOT)
    shutil.copyfile(ROOT / 'assets/branding/chronicle.icns',
                    app / 'Contents/Resources/calendar.icns')


def install_atomically(candidate):
    destination = ROOT / (APP_NAME + ".app")
    if not destination.exists():
        os.replace(candidate, destination)
        return
    if destination.is_symlink() or not destination.is_dir():
        raise RuntimeError("目标应用路径不是普通应用文件夹：" + str(destination))
    # macOS RENAME_SWAP replaces nonempty directories atomically on one volume.
    # The old app then resides at candidate; preserve it instead of deleting it.
    libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
    rename_swap = libc.renamex_np
    rename_swap.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
    rename_swap.restype = ctypes.c_int
    if rename_swap(os.fsencode(candidate), os.fsencode(destination), 0x00000002) != 0:
        error = ctypes.get_errno()
        raise OSError(error, "无法原子替换应用：" + os.strerror(error))
    backups = CACHE / "previous-apps"
    backups.mkdir(exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup = backups / (APP_NAME + "-" + stamp + ".app")
    try:
        os.replace(candidate, backup)
    except OSError:
        # Swap back so both the installed app and the previous version survive.
        if rename_swap(os.fsencode(candidate), os.fsencode(destination), 0x00000002) != 0:
            raise RuntimeError("应用已更新，但旧版暂存失败；请保留构建暂存目录：" + str(candidate))
        raise
    print("上一版应用保留于：" + str(backup), flush=True)


def main():
    parser = argparse.ArgumentParser(description="构建本机可直接运行的岁时（Suishi）Mac 应用")
    default_arch = "arm64" if platform.machine() == "arm64" else "x64"
    parser.add_argument("--arch", choices=("arm64", "x64"), default=default_arch)
    parser.add_argument("--verify-only", action="store_true", help="只验证运行时安装包，不构建")
    parser.add_argument("--native-only", action="store_true", help="只编译 native/ 里的原生模块（改代码时用 npm start 直接运行前跑一次）")
    args = parser.parse_args()
    if sys.platform != "darwin":
        raise RuntimeError("请在 macOS 上运行本脚本。")
    CACHE.mkdir(exist_ok=True)
    if args.native_only:
        build_native_bridge(args.arch)
        build_usage_helper(args.arch)
        print("原生模块已编译到 native/，可以用 npm start 直接运行。", flush=True)
        return
    archive = electron_archive(args.arch)
    if args.verify_only:
        return
    native_sources = {name: sha256(ROOT / name) for name in ('native/mac-desktop.mm', 'native/usage-capture.mm')}
    build_native_bridge(args.arch)
    build_usage_helper(args.arch)
    if native_sources != {name: sha256(ROOT / name) for name in native_sources}:
        raise RuntimeError('Native sources changed during macOS build; rebuild required.')
    stage = Path(tempfile.mkdtemp(prefix="build-", dir=str(CACHE)))
    try:
        print("解压并复制应用资源……", flush=True)
        run("/usr/bin/ditto", "-x", "-k", archive, stage)
        app = stage / (APP_NAME + ".app")
        (stage / "Electron.app").rename(app)
        app_version = copy_resources(app)
        customize_bundles(app, app_version)
        build_icon(app, stage)
        print("执行本地签名并验证……", flush=True)
        requirements = sign_app(app)
        install_atomically(app)
        installed = ROOT / (APP_NAME + '.app')
        report = {'schemaVersion': 1, 'appVersion': app_version, 'architecture': args.arch,
                  'runtimeVersion': VERSION, 'runtimeArchiveSha256': sha256(archive),
                  'nativeSourceSha256': native_sources,
                  'executableSha256': sha256(installed / 'Contents/MacOS' / APP_NAME),
                  'signatureVerified': True, 'designatedRequirements': requirements,
                  'iconSha256': sha256(installed / 'Contents/Resources/calendar.icns')}
        temporary = CACHE / ('latest-mac-build.' + str(os.getpid()) + '.tmp')
        temporary.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        os.replace(temporary, CACHE / 'latest-mac-build.json')
    except Exception:
        # An incomplete build is kept for inspection; no installed app/data is erased.
        print("构建暂存保留于：" + str(stage), file=sys.stderr)
        raise
    else:
        shutil.rmtree(stage)
    print("构建完成：" + str(ROOT / (APP_NAME + ".app")), flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print("构建失败：" + str(error), file=sys.stderr)
        sys.exit(1)
