#!/usr/bin/env python3
"""Read-only release gate for 岁时 (Suishi). No build, network, install, or diary access.

Print JSON by default. --report writes only an audit JSON under ROOT/.mac-build.
Exit 0 means all three deliverables match the current release sources; otherwise 1.
"""
import argparse
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
import stat

ROOT = Path(__file__).resolve().parent.parent
icon_spec = importlib.util.spec_from_file_location('chronicle_icon_resources', Path(__file__).with_name('icon_resources.py'))
icons = importlib.util.module_from_spec(icon_spec)
icon_spec.loader.exec_module(icons)
resource_spec = importlib.util.spec_from_file_location('chronicle_release_resources', Path(__file__).with_name('release_resources.py'))
release_resources = importlib.util.module_from_spec(resource_spec)
resource_spec.loader.exec_module(release_resources)
MAC_BUNDLE_ID = 'com.calendar.desktop.mac'
MAC_DESIGNATED_REQUIREMENTS = {'app': 'designated => identifier "' + MAC_BUNDLE_ID + '"',
                               'usageHelper': 'designated => identifier "usage-capture"'}
# 正式名称（见 release_resources.py）：文件名、可执行文件与 ZIP 顶层目录用 Suishi，中文系统显示“岁时”。
PRODUCT = release_resources.PRODUCT_NAME
LEGACY_PRODUCT = release_resources.LEGACY_PRODUCT_NAME
WINDOWS_EXE = release_resources.windows_exe()
WINDOWS_ROOT = PRODUCT + '/'
# Electron 44 的四个 Mac 子程序；主程序按 Info.plist 的 CFBundleName 找它们，名称不符会无法启动。
MAC_HELPERS = tuple(PRODUCT + ' Helper' + suffix for suffix in ('', ' (GPU)', ' (Plugin)', ' (Renderer)'))
ELECTRON_VERSION = '44.4.5'
WINDOWS_SUPPORT_SOURCES = {'tools/import-old-data.cjs': 'tools/windows-import-data.cjs',
                           '导入旧版数据.cmd': 'tools/windows-import-data.cmd', '使用说明.txt': 'tools/windows-readme.txt',
                           'tools/verify-install.cjs': 'tools/windows-verify-install.cjs', '检查程序.cmd': 'tools/windows-verify-install.cmd'}
RESOURCE_DIRS = ('scripts', 'shared', 'styles', 'vendor')
RETIRED_RESOURCES = ('shared/emoticons.js', 'vendor/emoticons/wechat-facepalm-source.png',
                     'vendor/emoticons/provenance.json')
RETIRED_MOBILE_RESOURCES = tuple('js/' + name if name.startswith('shared/') else name
                                 for name in RETIRED_RESOURCES)
ASAR_READER = r"""
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const request=JSON.parse(fs.readFileSync(0,'utf8'));
try {
 const asar=require(path.join(request.root,'node_modules/@electron/asar'));
 const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),files={};
 let version=null,pkg=null;try{pkg=JSON.parse(asar.extractFile(request.archive,'package.json'));version=pkg.version;}catch(_){}
 const inventory=asar.listPackage(request.archive).map(p=>p.replace(/^\//,'')).filter(p=>!asar.statFile(request.archive,p).files).sort();
 for(const name of request.files){try{files[name]=hash(asar.extractFile(request.archive,name));}catch(_){files[name]=null;}}
 process.stdout.write(JSON.stringify({version,files,inventory,package:pkg}));
}catch(_){process.stdout.write(JSON.stringify({error:'ASAR_READER_UNAVAILABLE'}));process.exitCode=1;}
"""


def digest_bytes(data):
    return hashlib.sha256(data).hexdigest()


def digest_file(path):
    if not path.is_file():
        return None
    h = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def load_json(path):
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def visible_files(directory):
    if not directory.is_dir():
        return {}
    return {file.relative_to(directory).as_posix(): file for file in sorted(directory.rglob('*'))
            if file.is_file() and not any(part.startswith('.') or part.endswith('~')
                                          for part in file.relative_to(directory).parts)}


def android_native_inputs(root):
    base = root / 'mobile/android/app/src/main'
    files = {str(file.relative_to(root)): file for name, file in visible_files(base).items()
             if not name.startswith('assets/public/')}
    for name in ('mobile/android/app/build.gradle', 'mobile/android/build.gradle',
                 'mobile/android/variables.gradle', 'mobile/android/gradle.properties',
                 'mobile/capacitor.config.json', 'mobile/capacitor.config.ts'):
        if (root / name).is_file():
            files[name] = root / name
    return files


def safe_member(name):
    return bool(name) and '\\' not in name and '\x00' not in name and not name.startswith('/') and '..' not in name.split('/')


def private_member(name):
    parts = name.lower().split('/')
    basename = parts[-1]
    return (any(part in ('_merge_backup', 'memos-v1', 'usage-v1', 'sync-traffic-v1', 'sync-request-v1', 'node_modules', '.git') for part in parts)
            or bool(re.match(r'(?:calendar_(?:storage|data_.*)|sync-config(?:-.*)?|(?:mac|window|usage|export)-settings)\.json$', basename))
            or basename.endswith(('.jks', '.keystore', '.sqlite', '.sqlite3', '.db')))


def local_tool(name):
    """本机工具的位置写在 .mac-build/local-tools.json（不进仓库），例如 {"node": "/path/to/node"}；没有这个文件或这一项时返回 None。"""
    try:
        value = json.loads((Path(__file__).resolve().parent.parent / '.mac-build/local-tools.json').read_text(encoding='utf-8')).get(name)
    except (OSError, ValueError, AttributeError):
        return None
    return value if value and Path(value).is_file() else None


def version_code(version):
    if not isinstance(version, str) or not re.fullmatch(r'\d+\.\d+\.\d+', version):
        return None
    major, minor, patch = map(int, version.split('.'))
    # 版本号两次重新从 0.1.0 开始（2026-11-25 从 2.50.5；2026-12-02 从 0.2.0，作为开源的第一个版本）。
    # 安卓 versionCode 不能变小，否则已装的旧版无法覆盖升级：第一次加了 3000000（0.2.0 = 3002000），这一次加到 6000000（0.1.0 = 6001000）。
    value = 6000000 + major * 1000000 + minor * 1000 + patch
    return value if minor < 1000 and patch < 1000 and 1 <= value <= 2100000000 else None


def inspect_apk_version(apk, aapt):
    if not aapt or not Path(aapt).is_file() or not apk.is_file():
        return {}
    try:
        result = subprocess.run([str(aapt), 'dump', 'badging', str(apk)], capture_output=True,
                                text=True, encoding='utf-8', errors='replace', timeout=30)
        match = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", result.stdout)
        if result.returncode or not match:
            return {}
        # 启动器名称：默认（中文）与各语言的 application-label；英文系统读 values-en。
        labels = {locale or '': label for locale, label in
                  re.findall(r"^application-label(?:-([A-Za-z0-9-]+))?:'([^']*)'", result.stdout, re.M)}
        return {'package': match.group(1), 'versionCode': int(match.group(2)), 'versionName': match.group(3),
                'labels': labels}
    except (OSError, ValueError, subprocess.SubprocessError):
        return {}


def read_strings_file(path):
    """读取构建写入的 UTF-8 InfoPlist.strings（"键" = "值"; 每行一条）。"""
    try:
        text = path.read_text(encoding='utf-8')
    except (OSError, ValueError):
        return {}
    unescape = lambda value: re.sub(r'\\(.)', r'\1', value)
    return {unescape(key): unescape(value) for key, value in
            re.findall(r'^"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)";\s*$', text, re.M)}


def read_plist(path):
    try:
        with path.open('rb') as file:
            value = plistlib.load(file)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, plistlib.InvalidFileException):
        return {}


def inspect_windows(options, root, version, source_hashes, check):
    archive = (getattr(options, 'windows_zip', None) or root / release_resources.windows_zip(version)).resolve()
    report_path = (getattr(options, 'windows_report', None) or root / '.windows-build/build-verification.json').resolve()
    report, result = load_json(report_path), {}
    before = digest_file(archive)
    check('windows.full_distribution.present', True, archive.is_file())
    check('windows.build_report.version', version, report.get('appVersion'))
    check('windows.build_report.archive', before, (report.get('archive') or {}).get('sha256'))
    node = options.node or os.environ.get('CHRONICLE_NODE') or shutil.which('node') or local_tool('node')
    manifest, packaged = {}, {}
    source_names = sorted(source_hashes)
    with tempfile.TemporaryDirectory(prefix='chronicle-windows-gate-') as stage:
        try:
            with zipfile.ZipFile(archive) as bundle:
                entries = [entry for entry in bundle.infolist() if not entry.is_dir()]
                names = [entry.filename for entry in entries]
                check('windows.zip.safe_paths', True, all(safe_member(name) and name.startswith(WINDOWS_ROOT) for name in names))
                check('windows.zip.no_duplicates', len(names), len(set(names)))
                check('windows.zip.no_symlinks', True, not any(stat.S_ISLNK(entry.external_attr >> 16) for entry in entries))
                check('windows.zip.no_private_data', True, not any(private_member(name) for name in names))
                check('windows.zip.no_test_resources', [], sorted(name for name in names if release_resources.is_test_resource(name)))
                manifest_data = bundle.read(WINDOWS_ROOT + 'release-manifest.json')
                manifest = json.loads(manifest_data)
                check('windows.manifest.readable', True, isinstance(manifest, dict))
                check('windows.manifest.version', version, manifest.get('appVersion'))
                check('windows.manifest.platform', 'win32', manifest.get('platform'))
                check('windows.manifest.architecture', 'x64', manifest.get('architecture'))
                check('windows.build_report.manifest', digest_bytes(manifest_data), (report.get('manifest') or {}).get('sha256'))
                files = manifest.get('files') or {}
                payload = sorted(name[len(WINDOWS_ROOT):] for name in names if name != WINDOWS_ROOT + 'release-manifest.json')
                check('windows.manifest.inventory', payload, sorted(files))
                for name, expected in files.items():
                    if not safe_member(name):
                        check('windows.payload.safe_path', True, False)
                        continue
                    actual = digest_bytes(bundle.read(WINDOWS_ROOT + name)) if WINDOWS_ROOT + name in names else None
                    check('windows.payload.' + name, expected, actual)
                required = [WINDOWS_EXE, 'resources/app.asar', 'resources/native/usage-capture-windows.exe',
                            'icudtl.dat', 'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'ffmpeg.dll']
                for name in required:
                    check('windows.required.' + name, True, WINDOWS_ROOT + name in names)
                for name in [WINDOWS_EXE, 'resources/native/usage-capture-windows.exe']:
                    data = bundle.read(WINDOWS_ROOT + name) if WINDOWS_ROOT + name in names else None
                    check('windows.pe.' + name, b'MZ'.hex(), data[:2].hex() if data is not None else None)
                    if name == WINDOWS_EXE:
                        # “属性 → 详细信息”、任务管理器与启动项显示的名称直接从打包的程序里读出核对。
                        try:
                            shown = icons.read_version_strings(data) if data is not None else {}
                        except ValueError:
                            shown = {}
                        for key, value in release_resources.WINDOWS_VERSION_STRINGS.items():
                            check('windows.exe.name.' + key, value, shown.get(key))
                    del data
                native_source = root / 'native/usage-capture-windows.exe'
                check('windows.usage_helper.current', digest_file(native_source), files.get('resources/native/usage-capture-windows.exe'))
                native_sources = manifest.get('nativeSources') or {}
                check('windows.native_sources.present', True, bool(native_sources))
                expected_native = ['native/usage-capture-windows.exe', 'native/usage-capture-windows.build.json']
                expected_native += ['native/windows-runtime-licenses/' + name for name in visible_files(root / 'native/windows-runtime-licenses')]
                check('windows.native_source_inventory', sorted(expected_native), sorted(native_sources))
                for name, value in native_sources.items():
                    check('windows.native_source.' + name, digest_file(root / name) if safe_member(name) else None, value)
                support_sources = manifest.get('supportSources') or {}
                check('windows.support_source_inventory', sorted(WINDOWS_SUPPORT_SOURCES), sorted(support_sources))
                for name, source in WINDOWS_SUPPORT_SOURCES.items():
                    record = support_sources.get(name) or {}
                    check('windows.support_source_path.' + name, source, record.get('source'))
                    check('windows.support_source.' + name, digest_file(root / source), record.get('sha256'))
                    check('windows.support_payload.' + name, record.get('sha256'), files.get(name))
                native_build_path = root / 'native/usage-capture-windows.build.json'
                native_build = load_json(native_build_path)
                check('windows.usage_helper.build_provenance', digest_file(native_build_path), native_sources.get('native/usage-capture-windows.build.json'))
                check('windows.usage_helper.compiled_hash', digest_file(native_source), native_build.get('sha256'))
                for name in ('usage-capture-windows.cpp', 'windows-usage-core.h'):
                    check('windows.usage_helper.source.' + name, digest_file(root / 'native' / name), (native_build.get('sources') or {}).get(name))
                packaged_sources = manifest.get('sourceFiles') or {}
                check('windows.source_inventory', source_names, sorted(packaged_sources))
                for name in source_names:
                    check('windows.manifest.source.' + name, source_hashes[name], packaged_sources.get(name))
                asar_path = Path(stage) / 'app.asar'
                asar_path.write_bytes(bundle.read(WINDOWS_ROOT + 'resources/app.asar'))
                if node:
                    process = subprocess.run([str(node), '-e', ASAR_READER], input=json.dumps({'root': str(root), 'archive': str(asar_path),
                        'files': sorted(set(source_names) | set(RETIRED_RESOURCES))}), text=True, capture_output=True, timeout=90)
                    if process.returncode == 0:
                        packaged = json.loads(process.stdout)
                runtime = manifest.get('runtime') or {}
                check('windows.runtime.version', ELECTRON_VERSION, runtime.get('version'))
                report_runtime = report.get('runtime') or {}
                runtime_archive = Path(report_runtime.get('archivePath', '/nonexistent-runtime'))
                check('windows.runtime.archive_hash', runtime.get('sha256'), digest_file(runtime_archive))
                # The builder pins this archive against Electron's official checksum.
                # Independently require that pinned value, not merely a self-consistent manifest.
                import ast
                pinned = None
                try:
                    tree = ast.parse((root / 'tools/build-windows.py').read_text())
                    for statement in tree.body:
                        if isinstance(statement, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'OFFICIAL_SHA256' for target in statement.targets):
                            value = ast.literal_eval(statement.value)
                            if isinstance(value, dict) and ELECTRON_VERSION in value:
                                value = value[ELECTRON_VERSION]
                            pinned = value.get('x64') if isinstance(value, dict) else value
                except (OSError, ValueError, SyntaxError):
                    pass
                check('windows.runtime.official_checksum', pinned, runtime.get('sha256'))
                file_map = runtime.get('fileMap') or {}
                allowed_files = sorted(set(file_map) | {'resources/app.asar'} | {'resources/' + name for name in expected_native} | set(WINDOWS_SUPPORT_SOURCES))
                check('windows.payload.allowlist', allowed_files, sorted(files))
                with zipfile.ZipFile(runtime_archive) as official:
                    official_names = sorted(name for name in official.namelist() if not name.endswith('/') and name != 'resources/default_app.asar')
                    check('windows.runtime.inventory', official_names, sorted(file_map.values()))
                    for target, original in file_map.items():
                        allowed_target = WINDOWS_EXE if original == 'electron.exe' else original
                        check('windows.runtime.mapping.' + original, allowed_target, target)
                        original_bytes = official.read(original)
                        if original == 'electron.exe' and target == WINDOWS_EXE:
                            # 独立重算：官方 electron.exe → 换图标 → 改名称字段，必须与包内程序逐字节一致。
                            try:
                                ico = (root / 'assets/branding/chronicle.ico').read_bytes()
                                icon_exe = icons.replace_pe_icons(original_bytes, ico)
                                expected_patch = icons.icon_patch_record(original_bytes, icon_exe, ico)
                                check('windows.runtime.icon_patch', expected_patch, runtime.get('iconPatch'))
                                strings = release_resources.WINDOWS_VERSION_STRINGS
                                expected_exe = icons.replace_pe_version_strings(icon_exe, strings)
                                check('windows.runtime.version_patch', icons.version_patch_record(icon_exe, expected_exe, strings),
                                      runtime.get('versionPatch'))
                                check('windows.runtime.payload.' + target, digest_bytes(expected_exe), files.get(target))
                            except (OSError, ValueError):
                                check('windows.runtime.icon_patch', True, False)
                                check('windows.runtime.version_patch', True, False)
                                check('windows.runtime.payload.' + target, True, False)
                        else:
                            check('windows.runtime.payload.' + target, digest_bytes(original_bytes), files.get(target))
                if getattr(options, 'check_windows_local', True):
                    local_files = set(file_map) | {'resources/app.asar', 'resources/native/usage-capture-windows.exe'}
                    local_files |= {'resources/' + name for name in expected_native}
                    for name in sorted(local_files):
                        check('windows.local.' + name, files.get(name), digest_file(root / name))
                result = {'version': manifest.get('appVersion'), 'zipSha256': before,
                          'asarSha256': files.get('resources/app.asar'), 'exeSha256': files.get(WINDOWS_EXE),
                          'runtime': {key: runtime.get(key) for key in ('version', 'sha256', 'archive')},
                          'manifestSha256': digest_bytes(manifest_data), 'verifiedResourceCount': len(source_names),
                          'localRuntimeVerified': bool(getattr(options, 'check_windows_local', True))}
        except (OSError, KeyError, ValueError, zipfile.BadZipFile, subprocess.SubprocessError):
            check('windows.full_distribution.readable', True, False)
    check('windows.asar_readable', True, bool(packaged))
    check('windows.package.version', version, packaged.get('version'))
    expected_package = {key: load_json(root / 'package.json').get(key) for key in ('name', 'version', 'main')}
    check('windows.packaged_package', expected_package, packaged.get('package'))
    check('windows.asar.no_test_resources', [], sorted(name for name in packaged.get('inventory', []) if release_resources.is_test_resource(name)))
    check('windows.asar.inventory', sorted(source_names + ['package.json']), packaged.get('inventory'))
    for name in RETIRED_RESOURCES:
        values = packaged.get('files', {})
        check('windows.retired_absent.' + name, True, name in values and values[name] is None)
    for name in source_names:
        check('windows.asset.' + name, source_hashes[name], packaged.get('files', {}).get(name))
    check('windows.archive_stable_during_verification', before, digest_file(archive))
    return result, {archive, report_path}


def verify(options):
    root = options.root.resolve()
    checks, artifacts = [], {}
    def check(name, expected, actual):
        checks.append({'check': name, 'ok': expected is not None and expected == actual,
                       'expected': expected, 'actual': actual})
    for name in RETIRED_RESOURCES:
        file = root / name
        check('source.retired_absent.' + name, True, not (file.exists() or file.is_symlink()))
    try:
        icons.verify_generated_icons(root)
        check('icons.generated.current', True, True)
    except (OSError, ValueError, KeyError):
        check('icons.generated.current', True, False)
    package = load_json(root / 'package.json')
    version = package.get('version')
    code = version_code(version)
    check('root.numeric_release_version', True, code is not None)
    sources = {name: root / name for name in ('main.js', 'index.html', 'icon.png')}
    for directory in RESOURCE_DIRS:
        files = visible_files(root / directory)
        check('source.' + directory + '.present', True, bool(files))
        sources.update({directory + '/' + name: file for name, file in files.items() if not release_resources.is_test_resource(name)})
    source_hashes = {name: digest_file(file) for name, file in sources.items()}
    for name, value in source_hashes.items():
        if value is None:
            check('source.' + name, True, False)

    mac = (options.mac_app or root / release_resources.mac_app()).resolve()
    mac_resources = mac / 'Contents/Resources/app'
    check('mac.no_test_resources', [], sorted(file.relative_to(mac_resources).as_posix() for file in mac_resources.rglob('*') if release_resources.is_test_resource(file.relative_to(mac_resources).as_posix())))
    for name in RETIRED_RESOURCES:
        file = mac_resources / name
        check('mac.retired_absent.' + name, True, not (file.exists() or file.is_symlink()))
    check('mac.package.version', version, load_json(mac_resources / 'package.json').get('version'))
    if (root / 'shared/desktop-usage-runtime.js').is_file():
        helper = mac_resources / 'native/usage-capture'
        check('mac.usage_helper.current', digest_file(root / 'native/usage-capture'), digest_file(helper))
        check('mac.usage_helper.executable', True, os.access(helper, os.X_OK))
    plist = read_plist(mac / 'Contents/Info.plist')
    # 名称：Info.plist 保持 ASCII 的 Suishi（子程序按它查找），系统显示名按语言取 InfoPlist.strings。
    for key in ('CFBundleName', 'CFBundleDisplayName', 'CFBundleExecutable'):
        check('mac.name.' + key, PRODUCT, plist.get(key))
    check('mac.name.CFBundleIdentifier', MAC_BUNDLE_ID, plist.get('CFBundleIdentifier'))
    check('mac.name.LSHasLocalizedDisplayName', True, plist.get('LSHasLocalizedDisplayName'))
    check('mac.name.legacy_absent', [], sorted(key for key, value in plist.items() if isinstance(value, str) and LEGACY_PRODUCT in value))
    for folder, language in release_resources.MAC_LOCALIZATIONS:
        strings = read_strings_file(mac / 'Contents/Resources' / folder / 'InfoPlist.strings')
        for key in ('CFBundleDisplayName', 'CFBundleName'):
            check('mac.localized_name.' + folder + '.' + key, release_resources.DISPLAY_NAMES[language], strings.get(key))
        for key in ('NSMicrophoneUsageDescription', 'NSCameraUsageDescription'):
            check('mac.localized_permission.' + folder + '.' + key, True, bool(strings.get(key)))
        check('mac.localized.' + folder + '.legacy_absent', [], sorted(key for key, value in strings.items() if LEGACY_PRODUCT in value))
    frameworks = mac / 'Contents/Frameworks'
    check('mac.helpers', sorted(MAC_HELPERS), sorted(path.stem for path in frameworks.glob('*Helper*.app')) if frameworks.is_dir() else [])
    for name in MAC_HELPERS:
        helper = frameworks / (name + '.app')
        check('mac.helper.' + name + '.executable', True, (helper / 'Contents/MacOS' / name).is_file())
        check('mac.helper.' + name + '.CFBundleExecutable', name, read_plist(helper / 'Contents/Info.plist').get('CFBundleExecutable'))
    check('mac.icon.bundle_reference', 'calendar.icns', plist.get('CFBundleIconFile'))
    check('mac.icon.current', digest_file(root / 'assets/branding/chronicle.icns'), digest_file(mac / 'Contents/Resources/calendar.icns'))
    for key in ('CFBundleShortVersionString', 'CFBundleVersion'):
        check('mac.' + key, version, plist.get(key))
    for name, expected in source_hashes.items():
        check('mac.asset.' + name, expected, digest_file(mac_resources / name))
    for directory in RESOURCE_DIRS:
        check('mac.inventory.' + directory,
              sorted(name for name in source_hashes if name.startswith(directory + '/')),
              sorted(directory + '/' + name for name in visible_files(mac_resources / directory)))
    mac_report_path = root / '.mac-build/latest-mac-build.json'
    mac_report = load_json(mac_report_path)
    check('mac.build_report.version', version, mac_report.get('appVersion'))
    check('mac.build_report.runtime', ELECTRON_VERSION, mac_report.get('runtimeVersion'))
    # 按标识认定的签名要求让 macOS“辅助功能”授权跨版本保留；退回 cdhash 会让每次升级都要重新授权。
    check('mac.signature.designated_requirements', MAC_DESIGNATED_REQUIREMENTS, mac_report.get('designatedRequirements'))
    for name in ('native/mac-desktop.mm', 'native/usage-capture.mm'):
        if (root / name).is_file():
            check('mac.native_source.' + name, digest_file(root / name), (mac_report.get('nativeSourceSha256') or {}).get(name))
    for name in ('native/mac-desktop.node', 'native/usage-capture'):
        if (root / name).is_file():
            check('mac.native_output.' + name, digest_file(root / name), digest_file(mac_resources / name))
    executable = mac / 'Contents/MacOS' / PRODUCT
    check('mac.executable.current', mac_report.get('executableSha256'), digest_file(executable))
    try:
        with (mac / 'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist').open('rb') as source:
            runtime_plist = plistlib.load(source)
    except (OSError, ValueError, plistlib.InvalidFileException):
        runtime_plist = {}
    check('mac.runtime.version', ELECTRON_VERSION, runtime_plist.get('CFBundleVersion'))
    artifacts['mac'] = {'version': plist.get('CFBundleShortVersionString'),
                        'packageSha256': digest_file(mac_resources / 'package.json'),
                        'executableSha256': digest_file(executable), 'runtimeVersion': runtime_plist.get('CFBundleVersion'),
                        'architecture': mac_report.get('architecture'), 'buildReportSha256': digest_file(mac_report_path),
                        'verifiedResourceCount': len(source_hashes)}

    android_report_path = (options.android_report or root / '.mac-build/android-tools/latest-native-build.json').resolve()
    android_report = load_json(android_report_path)
    for key, expected in (('root_version', version), ('versionName', version), ('versionCode', code),
                          ('version_source', 'root-package.json'), ('build_kind', 'complete-gradle-assembleRelease')):
        check('android.build_report.' + key, expected, android_report.get(key))
    mobile_package = load_json(root / 'mobile/package.json')
    check('android.mobile_package.version', version, mobile_package.get('version'))
    # The account is built in only through shared/sync-account.js (user decision,
    # 2026-11-08); the mobile DEFAULT_CONFIG itself stays empty so tests and
    # previews never inherit it. Installed device preferences stay outside the inputs.
    try:
        mobile_source = (root / 'mobile/www/js/app.js').read_text(encoding='utf-8')
        default_config = re.search(r'const\s+DEFAULT_CONFIG\s*=\s*\{(.*?)\};', mobile_source, re.S)
        defaults = default_config.group(1) if default_config else ''
        for key in ('username', 'password'):
            value = re.search(r'\b' + key + r'\s*:\s*([\'\"])(.*?)\1', defaults, re.S)
            check('android.default_' + key + '_empty', True, bool(value and not value.group(2)))
    except (OSError, ValueError):
        check('android.default_credentials_readable', True, False)
    web_version = None
    try:
        match = re.search(r'Object\.freeze\((\{.*?\})\)', (root / 'mobile/www/js/version.js').read_text(), re.S)
        if match:
            web_version = json.loads(match.group(1)).get('version')
    except (OSError, ValueError):
        pass
    check('android.web.version', version, web_version)
    expected_apk = root / release_resources.android_apk(version)
    apk = (options.apk or expected_apk).resolve()
    if options.apk is None and not expected_apk.is_file():
        check('android.current_named_apk.present', True, False)
        previous = android_report.get('published_apk')
        if isinstance(previous, str) and Path(previous).is_file():
            apk = Path(previous).resolve()  # Inspect stale output too, rather than merely saying missing.
    apk_hash = digest_file(apk)
    check('android.apk_matches_build_report', android_report.get('apk_sha256'), apk_hash)
    compiled = android_report.get('compiled_apk')
    check('android.compiled_apk_matches_published', apk_hash,
          digest_file(Path(compiled)) if isinstance(compiled, str) else None)
    sdk = root / '.mac-build/android-tools/sdk'
    aapt = options.aapt
    if aapt is None:
        candidates = sorted((sdk / 'build-tools').glob('*/aapt'), reverse=True)
        aapt = candidates[0] if candidates else None
    try:
        icon_verification = icons.verify_android_icons(root, apk, aapt)
        check('android.launcher_icons.current', True, bool(icon_verification))
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.SubprocessError):
        check('android.launcher_icons.current', True, False)
    manifest = inspect_apk_version(apk, aapt)
    check('android.apk_metadata_readable', True, bool(manifest))
    for key, expected in (('package', 'com.mycalendar.sync'), ('versionName', version), ('versionCode', code)):
        check('android.apk.' + key, expected, manifest.get(key))
    # 启动器名称：默认（中文）“岁时”，英文系统 Suishi。
    labels = manifest.pop('labels', {})
    check('android.apk.label', release_resources.DISPLAY_NAMES['zh'], labels.get(''))
    check('android.apk.label.en', release_resources.DISPLAY_NAMES['en'], labels.get('en'))
    check('android.apk.label.legacy_absent', [], sorted(locale for locale, label in labels.items() if LEGACY_PRODUCT in label))
    for name in RETIRED_MOBILE_RESOURCES:
        file = root / 'mobile/www' / name
        check('android.www.retired_absent.' + name, True, not (file.exists() or file.is_symlink()))
    check('android.www_no_test_resources', [], sorted(file.relative_to(root / 'mobile/www').as_posix() for file in (root / 'mobile/www').rglob('*') if release_resources.is_test_resource(file.relative_to(root / 'mobile/www').as_posix())))
    www = {name: file for name, file in visible_files(root / 'mobile/www').items() if not release_resources.is_test_resource(name)}
    www_hashes = {name: digest_file(file) for name, file in www.items()}
    check('android.web_assets.present', True, bool(www_hashes))
    check('android.build_report.asset_count', len(www_hashes), android_report.get('verified_asset_count'))
    report_hashes = android_report.get('asset_sha256') or {}
    native_inputs = android_native_inputs(root)
    native_hashes = {name: digest_file(path) for name, path in native_inputs.items()}
    check('android.native_sources.present', True, bool(native_hashes))
    check('android.native_source_inventory', sorted(native_hashes), sorted(android_report.get('native_source_sha256') or {}))
    for name, expected in native_hashes.items():
        check('android.native_source.' + name, expected, (android_report.get('native_source_sha256') or {}).get(name))
    try:
        with zipfile.ZipFile(apk) as archive:
            names = set(archive.namelist())
            check('android.apk.no_test_resources', [], sorted(name for name in names if name.startswith('assets/public/') and release_resources.is_test_resource(name)))
            for name in RETIRED_MOBILE_RESOURCES:
                check('android.apk.retired_absent.' + name, True, 'assets/public/' + name not in names)
            for name, expected in www_hashes.items():
                member = 'assets/public/' + name
                actual = digest_bytes(archive.read(member)) if member in names else None
                check('android.apk.asset.' + name, expected, actual)
                check('android.build_report.asset.' + name, expected, report_hashes.get(name))
    except (OSError, ValueError, zipfile.BadZipFile):
        check('android.apk.readable', True, False)
    # The APK could match a stale www/ copy. Independently verify copy-shared's inputs.
    for name, file in visible_files(root / 'shared').items():
        if name.endswith('.js') and not release_resources.is_test_resource(name) and not name.startswith('desktop-'):
            check('android.shared.' + name, digest_file(file), www_hashes.get('js/shared/' + name))
        elif name.endswith('.css'):
            check('android.shared.' + name, digest_file(file), www_hashes.get('css/' + name))
    for name in ('marked.min.js', 'dompurify', 'leaflet', 'fflate.js', 'fflate.LICENSE', 'sqljs', 'fonts'):
        source = root / 'vendor' / name
        files = visible_files(source) if source.is_dir() else {'': source}
        for relative, file in files.items():
            key = 'vendor/' + name + ('/' + relative if relative else '')
            check('android.vendor.' + key, digest_file(file), www_hashes.get(key))
    for name, file in visible_files(root / 'styles/themes').items():
        check('android.theme_asset.' + name, digest_file(file), www_hashes.get('styles/themes/' + name))
    artifacts['android'] = {**manifest, 'apkSha256': apk_hash,
                            'buildReportSha256': digest_file(android_report_path),
                            'webAssetCount': len(www_hashes)}

    windows_artifact, windows_inputs = inspect_windows(options, root, version, source_hashes, check)
    artifacts['windows'] = windows_artifact

    # Fail closed if a concurrent build/source edit happened during verification.
    check('source.version_stable', version, load_json(root / 'package.json').get('version'))
    for name, expected in source_hashes.items():
        check('source.stable.' + name, expected, digest_file(sources[name]))
    for directory in RESOURCE_DIRS:
        check('source.inventory_stable.' + directory,
              sorted(name for name in source_hashes if name.startswith(directory + '/')),
              sorted(directory + '/' + name for name in visible_files(root / directory) if not release_resources.is_test_resource(name)))
    for name, expected in native_hashes.items():
        check('android.native_source_stable.' + name, expected, digest_file(native_inputs[name]))
    for name, expected in www_hashes.items():
        check('android.www_stable.' + name, expected, digest_file(www[name]))
    check('android.www_inventory_stable', sorted(www_hashes), sorted(visible_files(root / 'mobile/www')))
    check('android.apk_stable_during_verification', apk_hash, digest_file(apk))
    failures = [item['check'] for item in checks if not item['ok']]
    return {'schemaVersion': 2, 'ok': not failures, 'releaseVersion': version,
            'sourceManifestSha256': digest_bytes(json.dumps(source_hashes, sort_keys=True).encode()),
            'artifacts': artifacts, 'checkCount': len(checks), 'failedChecks': failures, 'checks': checks,
            'scope': 'Complete three-platform distributions, runtime identity and native/web source freshness; no network or diary access.'}, {apk, android_report_path, mac_report_path, *windows_inputs, *sources.values(), *www.values()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--mac-app', type=Path)
    parser.add_argument('--apk', type=Path)
    parser.add_argument('--android-report', type=Path)
    parser.add_argument('--windows-zip', type=Path)
    parser.add_argument('--windows-report', type=Path)
    parser.add_argument('--distributions-only', dest='check_windows_local', action='store_false', help='Verify full distributions before the explicit local Windows runtime refresh. Not a final release gate.')
    parser.add_argument('--node')
    parser.add_argument('--aapt', type=Path)
    parser.add_argument('--report', type=Path, help='Optional audit JSON inside ROOT/.mac-build; otherwise print JSON only.')
    options = parser.parse_args()
    try:
        result, inputs = verify(options)
        if options.report:
            target, allowed = options.report.resolve(), (options.root.resolve() / '.mac-build').resolve()
            if allowed not in target.parents or target.suffix != '.json' or target in {p.resolve() for p in inputs}:
                raise ValueError('UNSAFE_REPORT_PATH')
            target.parent.mkdir(parents=True, exist_ok=True)
            fd, temporary = tempfile.mkstemp(prefix='.verify-release-', suffix='.json', dir=target.parent)
            try:
                with os.fdopen(fd, 'w', encoding='utf-8') as out:
                    json.dump(result, out, ensure_ascii=False, indent=2)
                    out.write('\n')
                os.replace(temporary, target)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            print(json.dumps({key: result[key] for key in ('ok', 'releaseVersion', 'checkCount', 'failedChecks')}, ensure_ascii=False))
        else:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result['ok'] else 1
    except Exception as error:
        # Never echo subprocess output or JSON parse excerpts from packaged files.
        print(json.dumps({'ok': False, 'error': 'UNSAFE_REPORT_PATH' if str(error) == 'UNSAFE_REPORT_PATH' else 'VERIFICATION_FAILED',
                          'errorType': type(error).__name__}))
        return 1


if __name__ == '__main__':
    sys.exit(main())
