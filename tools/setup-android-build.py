#!/usr/bin/env python3
"""Prepare an isolated Android build toolchain from verified official downloads."""
from pathlib import Path
import concurrent.futures
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent.parent
BASE = ROOT / '.mac-build/android-tools'
SDK = BASE / 'sdk'

def fetch_json(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return json.load(response)

def download(job):
    name, url, checksum, algorithm = job
    target = BASE / name
    if not target.exists() or hashlib.new(algorithm, target.read_bytes()).hexdigest() != checksum:
        partial = target.with_suffix(target.suffix + '.download')
        subprocess.run(['curl', '-L', '--fail', '--retry', '4', '--connect-timeout', '30',
                        '--silent', '--show-error', '-o', str(partial), url], check=True)
        if hashlib.new(algorithm, partial.read_bytes()).hexdigest() != checksum:
            raise RuntimeError('Official checksum mismatch: ' + name)
        os.replace(partial, target)
    print('Verified ' + name, flush=True)
    return target

def extract_tar(archive_path, destination):
    """把 tar 包解到目标目录，返回包里最上层那个文件夹的名字。
    新一些的 Python 用自带的安全过滤（filter='data'）；旧的（比如 macOS 自带的 3.9.6）没有这个参数，
    就先自己确认每一项、每个链接都落在目标目录里面，再解。"""
    with tarfile.open(archive_path) as archive:
        first = archive.getnames()[0].split('/')[0]
        try:
            archive.extractall(destination, filter='data')
        except TypeError:
            base = Path(destination).resolve()
            inside = lambda path: path == base or base in path.parents
            for member in archive.getmembers():
                target = (base / member.name).resolve()
                if not inside(target): raise RuntimeError('压缩包里有落在目标目录以外的路径，没有解压：' + member.name)
                if member.issym() and not inside((target.parent / member.linkname).resolve()):
                    raise RuntimeError('压缩包里有指向目标目录以外的链接，没有解压：' + member.name)
                if member.islnk() and not inside((base / member.linkname).resolve()):
                    raise RuntimeError('压缩包里有指向目标目录以外的链接，没有解压：' + member.name)
                if not (member.isfile() or member.isdir() or member.issym() or member.islnk()):
                    raise RuntimeError('压缩包里有不认识的条目类型，没有解压：' + member.name)
            archive.extractall(destination)
    return first

def jdk_arch(machine=None):
    """Azul 的下载接口里，Apple 芯片叫 aarch64，Intel 叫 x64。"""
    return 'aarch64' if (machine or platform.machine()).lower() in ('arm64', 'aarch64') else 'x64'

def main():
    if sys.platform != 'darwin':
        raise SystemExit('这个脚本只在 macOS 上准备安卓构建工具（下载的是 macOS 版的 JDK 和 SDK）。')
    BASE.mkdir(parents=True, exist_ok=True)
    metadata_path = BASE / 'jdk-download.json'
    metadata = json.loads(metadata_path.read_text()) if metadata_path.exists() else {}
    if 'sha256_hash' not in metadata:
        packages = fetch_json('https://api.azul.com/metadata/v1/zulu/packages/?java_version=17&os=macos&arch=' + jdk_arch() + '&archive_type=tar.gz&java_package_type=jdk&latest=true&release_status=ga&availability_types=CA')
        package = next(p for p in packages if '-ca-jdk' in p.get('name', '') and 'fx-' not in p['name'])
        metadata = fetch_json('https://api.azul.com/metadata/v1/zulu/packages/' + package['package_uuid'])
        metadata_path.write_text(json.dumps(metadata, indent=2))
    repository_path = BASE / 'sdk-repository.xml'
    if not repository_path.exists():
        repository_path.write_bytes(urllib.request.urlopen('https://dl.google.com/android/repository/repository2-1.xml', timeout=60).read())
    repository = ET.fromstring(repository_path.read_bytes())
    jobs = [('jdk17.tar.gz', metadata['download_url'], metadata['sha256_hash'], 'sha256')]
    wanted = [('platforms;android-34', 'platform34.zip'), ('cmdline-tools;13.0', 'commandline-tools13.zip'), ('platform-tools', 'platform-tools.zip')]
    # build-tools 34.0.0：SDK 里还没有、本机也没有解好的那一份时，和别的包一样从官方清单下载并核对校验值。
    unpacked_build_tools = BASE / 'build-tools-34/android-14'
    if not (SDK / 'build-tools/34.0.0').exists() and not unpacked_build_tools.exists():
        wanted.append(('build-tools;34.0.0', 'build-tools34.zip'))
    for package_name, filename in wanted:
        packages = [p for p in repository.findall('remotePackage') if p.attrib.get('path') == package_name]
        package = max(packages, key=lambda p: int(p.findtext('revision/major') or 0))
        archive = next(a for a in package.findall('./archives/archive') if a.findtext('host-os') in (None, 'macosx'))
        jobs.append((filename, 'https://dl.google.com/android/repository/' + archive.findtext('./complete/url'), archive.findtext('./complete/checksum'), 'sha1'))
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(download, jobs))
    jdk = BASE / 'jdk17'
    if not (jdk / 'Contents/Home/bin/javac').exists():
        first = extract_tar(BASE / 'jdk17.tar.gz', BASE)
        shutil.move(str(BASE / first), str(jdk))
    SDK.mkdir(exist_ok=True)
    properties = SDK / 'platforms/android-34/source.properties'
    if properties.exists() and 'ExtensionLevel=12' in properties.read_text():
        shutil.move(str(SDK / 'platforms/android-34'), str(BASE / 'platform34-ext12-cache'))
    if not (SDK / 'platforms/android-34/android.jar').exists():
        temporary = BASE / 'platform-extracted'
        with zipfile.ZipFile(BASE / 'platform34.zip') as archive:
            archive.extractall(temporary)
        folder = next(p for p in temporary.iterdir() if p.is_dir())
        (SDK / 'platforms').mkdir(exist_ok=True)
        shutil.move(str(folder), str(SDK / 'platforms/android-34'))
    if not (SDK / 'cmdline-tools/13.0/bin/sdkmanager').exists():
        temporary = BASE / 'commandline-extracted'
        with zipfile.ZipFile(BASE / 'commandline-tools13.zip') as archive:
            archive.extractall(temporary)
        (SDK / 'cmdline-tools').mkdir(exist_ok=True)
        shutil.move(str(temporary / 'cmdline-tools'), str(SDK / 'cmdline-tools/13.0'))
    if not (SDK / 'platform-tools/adb').exists():
        with zipfile.ZipFile(BASE / 'platform-tools.zip') as archive:
            archive.extractall(SDK)
    build_tools = SDK / 'build-tools/34.0.0'
    if not build_tools.exists():
        if not unpacked_build_tools.exists():
            with zipfile.ZipFile(BASE / 'build-tools34.zip') as archive:
                archive.extractall(BASE / 'build-tools-34')
        build_tools.parent.mkdir(exist_ok=True)
        shutil.copytree(unpacked_build_tools, build_tools)
    for directory in [jdk / 'Contents/Home/bin', SDK / 'cmdline-tools/13.0/bin', SDK / 'platform-tools', build_tools]:
        for file in directory.iterdir():
            if file.is_file() and file.suffix not in ['.jar', '.json', '.txt', '.properties', '.xml']:
                file.chmod(file.stat().st_mode | 0o111)
    env = os.environ.copy()
    env['JAVA_HOME'] = str(jdk / 'Contents/Home')
    env['ANDROID_HOME'] = str(SDK)
    env['PATH'] = str(jdk / 'Contents/Home/bin') + os.pathsep + env.get('PATH', '')
    subprocess.run([str(SDK / 'cmdline-tools/13.0/bin/sdkmanager'), '--sdk_root=' + str(SDK), '--licenses'],
                   input='y\n' * 20, text=True, env=env, check=True, stdout=subprocess.DEVNULL)
    report = {'jdk': env['JAVA_HOME'], 'sdk': str(SDK), 'downloads': [{'file': n, 'url': u, a: c} for n,u,c,a in jobs]}
    (BASE / 'build-toolchain.json').write_text(json.dumps(report, indent=2))
    print('Android toolchain ready', flush=True)

if __name__ == '__main__':
    main()
