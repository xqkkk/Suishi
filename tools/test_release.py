"""Offline release-orchestration tests. All applications and documents are synthetic."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('release_pipeline', Path(__file__).with_name('release.py'))
pipeline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pipeline)


class UnifiedReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='chronicle-unified-release-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / 'releases').mkdir()
        self.latest = self.root / 'releases/latest.json'
        self.latest.write_text('{"version":"old-verified"}\n')
        self.previous = self.latest.read_bytes()
        self.logs = self.root / '.mac-build/logs'
        self.logs.mkdir(parents=True)
        version = '2.11.0'
        apk = self.root / ('Suishi-Android-' + version + '.apk')
        win = self.root / ('Suishi-Windows-' + version + '-x64.zip')
        apk.write_bytes(b'synthetic-apk')
        win.write_bytes(b'synthetic-full-win')
        self.report = {'ok': True, 'releaseVersion': version, 'checkCount': 999, 'sourceManifestSha256': 'source-current',
                       'artifacts': {'mac': {'architecture': 'arm64', 'runtimeVersion': '44.4.5'},
                                     'android': {'apkSha256': pipeline.gate.digest_file(apk), 'versionCode': 2011000},
                                     'windows': {'zipSha256': pipeline.gate.digest_file(win), 'runtime': {'version': '44.4.5'}, 'localRuntimeVerified': True}}}
        # 测试绝不调用真实的系统废纸篓：换成移到临时目录的替身。
        trash = tempfile.TemporaryDirectory(prefix='chronicle-synthetic-trash-')
        self.addCleanup(trash.cleanup)
        self.trash = Path(trash.name)
        self.real_move_to_trash = pipeline.move_to_trash
        self.trashed = []
        def fake_trash(paths):
            for path in map(Path, paths):
                path.rename(self.trash / ('%03d-%s' % (len(self.trashed), path.name)))
                self.trashed.append(path)
        mover = patch.object(pipeline, 'move_to_trash', side_effect=fake_trash)
        self.trash_mock = mover.start()
        self.addCleanup(mover.stop)

    # 本次发布 2.11.0 之后应移入废纸篓的根目录文件（按文件名排序）：更早的新名称 APK/Windows ZIP，
    # 以及不高于本次版本的改名前（Chronicle）APK、Windows ZIP、Mac ZIP。
    RETIRED = ['Chronicle-Android-2.10.0.apk', 'Chronicle-Android-2.11.0.apk', 'Chronicle-Windows-2.11.0-x64.zip',
               'Chronicle-macOS-2.10.0-arm64.zip', 'Suishi-Android-2.10.0.apk', 'Suishi-Windows-2.9.1-x64.zip']
    KEPT = ['Suishi-Android-2.11.0.apk', 'Suishi-Windows-2.11.0-x64.zip', 'Suishi-Android-2.12.0.apk',
            'Suishi-Windows-2.10.0-x64.zip.download', 'Suishi-macOS-2.10.0-arm64.zip', 'Chronicle.exe',
            'Chronicle-Android-2.12.0.apk', 'Chronicle-Windows-2.10.0-x64.zip.download', 'Chronicle.app/Contents/MacOS/Chronicle']

    def seed_old_installers(self):
        for name in self.RETIRED + [name for name in self.KEPT if not (self.root / name).exists()]:
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / name).write_bytes(b'synthetic ' + name.encode())
        (self.root / 'Chronicle-Windows-2.8.0-x64.zip').symlink_to('Chronicle.exe')
        (self.root / 'Chronicle-Android-2.9.0.apk').mkdir()  # 文件夹从不移动
        snapshot = self.root / 'releases/2.10.0/20260101T000000Z-synthetic'
        snapshot.mkdir(parents=True)
        (snapshot / 'Chronicle-Android-2.10.0.apk').write_bytes(b'synthetic snapshot')
        return snapshot

    def seed_old_snapshots(self):
        folders = []
        for version, stamp, product in (('2.9.1', '20251201T000000Z-cccccccccc', 'Chronicle'), ('2.10.0', '20260101T000000Z-aaaaaaaaaa', 'Chronicle'),
                                        ('2.10.0', '20260102T000000Z-bbbbbbbbbb', 'Chronicle'), ('2.10.1', '20260103T000000Z-dddddddddd', 'Suishi')):
            folder = self.root / 'releases' / version / stamp
            folder.mkdir(parents=True)
            for name in ('%s-macOS-%s-arm64.zip', '%s-Windows-%s-x64.zip', '%s-Android-%s.apk'):
                (folder / (name % (product, version))).write_bytes(b'synthetic old package')
            (folder / 'manifest.json').write_text('{"version": "%s"}\n' % version)
            (folder / 'notes.txt').write_text('synthetic note')
            folders.append(folder)
        return folders

    def release_adopting(self, **publish):
        with patch.object(pipeline, 'run_stage'), patch.object(pipeline, 'run_gate', return_value=self.report), \
                patch.object(pipeline, 'publish_set', **publish):
            return pipeline.release(self.root, adopt_built=True)

    archived_apps = []

    @classmethod
    def fake_mac(cls, app, target):
        cls.archived_apps.append(app)
        with zipfile.ZipFile(target, 'w') as archive:
            archive.writestr('Suishi.app/Contents/MacOS/Suishi', b'synthetic-mac')
        return 'synthetic-app-tree'

    def test_complete_verified_set_updates_latest_only_after_snapshot(self):
        with patch.object(pipeline, 'run_gate', return_value=copy.deepcopy(self.report)):
            result = pipeline.publish_set(self.root, self.report, self.logs, self.fake_mac)
        latest = json.loads(self.latest.read_text())
        manifest_path = self.root / 'releases' / latest['manifest']
        self.assertEqual(latest['manifestSha256'], pipeline.gate.digest_file(manifest_path))
        manifest = json.loads(manifest_path.read_text())
        self.assertEqual(set(manifest['platforms']), {'mac', 'android', 'windows'})
        self.assertEqual(set(path.name for path in manifest_path.parent.iterdir()), {
            'manifest.json', 'Suishi-macOS-2.11.0-arm64.zip',
            'Suishi-Android-2.11.0.apk', 'Suishi-Windows-2.11.0-x64.zip'})
        for record in manifest['platforms'].values():
            self.assertEqual(record['sha256'], pipeline.gate.digest_file(manifest_path.parent / record['file']))
        self.assertEqual(result['version'], '2.11.0')
        # 快照里的 Mac 包来自 Suishi.app，正在使用的 Chronicle.app 不参与。
        self.assertEqual(self.archived_apps[-1], self.root / 'Suishi.app')

    def test_partial_pre_refresh_gate_never_publishes(self):
        self.report['artifacts']['windows']['localRuntimeVerified'] = False
        with self.assertRaises(RuntimeError):
            pipeline.publish_set(self.root, self.report, self.logs, self.fake_mac)
        self.assertEqual(self.previous, self.latest.read_bytes())

    def test_missing_platform_never_advances_latest(self):
        for platform in ('mac', 'android', 'windows'):
            with self.subTest(platform=platform):
                incomplete = copy.deepcopy(self.report)
                del incomplete['artifacts'][platform]
                with self.assertRaises(RuntimeError):
                    pipeline.publish_set(self.root, incomplete, self.logs, self.fake_mac)
                self.assertEqual(self.previous, self.latest.read_bytes())

    def test_changed_package_preserves_latest(self):
        (self.root / 'Suishi-Android-2.11.0.apk').write_bytes(b'changed-after-gate')
        with self.assertRaises(RuntimeError):
            pipeline.publish_set(self.root, self.report, self.logs, self.fake_mac)
        self.assertEqual(self.previous, self.latest.read_bytes())

    def test_source_change_during_snapshot_preserves_latest(self):
        after = copy.deepcopy(self.report)
        after['sourceManifestSha256'] = 'edited-during-release'
        with patch.object(pipeline, 'run_gate', return_value=after), self.assertRaises(RuntimeError):
            pipeline.publish_set(self.root, self.report, self.logs, self.fake_mac)
        self.assertEqual(self.previous, self.latest.read_bytes())

    def test_default_entry_builds_all_three_before_refresh_and_publish(self):
        with patch.object(pipeline, 'run_stage') as stages, patch.object(pipeline, 'run_gate', return_value=self.report) as checks, patch.object(pipeline, 'publish_set', return_value={'ok': True}) as publish:
            result = pipeline.release(self.root)
        self.assertTrue(result['ok'])
        self.assertEqual((result['oldDistributions'], result['oldSnapshots']['movedToTrash']), ({'movedToTrash': []}, []))
        commands = [Path(call.args[2][1]).name for call in stages.call_args_list]
        self.assertEqual(commands, ['build-mac.py', 'build-android.py', 'build-windows.py', 'refresh-windows-runtime.py'])
        self.assertEqual([call.kwargs['local'] for call in checks.call_args_list], [False, True])
        publish.assert_called_once()
        self.trash_mock.assert_not_called()

    def test_successful_release_moves_only_older_root_installers_to_trash(self):
        snapshot = self.seed_old_installers()
        result = self.release_adopting(return_value={'ok': True, 'version': '2.11.0'})
        self.assertEqual(result['oldDistributions'], {'movedToTrash': self.RETIRED})
        self.assertEqual([path.name for path in self.trashed], self.RETIRED)
        for name in self.KEPT:
            self.assertTrue((self.root / name).is_file(), name)
        self.assertTrue((self.root / 'Chronicle-Windows-2.8.0-x64.zip').is_symlink())
        self.assertTrue((self.root / 'Chronicle-Android-2.9.0.apk').is_dir())
        self.assertTrue((snapshot / 'Chronicle-Android-2.10.0.apk').is_file())

    def test_trash_failure_keeps_installers_and_release_still_succeeds(self):
        self.seed_old_installers()
        self.trash_mock.side_effect = RuntimeError('synthetic trash failure')
        result = self.release_adopting(return_value={'ok': True, 'version': '2.11.0'})
        self.assertTrue(result['ok'])
        self.assertEqual(result['oldDistributions']['movedToTrash'], [])
        self.assertEqual(result['oldDistributions']['notMoved'], self.RETIRED)
        self.assertIn('synthetic trash failure', result['oldDistributions']['error'])
        self.assertTrue(all((self.root / name).is_file() for name in self.RETIRED))
        # 只移走一部分就失败时，如实区分已移走和仍保留的文件。
        def partial(paths):
            Path(paths[0]).rename(self.trash / Path(paths[0]).name)
            raise OSError('synthetic partial failure')
        self.trash_mock.side_effect = partial
        result = pipeline.retire_old_distributions(self.root, '2.11.0')
        self.assertEqual((result['movedToTrash'], result['notMoved']), (self.RETIRED[:1], self.RETIRED[1:]))
        # 系统没有 trash 命令时报错并原样保留，绝不改成永久删除。
        with patch.object(pipeline, 'TRASH', self.root / 'missing-trash'), self.assertRaisesRegex(RuntimeError, 'missing-trash'):
            self.real_move_to_trash([self.root / 'Suishi-Windows-2.9.1-x64.zip'])
        self.assertTrue((self.root / 'Suishi-Windows-2.9.1-x64.zip').is_file())
        self.assertEqual(pipeline.retire_old_distributions(self.root, '2.11.0-beta')['movedToTrash'], [])

    def test_renumbered_release_retires_the_old_numbering(self):
        # 版本号重新从 0.1.0 开始后，根目录里重定前的安装包（旧编号的 2.x，以及第二次重定前发布的 0.2.0）算作更早版本；新编号里更高的仍保留。
        for name in ['Suishi-Android-2.50.5.apk', 'Suishi-Windows-2.50.5-x64.zip', 'Suishi-Android-0.1.0.apk', 'Suishi-Android-0.2.0.apk', 'Suishi-Android-0.3.0.apk']:
            (self.root / name).write_bytes(b'synthetic')
        moved = pipeline.retire_old_distributions(self.root, '0.1.0')['movedToTrash']
        self.assertIn('Suishi-Android-2.50.5.apk', moved);self.assertIn('Suishi-Windows-2.50.5-x64.zip', moved)
        self.assertIn('Suishi-Android-0.2.0.apk', moved)
        self.assertTrue((self.root / 'Suishi-Android-0.1.0.apk').is_file());self.assertTrue((self.root / 'Suishi-Android-0.3.0.apk').is_file())
        self.assertEqual((pipeline.is_older((2, 50, 5), (0, 1, 0)), pipeline.is_older((0, 0, 9), (0, 1, 0)), pipeline.is_older((0, 2, 0), (0, 1, 0)), pipeline.is_older((0, 2, 0), (0, 1, 5)), pipeline.is_older((0, 3, 0), (0, 1, 0))), (True, True, True, True, False))
        # 新编号自己走到 0.2.0 及以后时，按数字比较。
        self.assertEqual((pipeline.is_older((0, 2, 0), (0, 2, 0)), pipeline.is_older((0, 2, 0), (0, 2, 1)), pipeline.is_older((0, 2, 1), (0, 2, 0))), (False, True, False))

    def test_release_keeps_packages_only_in_the_new_snapshot(self):
        folders = self.seed_old_snapshots()
        real_publish = pipeline.publish_set
        with patch.object(pipeline, 'run_stage'), patch.object(pipeline, 'run_gate', return_value=copy.deepcopy(self.report)), \
                patch.object(pipeline, 'publish_set', side_effect=lambda root, report, logs: real_publish(root, report, logs, self.fake_mac)):
            result = pipeline.release(self.root, adopt_built=True)
        current = (self.root / 'releases' / json.loads(self.latest.read_text())['manifest']).parent
        self.assertEqual(sorted(path.name for path in current.iterdir()), [
            'Suishi-Android-2.11.0.apk', 'Suishi-Windows-2.11.0-x64.zip', 'Suishi-macOS-2.11.0-arm64.zip', 'manifest.json'])
        for folder in folders:
            self.assertEqual(sorted(path.name for path in folder.iterdir()), ['manifest.json', 'notes.txt'])
        self.assertEqual((len(result['oldSnapshots']['movedToTrash']), len(self.trashed)), (12, 12))
        self.assertIn('2.10.0/20260101T000000Z-aaaaaaaaaa/Chronicle-Windows-2.10.0-x64.zip', result['oldSnapshots']['movedToTrash'])
        self.assertIn('2.10.1/20260103T000000Z-dddddddddd/Suishi-macOS-2.10.1-arm64.zip', result['oldSnapshots']['movedToTrash'])

    def test_snapshot_cleanup_needs_a_verified_latest_pointer(self):
        folders = self.seed_old_snapshots()
        manifest = folders[2] / 'manifest.json'  # 2.10.0/20260102T000000Z-bbbbbbbbbb
        outside = self.root / 'outside'
        outside.mkdir()
        (outside / 'manifest.json').write_bytes(manifest.read_bytes())
        digest = pipeline.gate.digest_file(manifest)
        packages = lambda: sum(1 for path in self.root.glob('releases/*/*/*') if path.name.startswith(('Chronicle-', 'Suishi-')))
        for pointer in ('{"version": "old-verified"}', 'not json',
                        json.dumps({'manifest': '2.10.0/20260102T000000Z-bbbbbbbbbb/manifest.json', 'manifestSha256': '0' * 64}),
                        json.dumps({'manifest': '../outside/manifest.json', 'manifestSha256': digest})):
            with self.subTest(pointer=pointer):
                self.latest.write_text(pointer)
                result = pipeline.retire_old_snapshots(self.root)
                self.assertEqual(result['movedToTrash'], [])
                self.assertIn('未清理旧快照', result['note'])
        self.trash_mock.assert_not_called()
        self.assertEqual(packages(), 12)
        # 指针正确时只动其他快照；移入废纸篓失败则原样保留并说明。
        self.latest.write_text(json.dumps({'manifest': '2.10.0/20260102T000000Z-bbbbbbbbbb/manifest.json', 'manifestSha256': digest}))
        self.trash_mock.side_effect = RuntimeError('synthetic trash failure')
        result = pipeline.retire_old_snapshots(self.root)
        self.assertEqual((result['movedToTrash'], len(result['notMoved'])), ([], 9))
        self.assertIn('synthetic trash failure', result['error'])
        self.assertEqual(packages(), 12)

    def test_failed_publish_never_moves_old_installers(self):
        self.seed_old_installers()
        with self.assertRaisesRegex(RuntimeError, 'synthetic publish failure'):
            self.release_adopting(side_effect=RuntimeError('synthetic publish failure'))
        self.trash_mock.assert_not_called()
        self.assertTrue(all((self.root / name).is_file() for name in self.RETIRED))
        self.assertEqual(self.previous, self.latest.read_bytes())

    def test_failed_platform_stops_without_advancing_latest(self):
        with patch.object(pipeline, 'run_stage', side_effect=[None, RuntimeError('synthetic Android failure')]) as stages, patch.object(pipeline, 'run_gate') as checks, self.assertRaises(RuntimeError):
            pipeline.release(self.root)
        self.assertEqual(stages.call_count, 2)
        checks.assert_not_called()
        self.assertEqual(self.previous, self.latest.read_bytes())

    def test_verify_only_does_not_build_refresh_or_publish(self):
        self.seed_old_installers()
        with patch.object(pipeline, 'run_stage') as stages, patch.object(pipeline, 'run_gate', return_value=self.report), patch.object(pipeline, 'publish_set') as publish:
            pipeline.release(self.root, verify_only=True)
        stages.assert_not_called()
        publish.assert_not_called()
        self.trash_mock.assert_not_called()
        self.assertEqual(self.previous, self.latest.read_bytes())

    def test_each_stage_keeps_its_own_log(self):
        logs = self.root / 'stage-logs'
        logs.mkdir()
        for label, text in [('Windows 完整构建', 'build'), ('Windows 本机程序更新', 'refresh')]:
            pipeline.run_stage(self.root, label, [pipeline.sys.executable, '-c', 'print(%r)' % text], logs)
        self.assertEqual((logs / 'Windows-完整构建.log').read_text(encoding='utf-8').strip(), 'build')
        self.assertEqual((logs / 'Windows-本机程序更新.log').read_text(encoding='utf-8').strip(), 'refresh')

    def test_unsupported_build_host_fails_before_any_stage_or_data_write(self):
        before = set(self.root.rglob('*'))
        with patch.object(pipeline.sys, 'platform', 'win32'), patch.object(pipeline, 'run_stage') as stages:
            with self.assertRaisesRegex(RuntimeError, 'macOS'):
                pipeline.release(self.root)
        stages.assert_not_called()
        self.assertEqual(before, set(self.root.rglob('*')))
        self.assertEqual(self.previous, self.latest.read_bytes())

    @unittest.skipUnless(Path('/usr/bin/ditto').is_file(), 'macOS archival tool unavailable')
    def test_mac_archive_preserves_real_symlinks_and_file_bytes(self):
        app = self.root / 'Suishi.app'
        target = app / 'Contents/Frameworks/Synthetic.framework/Versions/A'
        target.mkdir(parents=True)
        (target / 'Synthetic').write_bytes(b'synthetic-macho-content')
        (target.parent / 'Current').symlink_to('A', target_is_directory=True)
        (target.parent.parent / 'Synthetic').symlink_to('Versions/Current/Synthetic')
        output = self.root / 'mac-snapshot.zip'
        before = pipeline.app_inventory(app)
        self.assertEqual(len(pipeline.archive_mac(app, output)), 64)
        self.assertEqual(before, pipeline.app_inventory(app))
        with zipfile.ZipFile(output) as archive:
            self.assertEqual(archive.read('Suishi.app/Contents/Frameworks/Synthetic.framework/Versions/Current'), b'A')


if __name__ == '__main__':
    unittest.main()
