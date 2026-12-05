#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import zipfile
import json

spec = importlib.util.spec_from_file_location('builder', Path(__file__).with_name('build-windows.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
refresh_spec = importlib.util.spec_from_file_location('refresh', Path(__file__).with_name('refresh-windows-runtime.py'))
refresh = importlib.util.module_from_spec(refresh_spec)
refresh_spec.loader.exec_module(refresh)


class PackagingTests(unittest.TestCase):
    def fixture(self, root):
        for name in builder.RESOURCE_FILES:
            (root / name).write_text('application')
        for name in builder.RESOURCE_DIRS:
            (root / name).mkdir()
        (root / 'shared/good.js').write_text('module.exports={};')

    def test_whitelist_never_walks_private_root_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            (root / 'calendar_storage.json').write_text('PRIVATE')
            (root / 'sync-config.json').write_text('SECRET')
            (root / 'media').mkdir()
            (root / 'media/private.jpg').write_text('PRIVATE')
            (root / 'shared/sync-engine.test.js').write_text('secret test fixture')
            self.assertEqual(builder.source_inventory(root), ['icon.png', 'index.html', 'main.js', 'shared/good.js'])

    def test_unapproved_json_in_code_directory_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            (root / 'shared/sync-config.json').write_text('SECRET')
            with self.assertRaisesRegex(RuntimeError, '白名单'):
                builder.source_inventory(root)

    def test_symlink_to_private_data_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            (root / 'secret.js').write_text('PRIVATE')
            (root / 'shared/link.js').symlink_to(root / 'secret.js')
            with self.assertRaisesRegex(RuntimeError, '符号链接'):
                builder.source_inventory(root)

    def test_safe_runtime_extraction_renames_only_executable(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = root / 'runtime.zip'
            with zipfile.ZipFile(archive, 'w') as file:
                file.writestr('electron.exe', b'MZruntime')
                file.writestr('resources/default_app.asar', b'default')
                file.writestr('locales/zh-CN.pak', b'locale')
            output = root / 'output'
            output.mkdir()
            mapping = builder.extract_runtime(archive, output)
            self.assertEqual(mapping, {'Suishi.exe': 'electron.exe', 'locales/zh-CN.pak': 'locales/zh-CN.pak'})
            self.assertEqual((output / 'Suishi.exe').read_bytes(), b'MZruntime')
            self.assertFalse((output / 'Chronicle.exe').exists())
            self.assertFalse((output / 'resources/default_app.asar').exists())

    def test_archive_traversal_duplicate_and_windows_drive_rejected(self):
        for names in (['../private.json'], ['C:/private.json'], ['bad\\name'], ['electron.exe', 'ELECTRON.EXE']):
            with self.subTest(names=names), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                archive = root / 'runtime.zip'
                with zipfile.ZipFile(archive, 'w') as file:
                    for name in names:
                        file.writestr(name, b'bytes')
                with self.assertRaises((RuntimeError, ValueError)):
                    builder.extract_runtime(archive, root / 'out')

    def test_real_source_inventory_contains_current_modules_only(self):
        files = builder.source_inventory()
        for name in ('shared/memo-view.js', 'shared/app-theme.js', 'shared/usage-model.js', 'vendor/sqljs/sql-wasm.wasm'):
            self.assertIn(name, files)
        self.assertFalse(any(name.endswith('.test.js') or name.endswith('sync-config.json') for name in files))


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.dist, self.destination = self.root / 'distribution', self.root / 'working'
        self.dist.mkdir()
        self.destination.mkdir()
        (self.root / 'package.json').write_text('{"version":"2.11.0"}')
        (self.root / '.windows-build').mkdir()
        archive = self.root / '.windows-build/runtime.zip'
        with zipfile.ZipFile(archive, 'w') as file:
            file.writestr('electron.exe', b'new runtime')
        payload = {'Suishi.exe': b'MZnew runtime', 'resources/app.asar': b'new app',
                   'resources/native/usage-capture-windows.exe': b'new helper'}
        hashes = {}
        for name, data in payload.items():
            file = self.dist / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
            hashes[name] = builder.sha256(file)
        self.manifest = {'schemaVersion': 1, 'appVersion': '2.11.0', 'platform': 'win32', 'architecture': 'x64',
                         'runtime': {'version': '44.4.5', 'sha256': builder.sha256(archive), 'archive': archive.name,
                                     'fileMap': {'Suishi.exe': 'electron.exe'}}, 'files': hashes}
        self.write_manifest()
        # 改名前的主程序 Chronicle.exe 与更早的别名、数据和其他文件放在一起。
        (self.destination / 'Chronicle.exe').write_bytes(b'MZold runtime')
        (self.destination / '我的日历.exe').write_bytes(b'legacy launcher')
        (self.destination / 'resources').mkdir()
        (self.destination / 'resources/app.asar').write_bytes(b'old app')
        (self.destination / 'calendar_storage.json').write_bytes(b'private calendar sentinel')
        (self.destination / 'chronicle.db').write_bytes(b'private database sentinel')
        (self.destination / 'sync-config.json').write_bytes(b'private settings sentinel')
        (self.destination / 'Chronicle.app/Contents/MacOS').mkdir(parents=True)
        (self.destination / 'Chronicle.app/Contents/MacOS/Chronicle').write_bytes(b'running mac app sentinel')
        self.before = {path.relative_to(self.destination).as_posix() for path in self.destination.rglob('*') if path.is_file()}
        # 测试绝不调用真实的系统废纸篓：换成移到临时目录的替身。
        self.trash = self.root / 'synthetic-trash'
        self.trash.mkdir()
        self.trashed = []
        def fake_trash(paths):
            for item in map(Path, paths):
                item.rename(self.trash / item.name)
                self.trashed.append(item.name)
        self.trash_mock = mock.MagicMock(side_effect=fake_trash)
        self.real_move_to_trash = refresh.move_to_trash
        for patch in (mock.patch.object(refresh, 'ROOT', self.root),
                      mock.patch.object(refresh, 'move_to_trash', self.trash_mock),
                      mock.patch.object(refresh.builder, 'runtime_version', lambda: '44.4.5'),
                      mock.patch.object(refresh.builder, 'OFFICIAL_SHA256', {'44.4.5': {'x64': builder.sha256(archive)}})):
            patch.start()
            self.addCleanup(patch.stop)

    def files(self):
        return {path.relative_to(self.destination).as_posix() for path in self.destination.rglob('*') if path.is_file()}

    def write_manifest(self):
        (self.dist / 'release-manifest.json').write_text(json.dumps(self.manifest))

    def test_refresh_backs_up_programs_preserves_private_data_and_leaves_retired_alias_alone(self):
        result = refresh.refresh(self.dist, self.destination)
        self.assertEqual((self.destination / 'Suishi.exe').read_bytes(), b'MZnew runtime')
        self.assertEqual((self.destination / '我的日历.exe').read_bytes(), b'legacy launcher')
        self.assertEqual((self.destination / 'calendar_storage.json').read_bytes(), b'private calendar sentinel')
        self.assertEqual((self.destination / 'sync-config.json').read_bytes(), b'private settings sentinel')
        self.assertEqual((Path(result['backupDirectory']) / 'resources/app.asar').read_bytes(), b'old app')
        self.assertNotIn('calendar_storage.json', result['programFiles'])
        self.assertNotIn('我的日历.exe', result['programFiles'])
        self.assertNotIn('Chronicle.exe', result['programFiles'])

    def test_verified_refresh_moves_only_the_old_named_program_to_trash(self):
        result = refresh.refresh(self.dist, self.destination)
        # 新程序就位并校验后，只有 Chronicle.exe 进了废纸篓（可恢复）；其余文件一个不少。
        self.assertEqual(self.trashed, ['Chronicle.exe'])
        self.assertEqual((self.trash / 'Chronicle.exe').read_bytes(), b'MZold runtime')
        self.assertEqual(result['legacyPrograms']['movedToTrash'], ['Chronicle.exe'])
        self.assertEqual(result['legacyPrograms']['sha256'], {'Chronicle.exe': builder.sha256(self.trash / 'Chronicle.exe')})
        self.assertEqual(self.files(), (self.before - {'Chronicle.exe'}) | {'Suishi.exe', 'resources/native/usage-capture-windows.exe'})
        self.assertEqual((self.destination / 'Chronicle.app/Contents/MacOS/Chronicle').read_bytes(), b'running mac app sentinel')
        self.assertEqual((self.destination / 'chronicle.db').read_bytes(), b'private database sentinel')
        report = json.loads((self.root / '.windows-build/local-runtime-verification.json').read_text())
        self.assertEqual(report['legacyPrograms']['movedToTrash'], ['Chronicle.exe'])
        # 再刷新一次：已经没有旧程序，什么也不动。
        self.assertEqual(refresh.refresh(self.dist, self.destination)['legacyPrograms'], {'movedToTrash': []})
        self.assertEqual(self.trash_mock.call_count, 1)

    def test_old_named_program_stays_when_trash_fails_and_refresh_still_succeeds(self):
        self.trash_mock.side_effect = RuntimeError('synthetic trash failure')
        result = refresh.refresh(self.dist, self.destination)
        self.assertEqual((self.destination / 'Suishi.exe').read_bytes(), b'MZnew runtime')
        self.assertEqual((self.destination / 'Chronicle.exe').read_bytes(), b'MZold runtime')
        legacy = result['legacyPrograms']
        self.assertEqual((legacy['movedToTrash'], legacy['notMoved']), ([], ['Chronicle.exe']))
        self.assertIn('synthetic trash failure', legacy['error'])
        # 系统没有 trash 命令时报错，绝不退回永久删除。
        with mock.patch.object(refresh, 'TRASH', self.root / 'missing-trash'), self.assertRaisesRegex(RuntimeError, 'missing-trash'):
            self.real_move_to_trash([self.destination / 'Chronicle.exe'])
        self.assertTrue((self.destination / 'Chronicle.exe').is_file())

    def test_old_named_file_that_is_not_a_program_is_kept(self):
        (self.destination / 'Chronicle.exe').write_bytes(b'not a windows program')
        result = refresh.refresh(self.dist, self.destination)
        self.assertEqual(result['legacyPrograms']['kept'], ['Chronicle.exe'])
        self.assertEqual((self.destination / 'Chronicle.exe').read_bytes(), b'not a windows program')
        self.trash_mock.assert_not_called()
        (self.destination / 'Chronicle.exe').unlink()
        (self.destination / 'Chronicle.exe').symlink_to(self.destination / 'Suishi.exe')
        result = refresh.refresh(self.dist, self.destination)
        self.assertTrue((self.destination / 'Chronicle.exe').is_symlink())
        self.assertEqual(result['legacyPrograms']['kept'], ['Chronicle.exe'])
        self.trash_mock.assert_not_called()

    def test_refresh_does_not_create_retired_launcher(self):
        (self.destination / '我的日历.exe').unlink()
        refresh.refresh(self.dist, self.destination)
        self.assertFalse((self.destination / '我的日历.exe').exists())

    def test_failed_replace_rolls_back_previously_replaced_program(self):
        replace = refresh.os.replace
        def failing_replace(source, target):
            if Path(target).resolve() == (self.destination / 'resources/app.asar').resolve():
                raise OSError('simulated disk error')
            return replace(source, target)
        with mock.patch.object(refresh.os, 'replace', failing_replace):
            with self.assertRaisesRegex(OSError, 'simulated disk error'):
                refresh.refresh(self.dist, self.destination)
        # 刷新失败：新程序撤回，旧程序和数据原样保留，废纸篓一次都没碰。
        self.assertFalse((self.destination / 'Suishi.exe').exists())
        self.assertEqual((self.destination / 'Chronicle.exe').read_bytes(), b'MZold runtime')
        self.assertEqual((self.destination / 'resources/app.asar').read_bytes(), b'old app')
        self.assertEqual((self.destination / 'calendar_storage.json').read_bytes(), b'private calendar sentinel')
        self.trash_mock.assert_not_called()

    def test_unchanged_runtime_is_not_backed_up_again(self):
        first = refresh.refresh(self.dist, self.destination)
        self.assertTrue(first['backedUpFiles'])
        second = refresh.refresh(self.dist, self.destination)
        self.assertEqual(second['backedUpFiles'], {})
        self.assertEqual(second['changedProgramFiles'], [])
        self.assertEqual(list(Path(second['backupDirectory']).rglob('*')), [])
        self.assertTrue(second['previousFiles'])

    def test_manifest_cannot_turn_user_data_into_runtime_payload(self):
        self.manifest['runtime']['fileMap']['calendar_storage.json'] = 'electron.exe'
        self.write_manifest()
        with self.assertRaisesRegex(RuntimeError, '清单'):
            refresh.refresh(self.dist, self.destination)
        self.assertEqual((self.destination / 'calendar_storage.json').read_bytes(), b'private calendar sentinel')


class PublicArchiveTests(unittest.TestCase):
    def test_previous_same_version_build_is_backed_up_before_replacement(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            candidate, alias = root / 'candidate.zip', root / 'Suishi-Windows-2.11.0-x64.zip'
            candidate.write_bytes(b'new complete distribution fixture')
            alias.write_bytes(b'old asar-only distribution fixture')
            old_hash = builder.sha256(alias)
            result = builder.publish_archive(candidate, alias, root / 'backups')
            self.assertEqual(result['sha256'], builder.sha256(candidate))
            self.assertEqual(alias.read_bytes(), candidate.read_bytes())
            self.assertEqual((root / 'backups' / ('Suishi-Windows-2.11.0-x64-' + old_hash[:12] + '.zip')).read_bytes(), b'old asar-only distribution fixture')

    def test_failed_publication_keeps_old_file_and_verified_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            candidate, alias = root / 'complete.zip', root / 'Suishi-Windows-2.11.0-x64.zip'
            candidate.write_bytes(b'new full archive')
            alias.write_bytes(b'old public archive')
            with mock.patch.object(builder.os, 'replace', side_effect=OSError('simulated write failure')):
                with self.assertRaisesRegex(OSError, 'simulated write failure'):
                    builder.publish_archive(candidate, alias, root / 'backups')
            self.assertEqual(alias.read_bytes(), b'old public archive')
            self.assertEqual(len(list((root / 'backups').glob('*.zip'))), 1)
            self.assertEqual(list(root.glob('*.tmp-*')), [])

    def test_missing_packaging_dependency_is_reported_before_anything_is_downloaded(self):
        calls = []
        def electron_archive(*args):
            calls.append(args)
            raise AssertionError('缺依赖时不应开始下载运行时')
        with mock.patch.object(builder, 'node_executable', return_value=Path('/synthetic/node')), \
             mock.patch.object(builder.subprocess, 'run', return_value=mock.Mock(returncode=1)), \
             mock.patch.object(builder, 'runtime_version', return_value='44.4.5'), \
             mock.patch.object(builder, 'electron_archive', side_effect=electron_archive), \
             mock.patch('sys.argv', ['build-windows.py']):
            with self.assertRaisesRegex(RuntimeError, 'npm install'):
                builder.main()
        self.assertEqual(calls, [])
        with mock.patch.object(builder, 'node_executable', return_value=Path('/synthetic/node')), \
             mock.patch.object(builder.subprocess, 'run', return_value=mock.Mock(returncode=0)):
            builder.require_asar()

    def test_build_publishes_only_complete_versioned_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cache = root / '.windows-build'
            cache.mkdir()
            (root / 'package.json').write_text(json.dumps({'name': 'synthetic', 'version': '2.14.0', 'main': 'main.js'}))
            for name in (*builder.RESOURCE_FILES, builder.NATIVE_HELPER,
                         'native/usage-capture-windows.build.json', 'tools/windows-import-data.cjs',
                         'tools/windows-import-data.cmd', 'tools/windows-verify-install.cjs',
                         'tools/windows-verify-install.cmd', 'tools/windows-readme.txt'):
                file = root / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(b'synthetic input')
            runtime = cache / 'runtime.zip'
            with zipfile.ZipFile(runtime, 'w') as archive:
                archive.writestr('electron.exe', b'MZsynthetic-runtime')
            def asar(source, target, inventory, package):
                target.write_bytes(b'synthetic-asar')
            report = cache / 'build-verification.json'
            with mock.patch.object(builder, 'ROOT', root), mock.patch.object(builder, 'CACHE', cache), \
                 mock.patch.object(builder, 'runtime_version', return_value='44.4.5'), \
                 mock.patch.object(builder, 'electron_archive', return_value=(runtime, 'synthetic-source')), \
                 mock.patch.object(builder, 'source_inventory', return_value=list(builder.RESOURCE_FILES)), \
                 mock.patch.object(builder, 'create_asar', side_effect=asar), \
                 mock.patch.object(builder, 'require_asar') as dependency, \
                 mock.patch.object(builder, 'verify_pe'), mock.patch.object(builder, 'run'), \
                 mock.patch.object(builder.icons, 'verify_generated_icons'), \
                 mock.patch.object(builder.icons, 'patch_executable', return_value={'kind': 'synthetic-icon-test'}), \
                 mock.patch.object(builder.icons, 'patch_version_strings', return_value={'kind': 'synthetic-name-test'}) as names, \
                 mock.patch('sys.argv', ['build-windows.py', '--output-dir', str(root), '--report', str(report)]):
                builder.main()
            dependency.assert_called_once_with()
            self.assertTrue((root / 'Suishi-Windows-2.14.0-x64.zip').is_file())
            self.assertFalse((root / 'Chronicle-Windows-2.14.0-x64.zip').exists())
            self.assertFalse((root / 'Windows同步更新.zip').exists())
            self.assertFalse((root / '我的日历.exe').exists())
            with zipfile.ZipFile(root / 'Suishi-Windows-2.14.0-x64.zip') as archive:
                entries = archive.namelist()
            self.assertIn('Suishi/Suishi.exe', entries)
            self.assertTrue(all(name.startswith('Suishi/') for name in entries))
            self.assertFalse(any('Chronicle' in name for name in entries))
            self.assertEqual(Path(names.call_args.args[0]).name, 'Suishi.exe')
            self.assertEqual(names.call_args.args[1], {'FileDescription': '岁时 Suishi', 'ProductName': 'Suishi',
                                                       'InternalName': 'Suishi.exe', 'OriginalFilename': 'Suishi.exe'})
            published = json.loads(report.read_text())
            self.assertNotIn('legacyAlias', published)
            self.assertTrue(published['checks']['completeManifestVerified'])
            self.assertEqual(published['runtime']['versionPatch'], {'kind': 'synthetic-name-test'})

    def test_complete_zip_verification_rejects_missing_or_corrupt_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'app'
            source.mkdir()
            (source / 'Suishi.exe').write_bytes(b'synthetic runtime')
            manifest = {'files': builder.payload_files(source)}
            (source / 'release-manifest.json').write_text(json.dumps(manifest))
            good = root / 'good.zip'
            builder.make_zip(source, good)
            builder.verify_distribution_zip(good, manifest)
            with zipfile.ZipFile(good) as archive:
                self.assertEqual(sorted(archive.namelist()), ['Suishi/Suishi.exe', 'Suishi/release-manifest.json'])
            for filename, folder, contents in [('missing.zip', 'Suishi/', {}), ('corrupt.zip', 'Suishi/', {'Suishi/Suishi.exe': b'corrupt'}),
                                               ('old-folder.zip', 'Chronicle/', {'Chronicle/Suishi.exe': b'synthetic runtime'})]:
                bad = root / filename
                with zipfile.ZipFile(bad, 'w') as archive:
                    archive.writestr(folder + 'release-manifest.json', json.dumps(manifest))
                    for name, data in contents.items():
                        archive.writestr(name, data)
                with self.assertRaises((RuntimeError, KeyError)):
                    builder.verify_distribution_zip(bad, manifest)


if __name__ == '__main__':
    unittest.main()
