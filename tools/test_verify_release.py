"""Synthetic release-gate tests; no real packages, network, or user data are written."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import zipfile

spec = importlib.util.spec_from_file_location('release_gate', Path(__file__).with_name('verify-release.py'))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
fixture_spec = importlib.util.spec_from_file_location('icon_fixture', Path(__file__).with_name('icon_test_fixture.py'))
icon_fixture = importlib.util.module_from_spec(fixture_spec)
fixture_spec.loader.exec_module(icon_fixture)
mac_spec = importlib.util.spec_from_file_location('mac_builder', Path(__file__).with_name('build-mac.py'))
mac_builder = importlib.util.module_from_spec(mac_spec)
mac_spec.loader.exec_module(mac_builder)

RETIRED_TEST_RESOURCES = (
    'shared/emoticons.js',
    'vendor/emoticons/wechat-facepalm-source.png',
    'vendor/emoticons/provenance.json',
)


class ReleaseGateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='chronicle-release-gate-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.version = '2.2.0'
        def write(name, value):
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(value if isinstance(value, bytes) else value.encode())
            return file
        self.write = write
        write('package.json', json.dumps({'name': 'chronicle-fixture', 'version': self.version, 'main': 'main.js'}))
        for name in ['main.js', 'index.html', 'icon.png', 'scripts/ui.js', 'shared/sync-model.js', 'styles/ui.css',
                     'vendor/marked.min.js', 'vendor/fflate.js', 'vendor/fflate.LICENSE', 'vendor/dompurify/purify.min.js',
                     'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/sqljs/sql-wasm.js', 'vendor/sqljs/sql-wasm.wasm',
                     'vendor/fonts/lxgw-wenkai/lxgwwenkai-bold-subset-114.woff2', 'vendor/fonts/lxgw-wenkai/LICENSE-OFL.txt']:
            write(name, 'synthetic-' + name)
        actual_root = Path(__file__).resolve().parent.parent
        generated = json.loads((actual_root / 'assets/branding/generated.json').read_text())
        for name in [*generated['outputs'], 'assets/branding/chronicle.svg', 'assets/branding/generated.json', 'tools/generate-icons.cjs']:
            write(name, (actual_root / name).read_bytes())
        mac = self.root / 'Suishi.app/Contents'
        resources = mac / 'Resources/app'
        resources.mkdir(parents=True)
        for name in ['main.js', 'index.html', 'icon.png', 'package.json']:
            shutil.copy2(self.root / name, resources / name)
        for directory in gate.RESOURCE_DIRS:
            shutil.copytree(self.root / directory, resources / directory)
        self.mac_plist = {'CFBundleShortVersionString': self.version, 'CFBundleVersion': self.version, 'CFBundleIconFile': 'calendar.icns',
                          'CFBundleName': 'Suishi', 'CFBundleDisplayName': 'Suishi', 'CFBundleExecutable': 'Suishi',
                          'CFBundleIdentifier': 'com.calendar.desktop.mac', 'LSHasLocalizedDisplayName': True,
                          'NSMicrophoneUsageDescription': mac_builder.PERMISSION_TEXT['en']['NSMicrophoneUsageDescription']}
        (mac / 'Info.plist').write_bytes(plistlib.dumps(self.mac_plist))
        # 与构建脚本写入的内容相同：中文系统“岁时”，其他语言 Suishi。
        for folder, language in gate.release_resources.MAC_LOCALIZATIONS:
            write('Suishi.app/Contents/Resources/' + folder + '/InfoPlist.strings', mac_builder.localized_info_strings(language))
        for name in gate.MAC_HELPERS:
            write('Suishi.app/Contents/Frameworks/' + name + '.app/Contents/MacOS/' + name, b'synthetic-helper')
            write('Suishi.app/Contents/Frameworks/' + name + '.app/Contents/Info.plist', plistlib.dumps({'CFBundleExecutable': name, 'CFBundleName': name}))
        write('Suishi.app/Contents/Resources/calendar.icns', (self.root / 'assets/branding/chronicle.icns').read_bytes())
        executable = write('Suishi.app/Contents/MacOS/Suishi', b'synthetic-mac-runtime')
        write('Suishi.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist',
              plistlib.dumps({'CFBundleVersion': gate.ELECTRON_VERSION}))
        write('.mac-build/latest-mac-build.json', json.dumps({'appVersion': self.version, 'runtimeVersion': gate.ELECTRON_VERSION,
              'architecture': 'arm64', 'executableSha256': gate.digest_file(executable), 'nativeSourceSha256': {},
              'designatedRequirements': gate.MAC_DESIGNATED_REQUIREMENTS}))
        write('mobile/package.json', json.dumps({'version': self.version}))
        write('mobile/www/js/version.js', 'window.ChronicleAppInfo=Object.freeze(' + json.dumps({'version': self.version}) + ');')
        write('mobile/www/index.html', 'synthetic-mobile')
        write('mobile/www/js/app.js', "const DEFAULT_CONFIG = {enabled: false, username: '', password: ''};")
        write('mobile/www/js/shared/sync-model.js', (self.root / 'shared/sync-model.js').read_bytes())
        write('mobile/android/app/src/main/AndroidManifest.xml', '<manifest synthetic="true"/>')
        write('mobile/android/app/src/main/java/Native.java', 'synthetic-native')
        shutil.copytree(self.root / 'vendor', self.root / 'mobile/www/vendor')
        self.apk = self.root / ('Suishi-Android-' + self.version + '.apk')
        www = gate.visible_files(self.root / 'mobile/www')
        with zipfile.ZipFile(self.apk, 'w') as archive:
            for source in (self.root / 'mobile/android/app/src/main/res').glob('mipmap-*/*.png'):
                archive.writestr('res/' + source.parent.name + '/' + source.name, source.read_bytes())
            for name, file in www.items():
                archive.writestr('assets/public/' + name, file.read_bytes())
        self.report = self.root / '.mac-build/android-tools/latest-native-build.json'
        write(str(self.report.relative_to(self.root)), json.dumps({
            'root_version': self.version, 'versionName': self.version, 'versionCode': gate.version_code(self.version),
            'version_source': 'root-package.json', 'build_kind': 'complete-gradle-assembleRelease',
            'apk_sha256': gate.digest_file(self.apk), 'compiled_apk': str(self.apk), 'published_apk': str(self.apk),
            'native_source_sha256': {name: gate.digest_file(file) for name, file in gate.android_native_inputs(self.root).items()},
            'verified_asset_count': len(www), 'asset_sha256': {name: gate.digest_file(file) for name, file in www.items()}}))
        self.write('resources/app.asar', 'synthetic-asar')
        self.write('native/usage-capture-windows.exe', b'MZsynthetic-helper')
        for source in gate.WINDOWS_SUPPORT_SOURCES.values(): self.write(source, 'synthetic-support-' + source)
        self.write('native/usage-capture-windows.cpp', 'synthetic-current-cpp')
        self.write('native/windows-usage-core.h', 'synthetic-current-header')
        self.write('native/usage-capture-windows.build.json', json.dumps({'sha256': gate.digest_file(self.root / 'native/usage-capture-windows.exe'),
            'sources': {name: gate.digest_file(self.root / 'native' / name) for name in ('usage-capture-windows.cpp', 'windows-usage-core.h')}}))
        self.runtime = self.root / 'official-windows.zip'
        runtime_files = {'electron.exe': icon_fixture.synthetic_pe(), 'icudtl.dat': b'icu', 'resources.pak': b'resources',
                         'chrome_100_percent.pak': b'100', 'chrome_200_percent.pak': b'200', 'ffmpeg.dll': b'MZffmpeg',
                         'LICENSE': b'synthetic-public-license', 'resources/default_app.asar': b'default-app'}
        with zipfile.ZipFile(self.runtime, 'w') as archive:
            for name, data in runtime_files.items(): archive.writestr(name, data)
        self.write('tools/build-windows.py', "OFFICIAL_SHA256 = {'44.4.5': {'x64': '" + gate.digest_file(self.runtime) + "'}}\n")
        self.windows_payload = {('Suishi.exe' if name == 'electron.exe' else name): value for name, value in runtime_files.items() if name != 'resources/default_app.asar'}
        ico = (self.root / 'assets/branding/chronicle.ico').read_bytes()
        self.icon_exe = gate.icons.replace_pe_icons(runtime_files['electron.exe'], ico)
        icon_patch = gate.icons.icon_patch_record(runtime_files['electron.exe'], self.icon_exe, ico)
        strings = gate.release_resources.WINDOWS_VERSION_STRINGS
        self.windows_payload['Suishi.exe'] = gate.icons.replace_pe_version_strings(self.icon_exe, strings)
        version_patch = gate.icons.version_patch_record(self.icon_exe, self.windows_payload['Suishi.exe'], strings)
        self.windows_payload.update({'resources/app.asar': b'synthetic-asar', 'resources/native/usage-capture-windows.exe': b'MZsynthetic-helper'})
        self.windows_payload['resources/native/usage-capture-windows.build.json'] = (self.root / 'native/usage-capture-windows.build.json').read_bytes()
        self.windows_payload.update({target: (self.root / source).read_bytes() for target, source in gate.WINDOWS_SUPPORT_SOURCES.items()})
        for name, data in self.windows_payload.items(): self.write(name, data)
        self.windows_manifest = {'schemaVersion': 1, 'appVersion': self.version, 'platform': 'win32', 'architecture': 'x64',
             'runtime': {'iconPatch': icon_patch, 'versionPatch': version_patch, 'version': gate.ELECTRON_VERSION, 'archive': self.runtime.name, 'sha256': gate.digest_file(self.runtime),
                         'fileMap': {('Suishi.exe' if name == 'electron.exe' else name): name for name in runtime_files if name != 'resources/default_app.asar'}},
             'nativeSources': {name: gate.digest_file(self.root / name) for name in ('native/usage-capture-windows.exe', 'native/usage-capture-windows.build.json')},
             'supportSources': {target: {'source': source, 'sha256': gate.digest_file(self.root / source)} for target, source in gate.WINDOWS_SUPPORT_SOURCES.items()},
             'sourceFiles': {name: gate.digest_file(resources / name) for name in ['main.js', 'index.html', 'icon.png']},
             'files': {name: gate.digest_bytes(data) for name, data in self.windows_payload.items()}}
        for directory in gate.RESOURCE_DIRS:
            self.windows_manifest['sourceFiles'].update({directory + '/' + name: gate.digest_file(file) for name, file in gate.visible_files(resources / directory).items()})
        self.windows_zip = self.root / ('Suishi-Windows-' + self.version + '-x64.zip')
        self.windows_folder = 'Suishi/'
        self.write_windows()
        self.aapt = self.write('bin/aapt', 'mock')
        self.apk_version = self.version
        self.apk_labels = {'': '岁时', 'de': '岁时', 'en': 'Suishi', 'en-GB': 'Suishi', 'zh-CN': '岁时'}
        self.asar_version = self.version
        self.asar_overrides = {}
        self.asar_omitted = set()
        self.asar_requests = []
        self.options = SimpleNamespace(root=self.root, mac_app=None, apk=None, android_report=None,
                                       windows_zip=None, windows_report=None, check_windows_local=True, node='mock-node', aapt=self.aapt)
        self.mock = patch.object(gate.subprocess, 'run', side_effect=self.run_tool)
        self.mock.start()
        self.addCleanup(self.mock.stop)

    def write_windows(self):
        self.windows_manifest['files'] = {name: gate.digest_bytes(data) for name, data in self.windows_payload.items()}
        manifest = json.dumps(self.windows_manifest).encode()
        with zipfile.ZipFile(self.windows_zip, 'w') as archive:
            for name, data in self.windows_payload.items(): archive.writestr(self.windows_folder + name, data)
            archive.writestr(self.windows_folder + 'release-manifest.json', manifest)
        self.write('.windows-build/build-verification.json', json.dumps({'appVersion': self.version,
            'archive': {'path': str(self.windows_zip), 'sha256': gate.digest_file(self.windows_zip)},
            'manifest': {'sha256': gate.digest_bytes(manifest)},
            'runtime': {**self.windows_manifest['runtime'], 'archivePath': str(self.runtime)}}))

    def run_tool(self, args, **kwargs):
        if args[0] == str(self.aapt) and '--values' in args:
            # 底色跟着当前图标走（从夹具里那份 ic_launcher_background.xml 读），换图标不用再改这里。
            color = re.search(r'#([0-9A-Fa-f]{6})', (self.root / 'mobile/android/app/src/main/res/values/ic_launcher_background.xml').read_text())[1].lower()
            output = 'resource 0x7f050038 com.mycalendar.sync:color/ic_launcher_background: t=0x1d d=0xff' + color + '\n'
            for density in ['mdpi','hdpi','xhdpi','xxhdpi','xxxhdpi','anydpi-v26']:
                output += 'config ' + density + ':\n'
                for name, ident in [('ic_launcher','0x7f0c0000'),('ic_launcher_foreground','0x7f0c0001'),('ic_launcher_round','0x7f0c0002')]:
                    if density == 'anydpi-v26' and name == 'ic_launcher_foreground': continue
                    suffix = '.xml' if density == 'anydpi-v26' else '.png'
                    output += 'resource ' + ident + ' com.mycalendar.sync:mipmap/' + name + ': t=0x03\n  (string8) "res/mipmap-' + density + '/' + name + suffix + '"\n'
        elif args[0] == str(self.aapt) and 'xmltree' in args:
            if args[-1] == 'AndroidManifest.xml':
                output = 'A: android:icon(0x01010002)=@0x7f0c0000\nA: android:roundIcon(0x0101052c)=@0x7f0c0002'
            else:
                output = 'E: adaptive-icon\n  E: background\n    A: android:drawable(0x01010199)=@0x7f050038\n  E: foreground\n    A: android:drawable(0x01010199)=@0x7f0c0001'
        elif args[0] == str(self.aapt):
            output = "package: name='com.mycalendar.sync' versionCode='%s' versionName='%s'\n" % (gate.version_code(self.apk_version), self.apk_version)
            output += ''.join("application-label%s:'%s'\n" % ('-' + locale if locale else '', label) for locale, label in self.apk_labels.items())
        else:
            request = json.loads(kwargs['input'])
            self.asar_requests.append(request['files'])
            files = {}
            for name in request['files']:
                if name in self.asar_omitted:
                    continue
                if name in self.asar_overrides:
                    files[name] = self.asar_overrides[name]
                elif name in RETIRED_TEST_RESOURCES:
                    files[name] = None
                else:
                    files[name] = gate.digest_file(self.root / 'Suishi.app/Contents/Resources/app' / name)
            package = json.loads((self.root / 'package.json').read_text())
            package['version'] = self.asar_version
            output = json.dumps({'version': self.asar_version, 'files': files, 'package': package,
                                 'inventory': sorted(list(self.windows_manifest['sourceFiles']) + ['package.json'])})
        return subprocess.CompletedProcess(args, 0, stdout=output, stderr='')

    @staticmethod
    def mobile_path(name):
        return 'js/' + name if name.startswith('shared/') else name

    def assert_retired_check(self, result, name, absent):
        checks = {item['check']: item for item in result['checks']}
        self.assertIn(name, checks)
        self.assertIs(checks[name]['expected'], True)
        self.assertIs(checks[name]['actual'], absent)
        self.assertIs(checks[name]['ok'], absent)
        if not absent:
            self.assertFalse(result['ok'])
            self.assertIn(name, result['failedChecks'])

    def test_consistent_three_platforms_pass_without_writes(self):
        before = {str(p.relative_to(self.root)): gate.digest_file(p) for p in self.root.rglob('*') if p.is_file()}
        result, _ = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        self.assertEqual(before, {str(p.relative_to(self.root)): gate.digest_file(p) for p in self.root.rglob('*') if p.is_file()})
        for name in ('我的日历.exe', '我的日历-安卓版.apk', 'Windows同步更新.zip'):
            self.assertFalse((self.root / name).exists())

    def test_old_versions_fail_even_when_report_claims_current(self):
        self.apk_version = self.asar_version = '2.1.1'
        self.write('Suishi.app/Contents/Resources/app/package.json', '{"version":"2.1.1"}')
        result, _ = gate.verify(self.options)
        for name in ['mac.package.version', 'android.apk.versionName', 'android.apk.versionCode', 'windows.package.version']:
            self.assertIn(name, result['failedChecks'])

    def test_retired_aliases_are_not_release_inputs_or_modified(self):
        self.write('Windows同步更新.zip', b'old resource-only patch')
        self.write('我的日历.exe', b'old launcher')
        self.write('我的日历-安卓版.apk', b'old Android alias')
        result, inputs = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        for name, content in [('Windows同步更新.zip', b'old resource-only patch'),
                              ('我的日历.exe', b'old launcher'), ('我的日历-安卓版.apk', b'old Android alias')]:
            self.assertNotIn(self.root / name, inputs)
            self.assertEqual((self.root / name).read_bytes(), content)

    def test_new_names_are_verified_on_every_platform(self):
        result, _ = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        checks = {item['check']: item for item in result['checks']}
        for folder, name in [('en.lproj', 'Suishi'), ('zh_CN.lproj', '岁时'), ('zh_TW.lproj', '岁时'), ('zh-Hans.lproj', '岁时')]:
            for key in ('CFBundleDisplayName', 'CFBundleName'):
                self.assertEqual(checks['mac.localized_name.' + folder + '.' + key]['actual'], name)
        self.assertEqual(checks['mac.name.CFBundleExecutable']['actual'], 'Suishi')
        self.assertEqual(checks['mac.helpers']['actual'], ['Suishi Helper', 'Suishi Helper (GPU)', 'Suishi Helper (Plugin)', 'Suishi Helper (Renderer)'])
        self.assertEqual(checks['windows.exe.name.FileDescription']['actual'], '岁时 Suishi')
        self.assertEqual(checks['windows.exe.name.ProductName']['actual'], 'Suishi')
        self.assertEqual(checks['windows.exe.name.OriginalFilename']['actual'], 'Suishi.exe')
        self.assertEqual((checks['android.apk.label']['actual'], checks['android.apk.label.en']['actual']), ('岁时', 'Suishi'))
        self.assertNotIn('labels', result['artifacts']['android'])

    def test_previous_name_files_beside_the_release_neither_block_nor_change(self):
        # 改名前的安装包、正在使用的 Chronicle.app 和根目录 Chronicle.exe 都不是发布输入，在清理前存在也不影响核验。
        legacy = {'Chronicle.exe': b'MZold-chronicle-runtime', 'Chronicle.app/Contents/MacOS/Chronicle': b'running old app',
                  'Chronicle-Android-2.1.0.apk': b'old apk', 'Chronicle-Windows-2.1.0-x64.zip': b'old zip',
                  'Chronicle-Android-' + self.version + '.apk': b'old-name current apk'}
        for name, data in legacy.items():
            self.write(name, data)
        result, inputs = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        for name, data in legacy.items():
            self.assertNotIn(self.root / name, inputs)
            self.assertEqual((self.root / name).read_bytes(), data)

    def test_previous_names_inside_current_artifacts_fail(self):
        # Windows：只换了图标、仍是 Electron 名称的程序，以及旧的 ZIP 顶层目录。
        self.windows_payload['Suishi.exe'] = self.icon_exe
        del self.windows_manifest['runtime']['versionPatch']
        self.write_windows()
        result, _ = gate.verify(self.options)
        for name in ('windows.exe.name.ProductName', 'windows.exe.name.FileDescription', 'windows.runtime.version_patch', 'windows.runtime.payload.Suishi.exe'):
            self.assertIn(name, result['failedChecks'])
        self.windows_folder = 'Chronicle/'
        self.write_windows()
        result, _ = gate.verify(self.options)
        self.assertFalse(result['ok'])
        self.assertIn('windows.full_distribution.readable', result['failedChecks'])
        # Mac：Info.plist 仍是旧名称、没有本地化显示名，子程序也是旧名称。
        self.write('Suishi.app/Contents/Info.plist', plistlib.dumps({**self.mac_plist, 'CFBundleName': 'Chronicle', 'LSHasLocalizedDisplayName': False}))
        self.write('Suishi.app/Contents/Resources/zh-Hans.lproj/InfoPlist.strings', '"NSCameraUsageDescription" = "允许 Chronicle 保存照片";\n')
        helper = self.root / 'Suishi.app/Contents/Frameworks/Suishi Helper.app'
        helper.rename(helper.with_name('Chronicle Helper.app'))
        result, _ = gate.verify(self.options)
        for name in ('mac.name.CFBundleName', 'mac.name.LSHasLocalizedDisplayName', 'mac.name.legacy_absent',
                     'mac.localized_name.zh-Hans.lproj.CFBundleDisplayName', 'mac.localized.zh-Hans.lproj.legacy_absent',
                     'mac.localized_permission.zh-Hans.lproj.NSMicrophoneUsageDescription', 'mac.helpers', 'mac.helper.Suishi Helper.executable'):
            self.assertIn(name, result['failedChecks'])
        # Android：启动器名称仍是旧名称。
        self.apk_labels = {'': 'Chronicle', 'en': 'Chronicle'}
        result, _ = gate.verify(self.options)
        for name in ('android.apk.label', 'android.apk.label.en', 'android.apk.label.legacy_absent'):
            self.assertIn(name, result['failedChecks'])

    def test_old_name_installers_are_not_read_as_current_artifacts(self):
        current = self.root / ('Chronicle-Windows-' + self.version + '-x64.zip')
        self.windows_zip.rename(current)
        self.apk.rename(self.root / ('Chronicle-Android-' + self.version + '.apk'))
        result, _ = gate.verify(self.options)
        self.assertIn('windows.full_distribution.present', result['failedChecks'])
        self.assertIn('android.current_named_apk.present', result['failedChecks'])

    def test_default_mobile_credentials_cannot_be_packaged(self):
        self.write('mobile/www/js/app.js', "const DEFAULT_CONFIG = {enabled: true, username: 'fixture-account', password: 'fixture-secret'};")
        result, _ = gate.verify(self.options)
        self.assertIn('android.default_username_empty', result['failedChecks'])
        self.assertIn('android.default_password_empty', result['failedChecks'])

    def test_root_shared_mismatch_cannot_hide_behind_matching_apk_and_www(self):
        self.write('shared/sync-model.js', 'new source after build')
        result, _ = gate.verify(self.options)
        for name in ['mac.asset.shared/sync-model.js', 'android.shared.sync-model.js', 'windows.asset.shared/sync-model.js']:
            self.assertIn(name, result['failedChecks'])

    def test_missing_metadata_reader_or_changed_apk_fails_closed(self):
        self.options.aapt = self.root / 'missing-tool'
        self.apk.write_bytes(b'invalid changed APK')
        result, _ = gate.verify(self.options)
        self.assertIn('android.apk_metadata_readable', result['failedChecks'])
        self.assertIn('android.apk_matches_build_report', result['failedChecks'])
        self.assertIn('android.apk.readable', result['failedChecks'])

    def test_stale_web_asset_and_report_digest_are_independently_checked(self):
        self.write('mobile/www/index.html', 'changed after packaging')
        result, _ = gate.verify(self.options)
        self.assertIn('android.apk.asset.index.html', result['failedChecks'])
        self.assertIn('android.build_report.asset.index.html', result['failedChecks'])

    def test_asset_only_windows_archive_cannot_pass_as_distribution(self):
        self.windows_zip.unlink()
        result, _ = gate.verify(self.options)
        self.assertFalse(result['ok'])
        self.assertIn('windows.full_distribution.present', result['failedChecks'])

    def test_windows_runtime_drift_fails_even_with_self_consistent_manifest(self):
        self.windows_payload['Suishi.exe'] = b'MZstale-electron'
        self.write_windows()
        result, _ = gate.verify(self.options)
        self.assertIn('windows.runtime.payload.Suishi.exe', result['failedChecks'])

    def test_changed_packaged_android_icon_is_rejected(self):
        with zipfile.ZipFile(self.apk) as archive:
            entries = {name: archive.read(name) for name in archive.namelist()}
        entries['res/mipmap-mdpi/ic_launcher.png'] = (self.root / 'mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher_round.png').read_bytes()
        with zipfile.ZipFile(self.apk, 'w') as archive:
            for name, data in entries.items(): archive.writestr(name, data)
        result, _ = gate.verify(self.options)
        self.assertIn('android.launcher_icons.current', result['failedChecks'])

    def test_windows_code_change_cannot_hide_behind_icon_patch_manifest(self):
        data = bytearray(self.windows_payload['Suishi.exe'])
        data[100] ^= 1
        self.windows_payload['Suishi.exe'] = bytes(data)
        self.windows_manifest['runtime']['iconPatch']['resultSha256'] = gate.digest_bytes(data)
        self.windows_manifest['runtime']['versionPatch']['resultSha256'] = gate.digest_bytes(data)
        self.write_windows()
        result, _ = gate.verify(self.options)
        self.assertIn('windows.runtime.payload.Suishi.exe', result['failedChecks'])
        self.assertIn('windows.runtime.icon_patch', result['failedChecks'])
        self.assertIn('windows.runtime.version_patch', result['failedChecks'])

    def test_old_mac_icon_and_stale_generated_source_are_rejected(self):
        self.write('Suishi.app/Contents/Resources/calendar.icns', b'old icon')
        self.write('assets/branding/chronicle.svg', '<svg>changed</svg>')
        result, _ = gate.verify(self.options)
        self.assertIn('mac.icon.current', result['failedChecks'])
        self.assertIn('icons.generated.current', result['failedChecks'])

    def test_mac_cdhash_signature_is_rejected(self):
        # 临时签名若退回 cdhash 指定要求，每次升级都会让“辅助功能”授权失效。
        report = self.root / '.mac-build/latest-mac-build.json'
        data = json.loads(report.read_text(encoding='utf-8'))
        data['designatedRequirements'] = {'app': 'designated => cdhash H"00"', 'usageHelper': 'designated => cdhash H"01"'}
        report.write_text(json.dumps(data), encoding='utf-8')
        result, _ = gate.verify(self.options)
        self.assertIn('mac.signature.designated_requirements', result['failedChecks'])
        del data['designatedRequirements']
        report.write_text(json.dumps(data), encoding='utf-8')
        result, _ = gate.verify(self.options)
        self.assertIn('mac.signature.designated_requirements', result['failedChecks'])

    def test_windows_user_data_is_rejected_even_if_manifest_lists_it(self):
        self.windows_payload['calendar_storage.json'] = b'{"synthetic":true}'
        self.write_windows()
        result, _ = gate.verify(self.options)
        self.assertIn('windows.zip.no_private_data', result['failedChecks'])

    def test_windows_local_runtime_must_be_current(self):
        self.write('Suishi.exe', b'MZold-runtime')
        result, _ = gate.verify(self.options)
        self.assertIn('windows.local.Suishi.exe', result['failedChecks'])
        self.options.check_windows_local = False
        result, _ = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        self.assertFalse(result['artifacts']['windows']['localRuntimeVerified'])

    def test_changed_android_native_code_requires_real_rebuild(self):
        self.write('mobile/android/app/src/main/java/Native.java', 'new native source')
        result, _ = gate.verify(self.options)
        self.assertIn('android.native_source.mobile/android/app/src/main/java/Native.java', result['failedChecks'])

    def test_changed_windows_native_code_requires_real_rebuild(self):
        self.write('native/usage-capture-windows.cpp', 'new native source')
        result, _ = gate.verify(self.options)
        self.assertIn('windows.usage_helper.source.usage-capture-windows.cpp', result['failedChecks'])

    def test_report_cannot_overwrite_build_report(self):
        before = self.report.read_bytes()
        with patch.object(gate.sys, 'argv', ['verify-release.py', '--root', str(self.root), '--node', 'mock-node', '--aapt', str(self.aapt), '--report', str(self.report)]), contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(gate.main(), 1)
        self.assertEqual(self.report.read_bytes(), before)
        self.assertEqual(json.loads(output.getvalue())['error'], 'UNSAFE_REPORT_PATH')

    def test_test_sources_are_not_release_inputs(self):
        for name in ['shared/secret.test.js', 'shared/secret.spec.cjs', 'shared/secret.spec.js', 'scripts/test-secret.js']:
            self.write(name, 'SYNTHETIC_TEST_TOKEN_NOT_FOR_PACKAGE')
        result, _ = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        self.assertFalse(any('secret' in item['check'] for item in result['checks']))

    def test_hidden_test_script_in_mac_package_is_rejected(self):
        self.write('Suishi.app/Contents/Resources/app/shared/.hidden.test.js', 'SYNTHETIC_TEST_TOKEN_NOT_FOR_PACKAGE')
        result, _ = gate.verify(self.options)
        self.assertIn('mac.no_test_resources', result['failedChecks'])

    def test_nested_test_entry_in_mac_package_is_rejected(self):
        self.write('Suishi.app/Contents/Resources/app/vendor/__tests__/entry.js', 'SYNTHETIC_TEST_TOKEN_NOT_FOR_PACKAGE')
        result, _ = gate.verify(self.options)
        self.assertIn('mac.no_test_resources', result['failedChecks'])

    def test_extra_test_script_in_apk_is_rejected_without_www_expectation(self):
        with zipfile.ZipFile(self.apk, 'a') as archive:
            archive.writestr('assets/public/vendor/test-entry.js', 'SYNTHETIC_TEST_TOKEN_NOT_FOR_PACKAGE')
        report = json.loads(self.report.read_text()); report['apk_sha256'] = gate.digest_file(self.apk)
        self.report.write_text(json.dumps(report))
        result, _ = gate.verify(self.options)
        self.assertIn('android.apk.no_test_resources', result['failedChecks'])

    def test_retired_resources_absent_on_every_platform_pass(self):
        self.assertEqual(tuple(gate.RETIRED_RESOURCES), RETIRED_TEST_RESOURCES)
        result, _ = gate.verify(self.options)
        self.assertTrue(result['ok'], result['failedChecks'])
        for name in RETIRED_TEST_RESOURCES:
            for platform in ('source', 'mac', 'windows'):
                self.assert_retired_check(result, platform + '.retired_absent.' + name, True)
            for platform in ('android.www', 'android.apk'):
                self.assert_retired_check(result, platform + '.retired_absent.' + self.mobile_path(name), True)
        self.assertTrue(self.asar_requests)
        for requested in self.asar_requests:
            self.assertTrue(set(RETIRED_TEST_RESOURCES).issubset(requested))

    def test_retired_source_resource_cannot_pass(self):
        for name in RETIRED_TEST_RESOURCES:
            with self.subTest(resource=name):
                file = self.write(name, b'synthetic-retired-source')
                try:
                    result, _ = gate.verify(self.options)
                    self.assert_retired_check(result, 'source.retired_absent.' + name, False)
                finally:
                    file.unlink()

    def test_retired_mac_resource_cannot_pass(self):
        for name in RETIRED_TEST_RESOURCES:
            with self.subTest(resource=name):
                file = self.write('Suishi.app/Contents/Resources/app/' + name, b'synthetic-retired-mac')
                try:
                    result, _ = gate.verify(self.options)
                    self.assert_retired_check(result, 'mac.retired_absent.' + name, False)
                    self.assert_retired_check(result, 'windows.retired_absent.' + name, True)
                finally:
                    file.unlink()

    def test_retired_android_www_resource_cannot_pass(self):
        for name in RETIRED_TEST_RESOURCES:
            mapped = self.mobile_path(name)
            with self.subTest(resource=mapped):
                file = self.write('mobile/www/' + mapped, b'synthetic-retired-www')
                try:
                    result, _ = gate.verify(self.options)
                    self.assert_retired_check(result, 'android.www.retired_absent.' + mapped, False)
                    self.assert_retired_check(result, 'android.apk.retired_absent.' + mapped, True)
                finally:
                    file.unlink()

    def test_retired_apk_resource_fails_even_with_updated_package_hash(self):
        original_apk, original_report = self.apk.read_bytes(), self.report.read_bytes()
        for name in RETIRED_TEST_RESOURCES:
            mapped = self.mobile_path(name)
            with self.subTest(resource=mapped):
                try:
                    with zipfile.ZipFile(self.apk, 'a') as archive:
                        archive.writestr('assets/public/' + mapped, b'synthetic-retired-apk')
                    report = json.loads(original_report)
                    report['apk_sha256'] = gate.digest_file(self.apk)
                    self.report.write_text(json.dumps(report), encoding='utf-8')
                    result, _ = gate.verify(self.options)
                    self.assertNotIn('android.apk_matches_build_report', result['failedChecks'])
                    self.assert_retired_check(result, 'android.apk.retired_absent.' + mapped, False)
                    self.assert_retired_check(result, 'android.www.retired_absent.' + mapped, True)
                finally:
                    self.apk.write_bytes(original_apk)
                    self.report.write_bytes(original_report)

    def test_retired_windows_resource_cannot_pass(self):
        for name in RETIRED_TEST_RESOURCES:
            with self.subTest(resource=name):
                self.asar_overrides[name] = gate.digest_bytes(b'synthetic-retired-asar')
                try:
                    result, _ = gate.verify(self.options)
                    self.assert_retired_check(result, 'windows.retired_absent.' + name, False)
                    self.assert_retired_check(result, 'mac.retired_absent.' + name, True)
                finally:
                    del self.asar_overrides[name]

    def test_windows_reader_must_explicitly_report_every_retired_key(self):
        for name in RETIRED_TEST_RESOURCES:
            with self.subTest(missing_key=name):
                self.asar_omitted.add(name)
                try:
                    result, _ = gate.verify(self.options)
                    self.assertIn(name, self.asar_requests[-1])
                    self.assert_retired_check(result, 'windows.retired_absent.' + name, False)
                    self.assertNotIn('windows.asar_readable', result['failedChecks'])
                finally:
                    self.asar_omitted.remove(name)

    def test_broken_symlink_is_not_retired_resource_absence(self):
        name = RETIRED_TEST_RESOURCES[1]
        paths = (
            ('source', name, name),
            ('mac', 'Suishi.app/Contents/Resources/app/' + name, name),
            ('android.www', 'mobile/www/' + self.mobile_path(name), self.mobile_path(name)),
        )
        for platform, path, checked_name in paths:
            with self.subTest(platform=platform):
                file = self.root / path
                file.parent.mkdir(parents=True, exist_ok=True)
                try:
                    file.symlink_to('missing-synthetic-retired-target')
                except OSError as error:
                    self.skipTest('Symlinks unavailable: ' + str(error))
                try:
                    self.assertFalse(file.exists())
                    result, _ = gate.verify(self.options)
                    self.assert_retired_check(result, platform + '.retired_absent.' + checked_name, False)
                finally:
                    file.unlink()


if __name__ == '__main__':
    unittest.main()
