"""Offline APK publication tests using synthetic bytes only."""
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('android_builder', Path(__file__).with_name('build-android.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class AndroidPublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='chronicle-apk-publication-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.apk = self.root / 'app-release.apk'
        self.apk.write_bytes(b'synthetic-verified-apk')
        self.target = self.root / builder.release_resources.android_apk('2.14.0')
        self.backups = self.root / 'backups'

    def test_only_versioned_apk_is_published(self):
        self.assertEqual(self.target.name, 'Suishi-Android-2.14.0.apk')
        builder.publish_apk(self.apk, self.target, self.backups)
        self.assertFalse((self.root / 'Chronicle-Android-2.14.0.apk').exists())
        self.assertEqual(self.target.read_bytes(), self.apk.read_bytes())
        self.assertFalse((self.root / '我的日历-安卓版.apk').exists())
        self.assertFalse(self.backups.exists())

    def test_retired_alias_is_not_a_publication_target(self):
        alias = self.root / '我的日历-安卓版.apk'
        alias.write_bytes(b'synthetic-retired-apk')
        builder.publish_apk(self.apk, self.target, self.backups)
        self.assertEqual(alias.read_bytes(), b'synthetic-retired-apk')

    def test_same_version_rebuild_is_backed_up_and_failed_replace_keeps_previous(self):
        previous = b'synthetic-previous-version-build'
        self.target.write_bytes(previous)
        with patch.object(builder.os, 'replace', side_effect=OSError('synthetic disk failure')):
            with self.assertRaisesRegex(OSError, 'synthetic disk failure'):
                builder.publish_apk(self.apk, self.target, self.backups)
        self.assertEqual(self.target.read_bytes(), previous)
        digest = hashlib.sha256(previous).hexdigest()
        self.assertEqual((self.backups / (self.target.stem + '-' + digest[:12] + '.apk')).read_bytes(), previous)
        self.assertEqual(list(self.root.glob('*.tmp-*')), [])


class AndroidSigningSettingsTests(unittest.TestCase):
    """签名配置只用合成文件：一个假的 keystore 和临时写的 keystore.properties。"""
    PIN = 'ab' * 32

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='chronicle-apk-signing-')
        self.addCleanup(self.temp.cleanup)
        self.android = Path(self.temp.name) / 'mobile/android'
        (self.android / 'app').mkdir(parents=True)
        (self.android / 'synthetic.keystore').write_bytes(b'synthetic-keystore')
        self.properties = self.android / 'keystore.properties'

    def write(self, *lines):
        self.properties.write_text('\n'.join(lines) + '\n', encoding='utf-8')

    def test_missing_configuration_explains_what_to_do(self):
        with self.assertRaisesRegex(RuntimeError, 'docs/keystore.properties.example'):
            builder.signing_settings(self.properties)

    def test_store_file_is_resolved_like_gradle_and_must_exist(self):
        self.write('storeFile=../synthetic.keystore', 'storePassword=synthetic', 'keyAlias=synthetic', 'keyPassword=synthetic')
        self.assertEqual(builder.signing_settings(self.properties), {'certSha256': ''})
        self.write('storeFile=' + str(self.android / 'synthetic.keystore'))
        self.assertEqual(builder.signing_settings(self.properties), {'certSha256': ''})
        self.write('storeFile=../missing.keystore')
        with self.assertRaisesRegex(RuntimeError, 'storeFile'):
            builder.signing_settings(self.properties)
        self.write('# only a comment', 'storePassword=synthetic')
        with self.assertRaisesRegex(RuntimeError, 'storeFile'):
            builder.signing_settings(self.properties)

    def test_pinned_certificate_is_normalised_and_validated(self):
        spaced = ':'.join(self.PIN.upper()[index:index + 2] for index in range(0, 64, 2))
        self.write('# 注释', 'storeFile = ../synthetic.keystore', 'certSha256 = ' + spaced)
        self.assertEqual(builder.signing_settings(self.properties), {'certSha256': self.PIN})
        self.write('storeFile=../synthetic.keystore', 'certSha256=not-a-digest')
        with self.assertRaisesRegex(RuntimeError, 'certSha256'):
            builder.signing_settings(self.properties)

    def test_certificate_must_be_single_and_match_the_pin(self):
        self.assertEqual(builder.check_certificate([self.PIN], self.PIN), self.PIN)
        self.assertEqual(builder.check_certificate([self.PIN], ''), self.PIN)
        with self.assertRaisesRegex(RuntimeError, 'differs'):
            builder.check_certificate(['cd' * 32], self.PIN)
        for certs in ([], [self.PIN, 'cd' * 32]):
            with self.assertRaisesRegex(RuntimeError, '签名证书'):
                builder.check_certificate(certs, '')

    def test_no_certificate_digest_is_hard_coded_in_the_builder(self):
        source = Path(builder.__file__).read_text(encoding='utf-8')
        self.assertNotIn('EXPECTED_CERT', source)
        self.assertIsNone(__import__('re').search(r"'[0-9a-f]{64}'", source))


if __name__ == '__main__':
    unittest.main()
