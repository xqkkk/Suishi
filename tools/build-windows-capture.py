#!/usr/bin/env python3
"""Build the small Windows sampler; never launches it or reads usage data.

Uses LLVM-MinGW cross compiler on macOS/Linux or native Windows. Set
CHRONICLE_WINDOWS_CXX or pass --compiler; on macOS the pinned toolchain is
downloaded (and its official checksum verified) when none is found.
Runtime has no non-system DLLs.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
TOOLCHAIN = {
    'project': 'https://github.com/mstorsjo/llvm-mingw',
    'version': '20260922',
    'macos_url': 'https://github.com/mstorsjo/llvm-mingw/releases/download/20260922/llvm-mingw-20260922-ucrt-macos-universal.tar.xz',
    'macos_sha256': '52e5f5a7b131021d0c39a37a38fa380a1da7885cd04bd61afd0cd4ecfb8bc1f3',
}

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def toolchain_cache():
    """下载的交叉编译器放在哪里：默认 ~/.cache/chronicle-toolchains，可用环境变量 CHRONICLE_TOOLCHAINS 换地方。"""
    return Path(os.environ.get('CHRONICLE_TOOLCHAINS') or Path.home() / '.cache/chronicle-toolchains')

def cached_compiler():
    return toolchain_cache() / ('llvm-mingw-' + TOOLCHAIN['version'] + '-ucrt-macos-universal') / 'bin/x86_64-w64-mingw32-clang++'

def fetch_toolchain():
    """macOS 上没有现成的交叉编译器时：下载固定版本的 LLVM-MinGW，核对校验值后解到缓存目录。返回编译器路径，办不到时返回 None。"""
    if sys.platform != 'darwin': return None
    compiler = cached_compiler()
    if compiler.exists(): return compiler
    cache = toolchain_cache(); cache.mkdir(parents=True, exist_ok=True)
    archive = cache / TOOLCHAIN['macos_url'].rsplit('/', 1)[1]
    if not archive.exists() or sha(archive) != TOOLCHAIN['macos_sha256']:
        print('下载 LLVM-MinGW ' + TOOLCHAIN['version'] + '（Windows 采集程序的交叉编译器）……', flush=True)
        partial = archive.with_name(archive.name + '.download')
        subprocess.run(['curl', '-L', '--fail', '--retry', '4', '--connect-timeout', '30', '--silent', '--show-error', '-o', str(partial), TOOLCHAIN['macos_url']], check=True)
        if sha(partial) != TOOLCHAIN['macos_sha256']:
            raise SystemExit('LLVM-MinGW 下载文件的校验值和固定的不一致，没有使用。')
        partial.replace(archive)
    subprocess.run(['/usr/bin/tar', '-xJf', str(archive), '-C', str(cache)], check=True)
    return compiler if compiler.exists() else None

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--compiler', default=os.environ.get('CHRONICLE_WINDOWS_CXX'))
    parser.add_argument('--verify-only', action='store_true')
    args = parser.parse_args()
    output = ROOT / 'native/usage-capture-windows.exe'
    sources = [ROOT / 'native/usage-capture-windows.cpp', ROOT / 'native/windows-usage-core.h']
    manifest_path = ROOT / 'native/usage-capture-windows.build.json'
    if args.verify_only:
        manifest = json.loads(manifest_path.read_text())
        assert manifest['sha256'] == sha(output), 'Windows helper binary has changed; rebuild it.'
        for source in sources:
            assert manifest['sources'][source.name] == sha(source), 'Windows helper source changed; rebuild it.'
        data = output.read_bytes()
        assert data[:2] == b'MZ', 'Windows helper is not PE'
        pe = struct.unpack_from('<I', data, 0x3c)[0]
        assert data[pe:pe+4] == b'PE\x00\x00' and struct.unpack_from('<H', data, pe+4)[0] == 0x8664, 'Windows helper must be x64 PE'
        print(json.dumps({'status': 'verified', 'sha256': manifest['sha256'], 'bytes': len(data)}))
        return
    compiler = args.compiler or shutil.which('x86_64-w64-mingw32-clang++') or fetch_toolchain()
    if not compiler:
        raise SystemExit('Set CHRONICLE_WINDOWS_CXX to an LLVM-MinGW x86_64 cross compiler; see native/windows-usage-capture.md.')
    compiler = str(compiler)
    temporary = output.with_suffix('.building.exe')
    flags = ['-std=c++17', '-Os', '-static', '-Wall', '-Wextra', '-Werror', '-DUNICODE', '-D_UNICODE', '-mguard=cf']
    link = ['-luser32', '-lwtsapi32', '-lversion', '-lkernel32', '-Wl,--no-insert-timestamp', '-Wl,--dynamicbase', '-Wl,--nxcompat', '-s']
    subprocess.run([compiler, *flags, str(sources[0]), '-o', str(temporary), *link], check=True)
    temporary.replace(output)
    compiler_version = subprocess.check_output([compiler, '--version'], text=True).splitlines()[0]
    manifest = {'format': 1, 'target': 'x86_64-pc-windows-msvc-compatible', 'minimumWindows': '10', 'toolchain': TOOLCHAIN,
                'compiler': compiler_version, 'flags': flags+link, 'sources': {p.name: sha(p) for p in sources}, 'sha256': sha(output), 'bytes': output.stat().st_size,
                'runtimeDependencies': 'Windows system DLLs only; statically linked C++ runtime',
                'nativeExecutionVerified': False}
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps({'status': 'built', 'sha256': manifest['sha256'], 'bytes': manifest['bytes']}))

if __name__ == '__main__':
    main()
