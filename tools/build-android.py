#!/usr/bin/env python3
"""Compile, sign and verify the complete Android application (not an asset patch).

Publishes only Suishi-Android-<version>.apk; the launcher shows 岁时 (default,
Chinese) or Suishi (English). Package id and signing identity are unchanged.
"""
from pathlib import Path
import argparse
import importlib.util
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
icon_spec = importlib.util.spec_from_file_location('chronicle_icon_resources', Path(__file__).with_name('icon_resources.py'))
icons = importlib.util.module_from_spec(icon_spec)
icon_spec.loader.exec_module(icons)
resource_spec = importlib.util.spec_from_file_location('chronicle_release_resources', Path(__file__).with_name('release_resources.py'))
release_resources = importlib.util.module_from_spec(resource_spec)
resource_spec.loader.exec_module(release_resources)
TOOLS = ROOT / '.mac-build/android-tools'
SIGNING_PROPERTIES = ROOT / 'mobile/android/keystore.properties'


def signing_settings(properties=None):
    """签名配置在 mobile/android/keystore.properties（不进仓库，模板见 docs/keystore.properties.example）。
    这里只看两项：storeFile 指的 keystore 在不在；可选的 certSha256（签名证书的 SHA-256，64 位十六进制）。"""
    properties = properties or SIGNING_PROPERTIES
    if not properties.is_file():
        raise RuntimeError('没有安卓签名配置：先生成一个 keystore，再照 docs/keystore.properties.example 写好 mobile/android/keystore.properties。')
    values = {}
    for line in properties.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if line and not line.startswith(('#', '!')) and '=' in line:
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip()
    store = values.get('storeFile', '')
    if not store: raise RuntimeError('keystore.properties 里没有填 storeFile。')
    # 和 Gradle 一样：storeFile 写相对路径时相对 mobile/android/app。
    if not (Path(store) if os.path.isabs(store) else properties.parent / 'app' / store).is_file():
        raise RuntimeError('找不到 keystore.properties 里 storeFile 指的 keystore 文件。')
    pinned = re.sub(r'[\s:]', '', values.get('certSha256', '')).lower()
    if pinned and not re.fullmatch(r'[0-9a-f]{64}', pinned):
        raise RuntimeError('keystore.properties 里的 certSha256 应当是签名证书的 SHA-256（64 位十六进制）。')
    return {'certSha256': pinned}


def check_certificate(certs, pinned):
    """APK 只能有一个签名证书；配置里写了 certSha256 就必须是它（换错 keystore 签出来的包装不上已有的版本，不能发布）。"""
    if len(certs) != 1: raise RuntimeError('APK 应当正好有一个签名证书；没有发布。')
    if pinned and certs[0] != pinned:
        raise RuntimeError('Signed certificate differs from certSha256 in keystore.properties; output not published.')
    return certs[0]

def publish_apk(apk, target, backup_directory):
    """Publish only the versioned APK; preserve any previous build of that version."""
    if apk.is_symlink() or target.is_symlink():
        raise RuntimeError('APK publication does not accept symbolic links.')
    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    previous = hashlib.sha256(target.read_bytes()).hexdigest() if target.exists() else None
    if previous == digest:
        return
    if previous:
        backup_directory.mkdir(parents=True, exist_ok=True)
        backup = backup_directory / (target.stem + '-' + previous[:12] + '.apk')
        if backup.is_symlink(): raise RuntimeError('APK backup cannot be a symbolic link.')
        if not backup.exists(): shutil.copy2(target, backup)
        if hashlib.sha256(backup.read_bytes()).hexdigest() != previous:
            raise RuntimeError('Previous APK backup verification failed.')
    fd, temporary_name = tempfile.mkstemp(prefix=target.name + '.tmp-', dir=target.parent)
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        shutil.copy2(apk, temporary)
        if hashlib.sha256(temporary.read_bytes()).hexdigest() != digest:
            raise RuntimeError('APK publication copy verification failed.')
        current = hashlib.sha256(target.read_bytes()).hexdigest() if target.exists() else None
        if current != previous:
            raise RuntimeError('Published APK changed during publication.')
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)

def native_input_hashes():
    base = ROOT / 'mobile/android/app/src/main'
    files = [file for file in base.rglob('*') if file.is_file()
             and not file.relative_to(base).as_posix().startswith('assets/public/')
             and not any(part.startswith('.') or part.endswith('~') for part in file.relative_to(base).parts)]
    files += [ROOT / name for name in ('mobile/android/app/build.gradle', 'mobile/android/build.gradle',
              'mobile/android/variables.gradle', 'mobile/android/gradle.properties',
              'mobile/capacitor.config.json', 'mobile/capacitor.config.ts') if (ROOT / name).is_file()]
    return {file.relative_to(ROOT).as_posix(): hashlib.sha256(file.read_bytes()).hexdigest() for file in sorted(files)}

def local_tool(name):
    """本机工具的位置写在 .mac-build/local-tools.json（不进仓库），例如 {"node": "/path/to/node"}；没有这个文件或这一项时返回 None。"""
    try:
        value = json.loads((Path(__file__).resolve().parent.parent / '.mac-build/local-tools.json').read_text(encoding='utf-8')).get(name)
    except (OSError, ValueError, AttributeError):
        return None
    return value if value and Path(value).is_file() else None


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--no-publish', action='store_true'); options = parser.parse_args()
    signing = signing_settings()
    if not (ROOT / 'mobile/node_modules/@capacitor/cli/bin/capacitor').is_file():
        raise RuntimeError('手机端的构建依赖还没装：请先在 mobile/ 里运行一次 npm install。')
    if not (TOOLS / 'build-toolchain.json').exists():
        subprocess.run([sys.executable, str(ROOT / 'tools/setup-android-build.py')], check=True)
    release_version = json.loads((ROOT / 'package.json').read_text())['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', release_version): raise RuntimeError('Root version must be major.minor.patch.')
    major, minor, patch = map(int, release_version.split('.'))
    # 版本号两次重新从 0.1.0 开始（2026-11-25 从 2.50.5；2026-12-02 从 0.2.0，作为开源的第一个版本）。
    # 安卓 versionCode 不能变小，否则已装的旧版无法覆盖升级：第一次加了 3000000（0.2.0 = 3002000），这一次加到 6000000（0.1.0 = 6001000）。
    expected_code = 6000000 + major * 1000000 + minor * 1000 + patch
    if minor >= 1000 or patch >= 1000 or not 1 <= expected_code <= 2100000000: raise RuntimeError('Root version exceeds Android versionCode range.')
    config = json.loads((TOOLS / 'build-toolchain.json').read_text())
    env = os.environ.copy(); env['JAVA_HOME'] = config['jdk']; env['ANDROID_HOME'] = config['sdk']; env['ANDROID_SDK_ROOT'] = config['sdk']
    env['GRADLE_USER_HOME'] = str(TOOLS / 'gradle-cache')
    node_path = os.environ.get('CHRONICLE_NODE') or shutil.which('node') or local_tool('node')
    if not node_path: raise RuntimeError('构建需要 Node.js：请装好并放进 PATH，或用环境变量 CHRONICLE_NODE、.mac-build/local-tools.json 指明位置。')
    node = Path(node_path)
    env['PATH'] = str(node.parent) + os.pathsep + str(Path(config['jdk']) / 'bin') + os.pathsep + env.get('PATH', '')
    (ROOT / 'mobile/android/local.properties').write_text('sdk.dir=' + config['sdk'] + '\n')
    subprocess.run([str(node), 'scripts/copy-shared.js'], cwd=ROOT / 'mobile', env=env, check=True)
    subprocess.run([str(node), 'node_modules/@capacitor/cli/bin/capacitor', 'sync', 'android'], cwd=ROOT / 'mobile', env=env, check=True)
    icons.verify_generated_icons(ROOT)
    native_source_hashes = native_input_hashes()
    subprocess.run(['./gradlew', '--no-daemon', '--console=plain', 'assembleRelease'], cwd=ROOT / 'mobile/android', env=env, check=True)
    if native_source_hashes != native_input_hashes(): raise RuntimeError('Native sources changed during Android build; rebuild required.')
    apk = ROOT / 'mobile/android/app/build/outputs/apk/release/app-release.apk'
    signer = [str(Path(config['jdk']) / 'bin/java'), '-jar', str(Path(config['sdk']) / 'build-tools/34.0.0/lib/apksigner.jar')]
    result = subprocess.run(signer + ['verify', '--verbose', '--print-certs', str(apk)], capture_output=True, text=True, check=True)
    certs = re.findall(r'certificate SHA-256 digest: ([0-9a-f]+)', result.stdout)
    certificate = check_certificate(certs, signing['certSha256'])
    if not signing['certSha256']:
        print('签名证书 SHA-256：' + certificate + '\n建议在 mobile/android/keystore.properties 里加一行 certSha256=' + certificate
              + '，以后万一换错了 keystore，构建会直接拦下来。', flush=True)
    signatures = {name: ('Verified using ' + name + ' scheme') in result.stdout and bool(re.search(r'Verified using ' + name + r' scheme[^\n]*: true', result.stdout)) for name in ['v1','v2']}
    if not all(signatures.values()): raise RuntimeError('APK requires both v1 and v2 signatures.')
    aapt = Path(config['sdk']) / 'build-tools/34.0.0/aapt'
    badging = subprocess.run([str(aapt), 'dump', 'badging', str(apk)], capture_output=True, text=True, encoding='utf-8', check=True).stdout
    package = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging)
    if not package or package.group(1) != 'com.mycalendar.sync' or int(package.group(2)) != expected_code or package.group(3) != release_version:
        raise RuntimeError('Unexpected package identity/version; output not published.')
    if 'application-debuggable' in badging: raise RuntimeError('Refusing to publish a debuggable release.')
    manifest = subprocess.run([str(aapt), 'dump', 'xmltree', str(apk), 'AndroidManifest.xml'], capture_output=True, text=True, check=True).stdout
    if re.search(r'E: instrumentation(?:\s|$)', manifest): raise RuntimeError('Test instrumentation found in production manifest.')
    # 启动器名称：默认（中文）“岁时”，英文系统 values-en 的 Suishi。
    for line in ("application-label:'" + release_resources.DISPLAY_NAMES['zh'] + "'", "application-label-en:'" + release_resources.DISPLAY_NAMES['en'] + "'"):
        if not re.search('^' + re.escape(line) + '$', badging, re.M): raise RuntimeError('Launcher label missing: ' + line)
    if release_resources.LEGACY_PRODUCT_NAME in ''.join(re.findall(r"^application-label[^:]*:'([^']*)'", badging, re.M)): raise RuntimeError('Old launcher name remains in APK.')
    expected_permissions = ['ACCESS_COARSE_LOCATION','ACCESS_FINE_LOCATION','RECORD_AUDIO','POST_NOTIFICATIONS','USE_BIOMETRIC','PACKAGE_USAGE_STATS']
    for permission in expected_permissions:
        if 'android.permission.' + permission not in badging: raise RuntimeError('Missing Android permission: ' + permission)
    if 'android.permission.ACCESS_BACKGROUND_LOCATION' in badging: raise RuntimeError('Unexpected background location permission.')
    asset_hashes = {}
    with zipfile.ZipFile(apk) as archive:
        if any('/vendor/emoticons/' in name or name.endswith('/js/shared/emoticons.js') for name in archive.namelist()): raise RuntimeError('Removed screenshot emoji assets remain in APK.')
        for file in (ROOT / 'mobile/www').rglob('*'):
            relative = file.relative_to(ROOT / 'mobile/www')
            if not file.is_file() or any(part.startswith('.') or part.endswith('~') for part in relative.parts): continue
            name = 'assets/public/' + relative.as_posix()
            if archive.read(name) != file.read_bytes(): raise RuntimeError('Stale APK web asset: ' + str(relative))
            asset_hashes[str(relative)] = hashlib.sha256(file.read_bytes()).hexdigest()
        dex = b''.join(archive.read(name) for name in archive.namelist() if re.fullmatch(r'classes\d*\.dex',name))
        if b'ChronicleNativeInstrumentedTest' in dex or b'isolated-android-instrumentation' in dex or b'androidx/test/runner/AndroidJUnitRunner' in dex: raise RuntimeError('Android test code or synthetic fixture found in production DEX.')
        if b'JournalContextPlugin' not in dex or b'JournalReminderReceiver' not in dex: raise RuntimeError('Native diary classes missing from DEX.')
        if any(name not in dex for name in [b'AndroidUsagePlugin',b'AndroidUsageStore',b'UsageSyncWorker']): raise RuntimeError('Native usage recording classes missing from DEX.')
        if b'AndroidUsageCaptureInstrumentedTest' in dex or b'UsageCloudNativeInstrumentedTest' in dex: raise RuntimeError('Usage test code found in release DEX.')
    icon_verification = icons.verify_android_icons(ROOT, apk, aapt)
    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    target = ROOT / release_resources.android_apk(package.group(3))
    if not options.no_publish:
        publish_apk(apk, target, ROOT / '_merge_backup/android-native-originals')
    report = {'package': package.group(1), 'versionCode': int(package.group(2)), 'versionName': package.group(3),
              'certificate_sha256': certificate, 'certificate_pinned': bool(signing['certSha256']), 'apk_sha256': digest, 'compiled_apk': str(apk),
              'published_apk': str(target) if not options.no_publish else None, 'build_kind': 'complete-gradle-assembleRelease', 'root_version': release_version, 'version_source': 'root-package.json',
              'signatures': signatures, 'verified_asset_count': len(asset_hashes), 'asset_sha256': asset_hashes,
              'native_source_sha256': native_source_hashes, 'launcher_icons': icon_verification,
              'foreground_permissions': expected_permissions, 'background_location_permission': False, 'native_classes_verified': True, 'release_debuggable': False, 'instrumentation_packaged': False, 'test_fixture_packaged': False}
    (TOOLS / 'latest-native-build.json').write_text(json.dumps(report, indent=2))
    print(json.dumps({key:value for key,value in report.items() if key not in ('asset_sha256','native_source_sha256')}, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        # 缺配置、校验不过这类问题只说原因，不甩一屏调用栈。
        print('构建失败：' + str(error), file=sys.stderr)
        sys.exit(1)
