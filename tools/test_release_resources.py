"""Filename-only synthetic packaging checks; never read real test contents."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


rules = load('release_resources', 'release_resources.py')
builder = load('mac_builder', 'build-mac.py')


class OfficialNameTests(unittest.TestCase):
    def test_artifact_names_follow_the_rename(self):
        # 依用户决定（2026-11-23）：中文“岁时”，英文与文件名 Suishi；Chronicle 只用于识别旧文件。
        self.assertEqual((rules.PRODUCT_NAME, rules.LEGACY_PRODUCT_NAME), ('Suishi', 'Chronicle'))
        self.assertEqual(rules.DISPLAY_NAMES, {'zh': '岁时', 'en': 'Suishi'})
        self.assertEqual([rules.mac_app(), rules.windows_exe(), rules.android_apk('2.50.0'), rules.windows_zip('2.50.0'),
                          rules.mac_zip('2.50.0', 'arm64'), rules.windows_exe(rules.LEGACY_PRODUCT_NAME)],
                         ['Suishi.app', 'Suishi.exe', 'Suishi-Android-2.50.0.apk', 'Suishi-Windows-2.50.0-x64.zip',
                          'Suishi-macOS-2.50.0-arm64.zip', 'Chronicle.exe'])
        self.assertEqual(builder.APP_NAME, 'Suishi')

    def test_mac_localized_names_and_permission_text(self):
        self.assertEqual([folder for folder, _ in rules.MAC_LOCALIZATIONS], ['en.lproj', 'zh_CN.lproj', 'zh_TW.lproj', 'zh-Hans.lproj'])
        chinese, english = builder.localized_info_strings('zh'), builder.localized_info_strings('en')
        self.assertIn('"CFBundleDisplayName" = "岁时";', chinese)
        self.assertIn('"CFBundleName" = "岁时";', chinese)
        self.assertIn('"CFBundleDisplayName" = "Suishi";', english)
        self.assertIn('"NSMicrophoneUsageDescription" = "允许岁时为日记录制语音', chinese)
        self.assertIn('Allow Suishi to', english)
        for text in (chinese, english, *builder.PERMISSION_TEXT['en'].values()):
            self.assertNotIn('Chronicle', text)

    def test_customized_bundle_keeps_ascii_names_and_bundle_id(self):
        import plistlib
        with tempfile.TemporaryDirectory(prefix='chronicle-mac-names-') as temp:
            app = Path(temp) / 'Suishi.app'
            contents = app / 'Contents'
            (contents / 'MacOS').mkdir(parents=True)
            (contents / 'MacOS/Electron').write_bytes(b'synthetic')
            (contents / 'Resources').mkdir()
            (contents / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleName': 'Electron'}))
            helper = contents / 'Frameworks/Electron Helper (Renderer).app/Contents'
            (helper / 'MacOS').mkdir(parents=True)
            (helper / 'MacOS/Electron Helper (Renderer)').write_bytes(b'synthetic')
            (helper / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleName': 'Electron Helper (Renderer)'}))
            builder.customize_bundles(app, '2.50.0')
            info = plistlib.loads((contents / 'Info.plist').read_bytes())
            self.assertEqual({key: info[key] for key in ('CFBundleName', 'CFBundleDisplayName', 'CFBundleExecutable', 'CFBundleIdentifier', 'LSHasLocalizedDisplayName')},
                             {'CFBundleName': 'Suishi', 'CFBundleDisplayName': 'Suishi', 'CFBundleExecutable': 'Suishi',
                              'CFBundleIdentifier': 'com.calendar.desktop.mac', 'LSHasLocalizedDisplayName': True})
            self.assertTrue((contents / 'MacOS/Suishi').is_file())
            renamed = contents / 'Frameworks/Suishi Helper (Renderer).app/Contents'
            self.assertTrue((renamed / 'MacOS/Suishi Helper (Renderer)').is_file())
            self.assertEqual(plistlib.loads((renamed / 'Info.plist').read_bytes())['CFBundleIdentifier'], 'com.calendar.desktop.mac.helper.renderer')
            self.assertIn('"CFBundleDisplayName" = "岁时";', (contents / 'Resources/zh-Hans.lproj/InfoPlist.strings').read_text(encoding='utf-8'))


class ResourceTests(unittest.TestCase):
    def test_names_are_excluded_without_filtering_runtime_libraries(self):
        for path in ['shared/entry.test.js', 'shared/entry.spec.cjs', 'shared/entry.test.mjs',
                     'scripts/test-entry.js', 'vendor/tests/main.js', 'vendor/__mocks__/patch.js',
                     'vendor/__snapshots__/payload.json', 'shared/entry.test.js.map']:
            self.assertTrue(rules.is_test_resource(path), path)
        for path in ['shared/webdav-client.js', 'scripts/sync-desktop.js', 'vendor/testament.js',
                     'vendor/leaflet/leaflet.js', 'styles/themes/provenance.json']:
            self.assertFalse(rules.is_test_resource(path), path)

    def test_copy_resources_omits_all_synthetic_test_entries_and_hidden_files(self):
        with tempfile.TemporaryDirectory(prefix='chronicle-resource-filter-') as temp:
            root = Path(temp) / 'source'
            root.mkdir()
            def write(name, value='synthetic-runtime'):
                file = root / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(value)
            for name in ['main.js', 'index.html', 'icon.png', 'shared/runtime.js', 'scripts/ui.js',
                         'vendor/library.js', 'styles/ui.css', 'native/mac-desktop.node', 'native/usage-capture']:
                write(name)
            write('package.json', json.dumps({'name': 'synthetic', 'main': 'main.js', 'version': '1.0.0'}))
            excluded = ['shared/entry.test.js', 'shared/entry.spec.cjs', 'shared/entry.test.mjs',
                        'scripts/test-entry.js', 'vendor/tests/main.js', 'vendor/__mocks__/patch.js',
                        'shared/.not-release.js']
            for name in excluded:
                write(name, 'SYNTHETIC_TEST_TOKEN_NOT_FOR_PACKAGE')
            app = Path(temp) / 'Synthetic.app'
            (app / 'Contents/Resources').mkdir(parents=True)
            with patch.object(builder, 'ROOT', root):
                self.assertEqual(builder.copy_resources(app), '1.0.0')
            output = app / 'Contents/Resources/app'
            names = [file.relative_to(output).as_posix() for file in output.rglob('*') if file.is_file()]
            self.assertTrue((output / 'shared/runtime.js').is_file())
            for name in excluded:
                self.assertNotIn(name, names)
            self.assertFalse(any(rules.is_test_resource(name) for name in names))
            self.assertFalse(any('SYNTHETIC_TEST_TOKEN_NOT_FOR_PACKAGE' in file.read_text()
                                 for file in output.rglob('*') if file.is_file()))
