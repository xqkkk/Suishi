#!/usr/bin/env python3
"""Build and verify every platform of 岁时 (Suishi), then publish a local immutable set.

No upload, user-data migration or application restart is performed. Existing
individual builders retain their backups. The latest pointer is changed only
after all three canonical distributions (Suishi.app, Suishi-Android-<v>.apk,
Suishi-Windows-<v>-x64.zip) and the local Windows runtime pass the gate.
Legacy download and executable aliases are not published or required.
After the pointer moves, older APK / Windows ZIP copies in the project root,
root installers that still carry the previous name Chronicle (APK, Windows ZIP,
Mac ZIP) and the packages inside older snapshots go to the system Trash
(recoverable, never deleted outright); every snapshot keeps its manifest as the
version history. Chronicle.app and other folders are never touched.
"""
import argparse
import datetime
try:
    import fcntl
except ImportError:
    fcntl = None
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import zipfile

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('chronicle_release_gate', Path(__file__).with_name('verify-release.py'))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
names = gate.release_resources


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.' + path.name + '-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            json.dump(value, output, ensure_ascii=False, indent=2)
            output.write('\n')
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def run_stage(root, name, command, logs):
    print(name, flush=True)
    # 每个步骤单独一份日志：Windows 完整构建与本机程序更新不能互相覆盖。
    with (logs / ('-'.join(name.split()) + '.log')).open('w', encoding='utf-8') as output:
        result = subprocess.run(command, cwd=root, stdout=output, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError('构建步骤失败：' + name + '；详细结果保留在 ' + str(logs))


def run_gate(root, local=True):
    options = SimpleNamespace(root=root, mac_app=None, apk=None, android_report=None,
                              windows_zip=None, windows_report=None, node=None, aapt=None,
                              check_windows_local=local)
    report, _ = gate.verify(options)
    if not report['ok']:
        raise RuntimeError('发布核验未通过：' + ', '.join(report['failedChecks'][:12]))
    return report


def app_inventory(app):
    values = {}
    for path in sorted(app.rglob('*')):
        relative = path.relative_to(app.parent).as_posix()
        if path.is_symlink():
            values[relative] = {'kind': 'symlink', 'target': os.readlink(path)}
        elif path.is_file():
            values[relative] = {'kind': 'file', 'sha256': gate.digest_file(path)}
    if not values:
        raise RuntimeError('Mac 应用包缺失。')
    return values


def archive_mac(app, destination):
    before = app_inventory(app)
    subprocess.run(['/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(app), str(destination)], check=True)
    with zipfile.ZipFile(destination) as archive:
        names = {entry.filename for entry in archive.infolist() if not entry.is_dir() and not entry.filename.startswith('__MACOSX/')}
        if names != set(before):
            raise RuntimeError('Mac 分发包文件清单不一致。')
        for name, record in before.items():
            data = archive.read(name)
            if record['kind'] == 'symlink':
                valid = data == record['target'].encode('utf-8')
            else:
                valid = gate.digest_bytes(data) == record['sha256']
            if not valid:
                raise RuntimeError('Mac 分发包内容校验失败。')
    if before != app_inventory(app):
        raise RuntimeError('打包过程中 Mac 应用发生变化，请重新发布。')
    return gate.digest_bytes(json.dumps(before, sort_keys=True).encode())


def publish_set(root, report, logs, archive_mac_fn=archive_mac):
    version = report['releaseVersion']
    platforms = report.get('artifacts') or {}
    if (not report.get('ok') or not all(platforms.get(name) for name in ('mac', 'android', 'windows'))
            or not platforms.get('windows', {}).get('localRuntimeVerified')):
        raise RuntimeError('只有全部平台及本机运行时通过核验后才能更新最新版本。')
    release_root = root / 'releases'
    release_root.mkdir(exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    stage = Path(tempfile.mkdtemp(prefix='.pending-' + version + '-', dir=release_root))
    architecture = report['artifacts']['mac'].get('architecture') or 'unknown'
    artifacts = {}
    mac_zip = stage / names.mac_zip(version, architecture)
    tree_hash = archive_mac_fn(root / names.mac_app(), mac_zip)
    artifacts['mac'] = {'file': mac_zip.name, 'sha256': gate.digest_file(mac_zip), 'bytes': mac_zip.stat().st_size,
                        'appTreeSha256': tree_hash, 'runtimeVersion': report['artifacts']['mac'].get('runtimeVersion'), 'architecture': architecture}
    for platform, filename, expected_key in [
        ('android', names.android_apk(version), 'apkSha256'),
        ('windows', names.windows_zip(version), 'zipSha256')]:
        source, destination = root / filename, stage / filename
        expected = report['artifacts'][platform].get(expected_key)
        if not expected or gate.digest_file(source) != expected:
            raise RuntimeError(platform + ' 分发包在核验后发生变化。')
        shutil.copy2(source, destination)
        if gate.digest_file(destination) != expected or gate.digest_file(source) != expected:
            raise RuntimeError(platform + ' 分发包复制校验失败。')
        artifacts[platform] = {'file': filename, 'sha256': expected, 'bytes': destination.stat().st_size,
                               'runtime': report['artifacts'][platform].get('runtime') or {'platform': 'Android', 'versionCode': report['artifacts'][platform].get('versionCode')}}
    # Source and installed artifacts must still be identical after snapshotting.
    after = run_gate(root, local=True)
    if after['releaseVersion'] != version or after['sourceManifestSha256'] != report['sourceManifestSha256'] or after['artifacts'] != report['artifacts']:
        raise RuntimeError('发布快照期间源码或应用发生变化，最新版本指针保持不变。')
    atomic_json(logs / 'verification.json', after)
    manifest = {'schemaVersion': 1, 'version': version, 'createdAt': stamp, 'verified': True,
                'sourceManifestSha256': after['sourceManifestSha256'], 'verificationCheckCount': after['checkCount'],
                'platforms': artifacts}
    atomic_json(stage / 'manifest.json', manifest)
    manifest_hash = gate.digest_file(stage / 'manifest.json')
    target = release_root / version / (stamp + '-' + manifest_hash[:10])
    target.parent.mkdir(exist_ok=True)
    if target.exists():
        raise RuntimeError('版本快照目标已存在；未覆盖。')
    os.replace(stage, target)
    atomic_json(release_root / 'latest.json', {'schemaVersion': 1, 'version': version,
                'manifest': (target / 'manifest.json').relative_to(release_root).as_posix(), 'manifestSha256': manifest_hash})
    return {'ok': True, 'version': version, 'manifest': str(target / 'manifest.json'), 'latest': str(release_root / 'latest.json')}


TRASH = Path('/usr/bin/trash')
PRODUCT, LEGACY = re.escape(names.PRODUCT_NAME), re.escape(names.LEGACY_PRODUCT_NAME)
# 当前名称：根目录只清理比本次更早的 APK 和 Windows ZIP。
ROOT_DISTRIBUTIONS = (re.compile(PRODUCT + r'-Android-(\d+\.\d+\.\d+)\.apk'),
                      re.compile(PRODUCT + r'-Windows-(\d+\.\d+\.\d+)-x64\.zip'))
# 改名前（Chronicle）的安装包已被同版本或更新的新名称完整集合取代：不高于本次版本的一律清理。
LEGACY_DISTRIBUTIONS = (re.compile(LEGACY + r'-Android-(\d+\.\d+\.\d+)\.apk'),
                        re.compile(LEGACY + r'-Windows-(\d+\.\d+\.\d+)-x64\.zip'),
                        re.compile(LEGACY + r'-macOS-(\d+\.\d+\.\d+)-\w+\.zip'))
SNAPSHOT_PACKAGES = re.compile('(?:' + PRODUCT + '|' + LEGACY + r')-(?:macOS-\d+\.\d+\.\d+-\w+\.zip|Android-\d+\.\d+\.\d+\.apk|Windows-\d+\.\d+\.\d+-x64\.zip)')


def version_key(text):
    match = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)', str(text or ''))
    return tuple(int(part) for part in match.groups()) if match else None


def is_older(found, current):
    """版本号两次重新从 0.1.0 开始，重定前的安装包虽然数字大，也要算作更早的版本：
    · 2026-11-25 从 2.50.5 重定：新编号到 2.0.0 之前，旧编号的 2.x 一律算更早；
    · 2026-12-02 从 0.2.0 重定（开源的第一个版本）：新编号到 0.2.0 之前，重定前发布的 0.2.0 算更早。"""
    if current < (2, 0, 0) <= found:
        return True
    if current < (0, 2, 0) == found:
        return True
    return found < current


def move_to_trash(paths):
    # 只交给系统废纸篓，可在访达里恢复；任何情况下都不退回永久删除。
    if not TRASH.is_file():
        raise RuntimeError('找不到系统命令 ' + str(TRASH))
    result = subprocess.run([str(TRASH), *map(str, paths)], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout or '').strip()[:300] or '退出码 ' + str(result.returncode))


def retire_old_distributions(root, version):
    """依用户要求，项目根目录只留当前版本的 APK 和 Windows ZIP。

    更早版本移入系统废纸篓。改名（2026-11-23）前的 Chronicle-Android/Windows/macOS 安装包
    只要不高于本次版本也一并移入废纸篓。当前或更高版本的新名称安装包、符号链接、文件夹
    （包括正在使用的 Chronicle.app）、Chronicle.exe、releases/ 快照、备份和其他文件都不动。
    只在新版本集合发布完成后调用；清理失败不影响已完成的发布，只在结果里说明。"""
    current = version_key(version)
    if current is None:
        return {'movedToTrash': [], 'note': '版本号无法比较，未清理旧安装包。'}
    old = []
    for path in sorted(root.iterdir()):
        if not path.is_file() or path.is_symlink():
            continue
        for pattern in ROOT_DISTRIBUTIONS + LEGACY_DISTRIBUTIONS:
            match = pattern.fullmatch(path.name)
            found = version_key(match.group(1)) if match else None
            if found is not None and (is_older(found, current) or (pattern in LEGACY_DISTRIBUTIONS and found == current)):
                old.append(path)
                break
    return trash_paths(old, root)


def trash_paths(paths, base):
    if not paths:
        return {'movedToTrash': []}
    error = ''
    try:
        move_to_trash(paths)
    except (OSError, RuntimeError, subprocess.SubprocessError) as failure:
        error = str(failure)
    name = lambda path: path.relative_to(base).as_posix()
    result = {'movedToTrash': [name(path) for path in paths if not path.exists()]}
    left = [name(path) for path in paths if path.exists()]
    if left:
        result.update(notMoved=left, error='旧安装包未能移入废纸篓，已原样保留' + ('：' + error if error else '。'))
    return result


def latest_snapshot(release_root):
    pointer = json.loads((release_root / 'latest.json').read_text(encoding='utf-8'))
    manifest = (release_root / pointer['manifest']).resolve()
    if (release_root.resolve() not in manifest.parents or not manifest.is_file()
            or gate.digest_file(manifest) != pointer['manifestSha256']):
        raise RuntimeError('最新版本指针与快照清单不一致')
    return manifest.parent


def old_snapshot_packages(release_root):
    keep = latest_snapshot(release_root)
    return [path for path in sorted(release_root.glob('*/*/*'))
            if path.parent.resolve() != keep and path.is_file() and not path.is_symlink() and SNAPSHOT_PACKAGES.fullmatch(path.name)]


def retire_old_snapshots(root):
    """依用户要求（2026-11-09），releases/ 只有最新快照保留安装包。

    其他快照里的 Mac ZIP、APK、Windows ZIP（新名称 Suishi-* 与改名前的 Chronicle-*）移入系统
    废纸篓；manifest.json 等其余文件作为历史清单原样保留。latest.json 与清单哈希对不上时一个文件都不动。"""
    release_root = root / 'releases'
    try:
        old = old_snapshot_packages(release_root)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        return {'movedToTrash': [], 'note': '无法确认最新快照，未清理旧快照：' + str(error)}
    return trash_paths(old, release_root)


def release(root=ROOT, adopt_built=False, verify_only=False):
    if sys.platform != 'darwin' or fcntl is None:
        raise RuntimeError('三端统一发布需要 macOS 构建主机。请在 Mac 项目目录运行 python3 tools/release.py；Windows 升级请使用已验证的完整 ZIP 和“导入旧版数据”。只读检查可运行 tools/verify-release.py。')
    root = root.resolve()
    cache = root / '.mac-build'
    cache.mkdir(exist_ok=True)
    with (cache / 'release.lock').open('a') as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('已有一个发布流程正在运行。')
        if verify_only:
            result = run_gate(root)
            return {key: result[key] for key in ('ok', 'releaseVersion', 'checkCount')}
        logs = Path(tempfile.mkdtemp(prefix='release-', dir=cache))
        if not adopt_built:
            for label, name in [('macOS', 'build-mac.py'), ('Android', 'build-android.py'), ('Windows', 'build-windows.py')]:
                run_stage(root, label + ' 完整构建', [sys.executable, str(root / 'tools' / name)], logs)
        print('验证三端完整分发包……', flush=True)
        run_gate(root, local=False)
        run_stage(root, 'Windows 本机程序更新', [sys.executable, str(root / 'tools/refresh-windows-runtime.py')], logs)
        report = run_gate(root, local=True)
        print('保存已验证版本快照……', flush=True)
        result = publish_set(root, report, logs)
        # 最新版本指针更新之后才清理；发布失败时旧安装包原样保留。
        print('把根目录和旧快照里的旧版安装包移入废纸篓……', flush=True)
        return dict(result, oldDistributions=retire_old_distributions(root, report['releaseVersion']),
                    oldSnapshots=retire_old_snapshots(root))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--adopt-built', action='store_true', help='Use already built packages, then run the same full gate, local Windows refresh and immutable snapshot; no platform is skipped.')
    parser.add_argument('--verify-only', action='store_true', help='Read-only gate; do not build, refresh or update latest.')
    args = parser.parse_args()
    try:
        print(json.dumps(release(adopt_built=args.adopt_built, verify_only=args.verify_only), ensure_ascii=False, indent=2))
        return 0
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(json.dumps({'ok': False, 'error': str(error), 'latestUnchanged': True}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
