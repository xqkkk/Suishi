"""Official artifact names and filename-only release exclusions.

Never inspect test contents or credentials.
"""
from pathlib import PurePosixPath
import re

# 依用户决定（2026-11-23）应用改名：中文“岁时”，英文 Suishi。安装包、可执行文件、Mac 应用包和
# Windows ZIP 顶层目录一律用 ASCII 的 Suishi，命令行、ZIP 解压和各系统编码都不受影响；中文系统
# 显示“岁时”交给各平台的本地化名称（Mac InfoPlist.strings、Android res/values）。
# 包标识、Windows AppUserModelId、package.json 的 name 以及全部数据、同步文件名都不随改名变化。
PRODUCT_NAME = 'Suishi'
DISPLAY_NAMES = {'zh': '岁时', 'en': 'Suishi'}
# 2.49.0 及以前的正式名称：只用来认出并清理旧安装包、旧程序和旧安装目录，绝不再生成。
LEGACY_PRODUCT_NAME = 'Chronicle'
# Mac 应用包里写本地化名称与权限说明的语言目录：中文系统显示“岁时”，其他语言用 Info.plist 的英文。
MAC_LOCALIZATIONS = (('en.lproj', 'en'), ('zh_CN.lproj', 'zh'), ('zh_TW.lproj', 'zh'), ('zh-Hans.lproj', 'zh'))
# Windows 程序“属性 → 详细信息”、任务管理器和启动项里显示的名称字段。版本号、公司与版权仍是
# Electron 运行时的原值（与发行清单里的运行时版本一致），因此 exe 的哈希不随应用版本变化。
WINDOWS_VERSION_STRINGS = {'FileDescription': DISPLAY_NAMES['zh'] + ' ' + PRODUCT_NAME,
                           'ProductName': PRODUCT_NAME,
                           'InternalName': PRODUCT_NAME + '.exe',
                           'OriginalFilename': PRODUCT_NAME + '.exe'}


def mac_app(name=PRODUCT_NAME):
    return name + '.app'


def mac_zip(version, architecture, name=PRODUCT_NAME):
    return '%s-macOS-%s-%s.zip' % (name, version, architecture)


def android_apk(version, name=PRODUCT_NAME):
    return '%s-Android-%s.apk' % (name, version)


def windows_zip(version, name=PRODUCT_NAME):
    return '%s-Windows-%s-x64.zip' % (name, version)


def windows_exe(name=PRODUCT_NAME):
    return name + '.exe'


TEST_DIRECTORIES = {'test', 'tests', '__tests__', '__mocks__', '__snapshots__'}
TEST_SCRIPT = re.compile(
    r'(?:^|[._-])(?:tests?|specs?)\.(?:[cm]?js|jsx|tsx?|py|sh|json)(?:\.(?:map|snap))?$'
    r'|^(?:test|spec)[-_].+\.(?:[cm]?js|jsx|tsx?|py|sh|json)(?:\.(?:map|snap))?$', re.I)


def is_test_resource(relative):
    parts = PurePosixPath(str(relative).replace('\\', '/')).parts
    return any(part.lower() in TEST_DIRECTORIES for part in parts) or bool(parts and TEST_SCRIPT.search(parts[-1]))


def copy_ignore(directory, names):
    return [name for name in names if name.startswith('.') or name.endswith('~') or is_test_resource(name)]
