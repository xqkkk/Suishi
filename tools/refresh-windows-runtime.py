#!/usr/bin/env python3
"""Update the local portable Windows program files, preserving all user data.

Only manifest-declared runtime/app/helper files are eligible. Every overwritten
program file is backed up and rollback is attempted on any copy/check failure.
After the new runtime (Suishi.exe) is in place and verified, the program file
of the previous name (Chronicle.exe) is moved to the system Trash, so only one
program remains; it can be restored from the Trash and is never deleted outright.
Nothing else in the folder is removed.
"""
import argparse
import datetime
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('windows_builder', ROOT / 'tools/build-windows.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
TRASH = Path('/usr/bin/trash')
# 改名前（2.49.0 及以前）的主程序。只在新程序校验通过后移入废纸篓。
LEGACY_EXECUTABLES = (builder.release_resources.windows_exe(builder.release_resources.LEGACY_PRODUCT_NAME),)


def reject_links(root, relative):
    current = root
    for part in builder.safe_relative(relative).parts:
        current = current / part
        if current.is_symlink():
            raise RuntimeError('本机程序路径含符号链接，更新已停止：' + relative)


def refresh(distribution, destination=ROOT, report=None):
    distribution, destination = distribution.resolve(), destination.resolve()
    if distribution == destination:
        raise RuntimeError('候选程序目录不能就是正在更新的目录。')
    manifest = json.loads((distribution / 'release-manifest.json').read_text())
    if manifest.get('schemaVersion') != 1 or manifest.get('platform') != 'win32' or manifest.get('architecture') != 'x64':
        raise RuntimeError('不支持的 Windows 发行清单。')
    current_version = json.loads((ROOT / 'package.json').read_text())['version']
    if manifest.get('appVersion') != current_version:
        raise RuntimeError('候选 Windows 版本与当前源码版本不一致。')
    runtime = manifest['runtime']
    if runtime['version'] != builder.runtime_version() or runtime['sha256'] != builder.OFFICIAL_SHA256[runtime['version']]['x64']:
        raise RuntimeError('候选运行时不符合官方固定版本。')
    # Never allow arbitrary manifest entries to write into the live data folder.
    official_archive = ROOT / '.windows-build' / runtime['archive']
    if builder.sha256(official_archive) != runtime['sha256']:
        raise RuntimeError('缓存的 Windows 官方运行时校验失败。')
    with __import__('zipfile').ZipFile(official_archive) as official:
        expected_map = {(builder.EXECUTABLE if name == 'electron.exe' else name): name
                        for name in official.namelist() if not name.endswith('/') and name != 'resources/default_app.asar'}
    if runtime['fileMap'] != expected_map:
        raise RuntimeError('运行时文件清单不符合官方 ZIP。')
    candidates = {name: name for name in expected_map}
    candidates.update({'resources/app.asar': 'resources/app.asar',
                       'resources/native/usage-capture-windows.exe': 'resources/native/usage-capture-windows.exe'})
    for name in manifest.get('nativeSources', {}):
        if name.startswith('native/windows-runtime-licenses/') or name == 'native/usage-capture-windows.build.json':
            builder.safe_relative(name)
            candidates['resources/' + name] = 'resources/' + name
    expected = {}
    for target, source in candidates.items():
        builder.safe_relative(source)
        reject_links(destination, target)
        reject_links(distribution, source)
        declared = manifest['files'].get(source)
        if not declared or builder.sha256(distribution / source) != declared:
            raise RuntimeError('候选程序文件校验失败：' + source)
        expected[target] = declared
    if os.name == 'nt':
        # Windows users update via the fresh-folder workflow. This source checkout
        # helper is a release-maintenance operation, not a live app updater.
        raise RuntimeError('Windows 运行中请使用完整新目录加“导入旧版数据”，不要原地替换程序。')
    backup = ROOT / '.windows-build/previous-runtimes' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    backup.mkdir(parents=True)
    previous, backed_up = {}, {}
    for relative in candidates:
        target = destination / relative
        if target.exists():
            if not target.is_file():
                raise RuntimeError('本机程序目标不是普通文件：' + relative)
            previous[relative] = builder.sha256(target)
            if previous[relative] == expected[relative]:
                continue
            saved = backup / relative
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, saved)
            if builder.sha256(saved) != previous[relative]:
                raise RuntimeError('旧程序备份校验失败：' + relative)
            backed_up[relative] = previous[relative]
    changed = []
    try:
        for relative, source in candidates.items():
            target = destination / relative
            if target.exists() and builder.sha256(target) == expected[relative]:
                continue
            if target.exists() and builder.sha256(target) != previous.get(relative):
                raise RuntimeError('刷新期间程序文件发生变化：' + relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            fd, temporary = tempfile.mkstemp(prefix=target.name + '.new-', dir=target.parent)
            os.close(fd)
            try:
                shutil.copy2(distribution / source, temporary)
                if builder.sha256(temporary) != expected[relative]:
                    raise RuntimeError('程序写入校验失败：' + relative)
                os.replace(temporary, target)
                changed.append(relative)
            finally:
                Path(temporary).unlink(missing_ok=True)
        if any(builder.sha256(destination / name) != digest for name, digest in expected.items()):
            raise RuntimeError('刷新后程序校验失败。')
    except Exception:
        for relative in reversed(changed):
            if relative in previous:
                shutil.copy2(backup / relative, destination / relative)
            else:
                (destination / relative).unlink(missing_ok=True)
        raise
    result = {'appVersion': current_version, 'runtimeVersion': runtime['version'],
              'backupDirectory': str(backup), 'programFiles': expected, 'previousFiles': previous, 'backedUpFiles': backed_up,
              'changedProgramFiles': changed, 'userDataIncluded': False,
              'legacyPrograms': retire_legacy_programs(destination, expected)}
    report = report or ROOT / '.windows-build/local-runtime-verification.json'
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    return result


def move_to_trash(paths):
    # 只交给系统废纸篓，可在访达里恢复；任何情况下都不退回永久删除。
    if not TRASH.is_file():
        raise RuntimeError('找不到系统命令 ' + str(TRASH))
    result = subprocess.run([str(TRASH), *map(str, paths)], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout or '').strip()[:300] or '退出码 ' + str(result.returncode))


def retire_legacy_programs(destination, expected):
    """新程序就位并校验后，把旧名称的主程序（Chronicle.exe）移入废纸篓，目录里只留一个主程序。

    只处理 LEGACY_EXECUTABLES 列出的普通 PE 文件；符号链接、非程序文件、新运行时文件和数据都不动。
    移不走时原样保留并在结果里说明，不影响已经完成的刷新。"""
    try:
        verified = all(builder.sha256(destination / name) == digest for name, digest in expected.items())
    except OSError:
        verified = False
    if not verified:
        return {'movedToTrash': [], 'note': '新程序未通过校验，旧程序原样保留。'}
    candidates, kept = [], []
    for name in LEGACY_EXECUTABLES:
        path = destination / name
        if name in expected or not (path.exists() or path.is_symlink()):
            continue
        try:
            with path.open('rb') as source:
                program = not path.is_symlink() and path.is_file() and source.read(2) == b'MZ'
        except OSError:
            program = False
        if program:
            candidates.append(path)
        else:
            kept.append(name)
    result = {'movedToTrash': []}
    if kept:
        result.update(kept=kept, note='不是普通的 Windows 程序文件，未移动。')
    if not candidates:
        return result
    error, digests = '', {}
    try:
        digests = {path.name: builder.sha256(path) for path in candidates}
        move_to_trash(candidates)
    except (OSError, RuntimeError, subprocess.SubprocessError) as failure:
        error = str(failure)
    result['movedToTrash'] = [path.name for path in candidates if not (path.exists() or path.is_symlink())]
    result['sha256'] = {name: digests.get(name) for name in result['movedToTrash']}
    left = [path.name for path in candidates if path.exists() or path.is_symlink()]
    if left:
        result.update(notMoved=left, error='旧程序未能移入废纸篓，已原样保留' + ('：' + error if error else '。'))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='安全刷新源码目录旁的 Windows 完整运行时')
    parser.add_argument('--distribution', type=Path)
    parser.add_argument('--report', type=Path, default=ROOT / '.windows-build/local-runtime-verification.json')
    args = parser.parse_args()
    distribution = args.distribution
    if distribution is None:
        report = json.loads((ROOT / '.windows-build/build-verification.json').read_text())
        distribution = Path(report['distributionDirectory'])
    result = refresh(distribution, report=args.report)
    print('Windows 本机运行文件已校验更新；请使用 ' + builder.EXECUTABLE + '，用户数据未进入更新清单。')
    legacy = result['legacyPrograms']
    if legacy.get('movedToTrash'):
        print('旧名称程序已移入废纸篓（可在访达中恢复）：' + '、'.join(legacy['movedToTrash']))
    if legacy.get('notMoved'):
        print(legacy['error'])
