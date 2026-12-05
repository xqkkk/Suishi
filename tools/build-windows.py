#!/usr/bin/env python3
"""Create a clean, portable Windows distribution from the current shared source.

No prior app.asar is extracted and no user-data directory is read. Electron is
the same pinned runtime as the Mac build; its official digest is verified before
any executable is used. Building on macOS does not claim Windows execution QA.
The program is Suishi.exe inside a top-level Suishi/ folder of
Suishi-Windows-<version>-x64.zip; its icon and the Explorer name fields
(release_resources.WINDOWS_VERSION_STRINGS) are patched in place.
"""
import argparse
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import struct
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
icon_spec = importlib.util.spec_from_file_location('chronicle_icon_resources', Path(__file__).with_name('icon_resources.py'))
icons = importlib.util.module_from_spec(icon_spec)
icon_spec.loader.exec_module(icons)
resource_spec = importlib.util.spec_from_file_location('chronicle_release_resources', Path(__file__).with_name('release_resources.py'))
release_resources = importlib.util.module_from_spec(resource_spec)
resource_spec.loader.exec_module(release_resources)
CACHE = ROOT / '.windows-build'
OFFICIAL_SHA256 = {
    '44.4.5': {'x64': '11c395820a5aaa8ebcc0686b476d0ac98a730274ebfbdc8cf5538a7c2815cb5d'},
}
RESOURCE_FILES = ('main.js', 'index.html', 'icon.png')
RESOURCE_DIRS = ('scripts', 'shared', 'styles', 'vendor')
ASSET_SUFFIXES = {'.js', '.css', '.png', '.svg', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.ttf', '.wasm'}
JSON_ASSETS = {'styles/themes/provenance.json', 'vendor/sqljs/provenance.json', 'vendor/journal-libraries.json', 'vendor/fonts/lxgw-wenkai/provenance.json'}
PRIVATE_COMPONENTS = {'media', 'memos-v1', 'usage-v1', 'sync-traffic-v1', 'node_modules', '_merge_backup', '_pending_update', '_applying_update'}
NATIVE_HELPER = 'native/usage-capture-windows.exe'
PRODUCT = release_resources.PRODUCT_NAME
EXECUTABLE = release_resources.windows_exe()
ARCHIVE_ROOT = PRODUCT + '/'


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def run(*args, **kwargs):
    return subprocess.run([str(arg) for arg in args], check=True, **kwargs)


def runtime_version():
    # Read the Mac builder's pin without executing its build.
    spec = importlib.util.spec_from_file_location('chronicle_mac_builder', ROOT / 'tools/build-mac.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    version = module.VERSION
    if version not in OFFICIAL_SHA256:
        raise RuntimeError('Mac 运行时已变化：请先核对并固定相同版本的 Windows 官方校验值。')
    return version


def local_tool(name):
    """本机工具的位置写在 .mac-build/local-tools.json（不进仓库），例如 {"node": "/path/to/node"}；没有这个文件或这一项时返回 None。"""
    try:
        value = json.loads((Path(__file__).resolve().parent.parent / '.mac-build/local-tools.json').read_text(encoding='utf-8')).get(name)
    except (OSError, ValueError, AttributeError):
        return None
    return value if value and Path(value).is_file() else None


def node_executable():
    candidates = [os.environ.get('CHRONICLE_NODE'), shutil.which('node'), local_tool('node')]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    raise RuntimeError('构建需要 Node.js：请装好并放进 PATH，或用环境变量 CHRONICLE_NODE、.mac-build/local-tools.json 指明位置。')


def safe_relative(value):
    path = PurePosixPath(value)
    if not value or '\\' in value or ':' in value or '\x00' in value or path.is_absolute() or '..' in path.parts:
        raise ValueError('非安全的相对路径：' + value)
    return path


def source_inventory(root=ROOT):
    result = list(RESOURCE_FILES)
    for folder in RESOURCE_DIRS:
        base = root / folder
        if not base.is_dir() or base.is_symlink():
            raise RuntimeError('资源目录无效：' + folder)
        for source in sorted(base.rglob('*')):
            relative = source.relative_to(root).as_posix()
            parts = safe_relative(relative).parts
            if release_resources.is_test_resource(relative):
                continue
            if source.is_symlink():
                raise RuntimeError('应用资源不能是符号链接：' + relative)
            if source.is_dir():
                continue
            if any(part.startswith('.') or part in PRIVATE_COMPONENTS for part in parts):
                raise RuntimeError('应用资源目录含非发行内容：' + relative)
            if (source.suffix.lower() not in ASSET_SUFFIXES and relative not in JSON_ASSETS
                    and not source.name.lower().startswith('license') and not source.name.lower().endswith('.license')):
                raise RuntimeError('未列入发行白名单的资源：' + relative)
            result.append(relative)
    for relative in result:
        source = root / relative
        if not source.is_file() or source.is_symlink():
            raise RuntimeError('缺少发行资源：' + relative)
    return sorted(result)


def download(url, destination):
    temporary = destination.with_name(destination.name + '.download-' + str(os.getpid()))
    try:
        run('/usr/bin/curl' if Path('/usr/bin/curl').exists() else 'curl', '--http1.1',
            '--fail', '--silent', '--show-error', '--location', '--retry', '1',
            '--connect-timeout', '20', '--max-time', '600', '--output', temporary, url)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def electron_archive(version, arch):
    filename = f'electron-v{version}-win32-{arch}.zip'
    expected = OFFICIAL_SHA256[version][arch]
    official = f'https://github.com/electron/electron/releases/download/v{version}'
    checksum_path = ROOT / '.mac-build/SHASUMS256.official.txt'
    if checksum_path.exists():
        values = {fields[1].lstrip('*'): fields[0] for line in checksum_path.read_text().splitlines()
                  if len(fields := line.split()) == 2}
        if filename in values and values[filename] != expected:
            raise RuntimeError('已有官方校验清单与固定的 Windows 校验值不符。')
    target = CACHE / filename
    candidates = [target, target.with_suffix('.zip.download'), target.with_suffix('.mirror.zip')]
    for candidate in candidates:
        if candidate.is_file() and sha256(candidate) == expected:
            if candidate != target:
                os.replace(candidate, target)
            source = f'https://npmmirror.com/mirrors/electron/{version}/{filename}' if candidate.name.endswith('.mirror.zip') else official + '/' + filename
            return target, source
    for base in (official, f'https://npmmirror.com/mirrors/electron/{version}'):
        try:
            print('获取并校验 Windows Electron ' + version + '…', flush=True)
            download(base + '/' + filename, target)
            if sha256(target) != expected:
                raise RuntimeError('Windows Electron SHA-256 不符。')
            return target, base + '/' + filename
        except (subprocess.CalledProcessError, RuntimeError) as error:
            print(str(error), flush=True)
    raise RuntimeError('无法取得通过官方 SHA-256 校验的 Windows Electron。')


def extract_runtime(archive, destination):
    file_map = {}
    with zipfile.ZipFile(archive) as source:
        seen = set()
        for info in source.infolist():
            name = info.filename.rstrip('/')
            if not name:
                continue
            path = safe_relative(name)
            normalized = name.casefold()
            if normalized in seen:
                raise RuntimeError('运行时包含重复路径：' + name)
            seen.add(normalized)
            if stat.S_ISLNK(info.external_attr >> 16):
                raise RuntimeError('Windows 运行时不允许符号链接。')
            if info.is_dir() or name == 'resources/default_app.asar':
                continue
            output_name = EXECUTABLE if name == 'electron.exe' else name
            target = destination / output_name
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.open(info) as reader, target.open('wb') as writer:
                shutil.copyfileobj(reader, writer)
            file_map[output_name] = name
    if not (destination / EXECUTABLE).is_file():
        raise RuntimeError('Windows 运行时中缺少主程序。')
    return file_map


def verify_pe(path, machine=0x8664):
    with Path(path).open('rb') as source:
        if source.read(2) != b'MZ':
            raise RuntimeError('不是 Windows PE 程序：' + Path(path).name)
        source.seek(0x3c)
        pointer = struct.unpack('<I', source.read(4))[0]
        source.seek(pointer)
        if source.read(4) != b'PE\0\0' or struct.unpack('<H', source.read(2))[0] != machine:
            raise RuntimeError('Windows 程序架构不是 x64：' + Path(path).name)


def require_asar():
    """打包要用项目根目录 node_modules 里的 @electron/asar；没装的话先说清楚，免得下载、编译完了才失败。"""
    if subprocess.run([str(node_executable()), '-e', "require.resolve('@electron/asar')"], cwd=ROOT, capture_output=True).returncode:
        raise RuntimeError('缺少打包用的依赖 @electron/asar：请先在项目根目录运行一次 npm install。')


def create_asar(source_dir, target, inventory, package):
    for relative in inventory:
        destination = source_dir / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / relative, destination)
    (source_dir / 'package.json').write_text(json.dumps(package, ensure_ascii=False, indent=2) + '\n')
    # Validate the archive contents against the stage before returning.
    script = '''const asar=require('@electron/asar'),fs=require('fs'),path=require('path');
    (async()=>{const [source,target]=process.argv.slice(1);await asar.createPackage(source,target);
    for(const name of asar.listPackage(target)){const rel=name.replace(/^\\//,'');if(asar.statFile(target,rel).files)continue;
    if(!fs.readFileSync(path.join(source,rel)).equals(asar.extractFile(target,rel)))throw Error('ASAR内容不符:'+rel);}})()
    .catch(error=>{console.error(error.message);process.exitCode=1});'''
    run(node_executable(), '-e', script, source_dir, target, cwd=ROOT)


def payload_files(directory):
    return {source.relative_to(directory).as_posix(): sha256(source)
            for source in sorted(directory.rglob('*')) if source.is_file() and source.name != 'release-manifest.json'}


def make_zip(directory, target):
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for file in sorted(directory.rglob('*')):
            if file.is_file():
                archive.write(file, ARCHIVE_ROOT + file.relative_to(directory).as_posix())
    with zipfile.ZipFile(target) as archive:
        bad = archive.testzip()
        if bad:
            raise RuntimeError('发行 ZIP 校验失败：' + bad)


def verify_distribution_zip(candidate, expected_manifest):
    """Verify the complete archive before publishing its versioned download."""
    with zipfile.ZipFile(candidate) as archive:
        names = archive.namelist()
        expected = [ARCHIVE_ROOT + name for name in expected_manifest['files']]
        expected.append(ARCHIVE_ROOT + 'release-manifest.json')
        if sorted(names) != sorted(expected):
            raise RuntimeError('发行 ZIP 文件列表与完整清单不一致。')
        if json.loads(archive.read(ARCHIVE_ROOT + 'release-manifest.json')) != expected_manifest:
            raise RuntimeError('发行 ZIP 内的版本清单不一致。')
        for name, expected_hash in expected_manifest['files'].items():
            safe_relative(name)
            digest = hashlib.sha256()
            with archive.open(ARCHIVE_ROOT + name) as reader:
                for chunk in iter(lambda: reader.read(1024 * 1024), b''):
                    digest.update(chunk)
            if digest.hexdigest() != expected_hash:
                raise RuntimeError('发行 ZIP 内文件哈希不一致：' + name)


def publish_archive(candidate, destination, backup_directory):
    """Copy one verified archive atomically, retaining the old public artifact."""
    if candidate.is_symlink() or destination.is_symlink():
        raise RuntimeError('发行文件不能是符号链接。')
    candidate_hash = sha256(candidate)
    destination.parent.mkdir(parents=True, exist_ok=True)
    previous_hash = sha256(destination) if destination.exists() else None
    if previous_hash == candidate_hash:
        return {'path': str(destination.resolve()), 'sha256': candidate_hash, 'bytes': destination.stat().st_size}
    if previous_hash:
        backup_directory.mkdir(parents=True, exist_ok=True)
        saved = backup_directory / (destination.stem + '-' + previous_hash[:12] + '.zip')
        if saved.is_symlink():
            raise RuntimeError('上次发行包备份不能是符号链接。')
        if not saved.exists():
            shutil.copyfile(destination, saved)
        if sha256(saved) != previous_hash:
            raise RuntimeError('无法验证上次 Windows 发行包的备份。')
    fd, temporary_name = tempfile.mkstemp(prefix=destination.name + '.tmp-', dir=destination.parent)
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        shutil.copyfile(candidate, temporary)
        if sha256(temporary) != candidate_hash:
            raise RuntimeError('发布前 Windows 发行包复制校验失败。')
        if (sha256(destination) if destination.exists() else None) != previous_hash:
            raise RuntimeError('发布期间上次发行包发生了变化。')
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return {'path': str(destination.resolve()), 'sha256': candidate_hash, 'bytes': destination.stat().st_size}


def main():
    parser = argparse.ArgumentParser(description='构建完整的岁时（Suishi）Windows x64 绿色版')
    parser.add_argument('--output-dir', type=Path, default=ROOT)
    parser.add_argument('--report', type=Path, default=CACHE / 'build-verification.json')
    parser.add_argument('--verify-only', action='store_true')
    parser.add_argument('--skip-native-build', action='store_true', help='只供已单独重建并验证 helper 的发行流水线使用')
    args = parser.parse_args()
    CACHE.mkdir(exist_ok=True)
    version = runtime_version()
    # 便宜的检查放在下载之前。
    if not args.verify_only:
        require_asar()
    archive, download_source = electron_archive(version, 'x64')
    if args.verify_only:
        print('Windows 运行时官方 SHA-256 校验通过。')
        return
    icons.verify_generated_icons(ROOT)
    if not args.skip_native_build:
        run('python3', ROOT / 'tools/build-windows-capture.py')
    else:
        run('python3', ROOT / 'tools/build-windows-capture.py', '--verify-only')
    verify_pe(ROOT / NATIVE_HELPER)
    source_package = json.loads((ROOT / 'package.json').read_text())
    app_version = source_package['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?', app_version):
        raise RuntimeError('不支持的应用版本号。')
    package = {key: source_package[key] for key in ('name', 'version', 'main')}
    inventory = source_inventory()
    source_hashes = {relative: sha256(ROOT / relative) for relative in inventory}
    stage = Path(tempfile.mkdtemp(prefix='build-', dir=CACHE))
    distribution = stage / PRODUCT
    distribution.mkdir()
    runtime_files = extract_runtime(archive, distribution)
    icon_patch = icons.patch_executable(distribution / EXECUTABLE, ROOT / 'assets/branding/chronicle.ico')
    # 任务管理器、启动项和“属性 → 详细信息”显示的名称；版本号与版权保留 Electron 运行时原值。
    version_patch = icons.patch_version_strings(distribution / EXECUTABLE, release_resources.WINDOWS_VERSION_STRINGS)
    verify_pe(distribution / EXECUTABLE)
    resources = distribution / 'resources'
    resources.mkdir(exist_ok=True)
    create_asar(stage / 'app-source', resources / 'app.asar', inventory, package)
    native = resources / 'native'
    native.mkdir()
    native_inventory = [NATIVE_HELPER, 'native/usage-capture-windows.build.json']
    native_inventory.extend(path.relative_to(ROOT).as_posix() for path in
                            sorted((ROOT / 'native/windows-runtime-licenses').rglob('*')) if path.is_file())
    native_hashes = {relative: sha256(ROOT / relative) for relative in native_inventory}
    for relative in native_inventory:
        source = ROOT / relative
        if source.is_symlink():
            raise RuntimeError('原生组件不能是链接。')
        target = resources / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    extras = {'tools/import-old-data.cjs': 'tools/windows-import-data.cjs',
              '导入旧版数据.cmd': 'tools/windows-import-data.cmd',
              'tools/verify-install.cjs': 'tools/windows-verify-install.cjs',
              '检查程序.cmd': 'tools/windows-verify-install.cmd',
              '使用说明.txt': 'tools/windows-readme.txt'}
    support_hashes = {source: sha256(ROOT / source) for source in extras.values()}
    for destination, source in extras.items():
        target = distribution / destination
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / source, target)
    # Abort if source changed mid-build: the release gate can then retry coherently.
    if any(sha256(ROOT / relative) != digest for relative, digest in source_hashes.items()):
        raise RuntimeError('构建期间源码变化，请重新构建 Windows 包。')
    for relative, digest in native_hashes.items():
        if sha256(ROOT / relative) != digest or sha256(resources / relative) != digest:
            raise RuntimeError('构建期间原生组件变化，请重新构建 Windows 包。')
    for destination, source in extras.items():
        if sha256(ROOT / source) != support_hashes[source] or sha256(distribution / destination) != support_hashes[source]:
            raise RuntimeError('构建期间发行辅助工具变化，请重新构建 Windows 包。')
    if {key: json.loads((ROOT / 'package.json').read_text())[key] for key in package} != package:
        raise RuntimeError('构建期间应用版本变化，请重新构建 Windows 包。')
    runtime = {'version': version, 'archive': archive.name, 'archivePath': str(archive.resolve()),
               'sha256': sha256(archive), 'source': download_source,
               'checksumsSource': f'https://github.com/electron/electron/releases/download/v{version}/SHASUMS256.txt',
               'fileMap': runtime_files, 'iconPatch': icon_patch, 'versionPatch': version_patch}
    manifest = {'schemaVersion': 1, 'appVersion': app_version, 'platform': 'win32', 'architecture': 'x64',
                'runtime': {key: value for key, value in runtime.items() if key != 'archivePath'},
                'packagedPackage': package, 'sourceFiles': source_hashes,
                'nativeSources': native_hashes,
                'supportSources': {destination: {'source': source, 'sha256': support_hashes[source]} for destination, source in extras.items()},
                'files': payload_files(distribution)}
    manifest_path = distribution / 'release-manifest.json'
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    candidate = stage / release_resources.windows_zip(app_version)
    make_zip(distribution, candidate)
    verify_distribution_zip(candidate, manifest)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    published = args.output_dir / candidate.name
    archive_metadata = publish_archive(candidate, published, CACHE / 'previous-packages')
    report = {'appVersion': app_version, 'runtime': runtime,
              'archive': archive_metadata,
              'distributionDirectory': str(distribution.resolve()),
              'manifest': {'path': str(manifest_path.resolve()), 'sha256': sha256(manifest_path)},
              'checks': {'officialRuntimeChecksum': True, 'freshResourceAllowlist': True,
                         'asarBytesMatchSource': True, 'noBundledUserData': True, 'peX64': True,
                         'completeManifestVerified': True, 'peIconResourcesVerified': True,
                         'peVersionStringsVerified': True,
                         'windowsExecutionTested': False}}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(f'完整 Windows {app_version} 发行包已生成：{published}')
    print('尚需在 Windows 实机验证桌面集成和系统事件；跨平台构建不等同于 Windows 实测。')


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        # 缺依赖、校验不过这类问题只说原因，不甩一屏调用栈。
        raise SystemExit('构建失败：' + str(error))
