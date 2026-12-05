"""Deterministic launcher assets and narrowly scoped Windows PE resource patches.

The icon patch may change only RT_ICON payloads, their four-byte lengths, and
RT_GROUP_ICON payloads. The name patch only rewrites listed StringFileInfo
values inside the existing RT_VERSION resource (and its four-byte length)
without growing it; version numbers, translations and other strings stay.
Sections, entry points, code, signatures, and other resources cannot change.
No external executable or PE mutation library is required.
"""
import hashlib
import json
from pathlib import Path
import struct


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify_generated_icons(root):
    root = Path(root)
    manifest = json.loads((root / 'assets/branding/generated.json').read_text())
    if manifest.get('schemaVersion') != 1 or manifest.get('source') != 'assets/branding/chronicle.svg':
        raise ValueError('Unsupported icon manifest')
    if sha((root / manifest['source']).read_bytes()) != manifest['sourceSha256']:
        raise ValueError('Icon source changed; run tools/generate-icons.cjs')
    if sha((root / 'tools/generate-icons.cjs').read_bytes()) != manifest.get('generatorSha256'):
        raise ValueError('Icon generator changed; regenerate the launcher assets')
    outputs = manifest.get('outputs', {})
    required = {'icon.png', 'assets/branding/chronicle.ico', 'assets/branding/chronicle.icns'}
    for density in ('mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'):
        required.update('mobile/android/app/src/main/res/mipmap-' + density + '/' + name + '.png'
                        for name in ('ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground'))
    required.add('mobile/android/app/src/main/res/values/ic_launcher_background.xml')
    if not required.issubset(outputs):
        raise ValueError('Missing generated launcher icons')
    for name, expected in outputs.items():
        path = Path(name)
        if path.is_absolute() or '..' in path.parts or (root / path).is_symlink():
            raise ValueError('Unsafe generated icon path')
        if sha((root / path).read_bytes()) != expected:
            raise ValueError('Stale generated icon: ' + name)
    return {'sourceSha256': manifest['sourceSha256'], 'icoSha256': outputs['assets/branding/chronicle.ico'],
            'icnsSha256': outputs['assets/branding/chronicle.icns']}


def parse_ico(data):
    if len(data) < 6:
        raise ValueError('Invalid ICO header')
    reserved, kind, count = struct.unpack_from('<HHH', data)
    if (reserved, kind) != (0, 1) or count < 1 or len(data) < 6 + 16 * count:
        raise ValueError('Invalid ICO directory')
    result = {}
    spans = []
    for i in range(count):
        p = 6 + 16 * i
        w, h, palette, reserved, planes, bits, size, offset = struct.unpack_from('<BBBBHHII', data, p)
        dimension = (w or 256, h or 256)
        if dimension in result or dimension[0] != dimension[1] or planes != 1 or bits != 32 or palette or reserved:
            raise ValueError('Unsupported ICO entry')
        if size < 24 or offset < 6 + 16 * count or offset + size > len(data):
            raise ValueError('ICO payload out of range')
        payload = data[offset:offset + size]
        if payload[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack_from('>II', payload, 16) != dimension:
            raise ValueError('ICO entry must contain a matching PNG')
        result[dimension] = (data[p:p + 8], payload)
        spans.append((offset, offset + size))
    spans.sort()
    if spans[0][0] != 6 + 16 * count or spans[-1][1] != len(data) or any(a[1] != b[0] for a, b in zip(spans, spans[1:])):
        raise ValueError('ICO payloads overlap or contain extra bytes')
    return result


def pe_resources(data):
    def unpack(fmt, offset):
        if offset < 0 or offset + struct.calcsize(fmt) > len(data):
            raise ValueError('PE field out of range')
        return struct.unpack_from(fmt, data, offset)
    if data[:2] != b'MZ':
        raise ValueError('Not a PE file')
    pe, = unpack('<I', 60)
    if data[pe:pe + 4] != b'PE\0\0':
        raise ValueError('Invalid PE signature')
    machine, count = unpack('<HH', pe + 4)
    optional_size, = unpack('<H', pe + 20)
    opt = pe + 24
    magic, = unpack('<H', opt)
    if machine != 0x8664 or magic != 0x20b or optional_size < 152:
        raise ValueError('Only PE32+ x64 images are supported')
    # A signed input must be re-signed by a separate explicit signing process.
    certificate_offset, certificate_size = unpack('<II', opt + 112 + 8 * 4)
    if certificate_offset or certificate_size:
        raise ValueError('Refusing to alter an Authenticode-signed executable')
    resource_rva, resource_size = unpack('<II', opt + 112 + 8 * 2)
    sections = []
    for i in range(count):
        _, virtual_size, va, raw_size, raw = unpack('<8sIIII', opt + optional_size + 40 * i)
        if raw + raw_size > len(data):
            raise ValueError('PE section out of range')
        sections.append((va, raw_size, raw))
    def offset(rva, size):
        matches = [raw + rva - va for va, raw_size, raw in sections if va <= rva and rva + size <= va + raw_size]
        if len(matches) != 1:
            raise ValueError('Ambiguous or invalid PE resource RVA')
        return matches[0]
    base = offset(resource_rva, resource_size)
    if not resource_size:
        raise ValueError('Missing PE resources')
    visited, leaves, metadata = set(), {}, []
    def bound(relative, size):
        if relative < 0 or relative + size > resource_size:
            raise ValueError('Resource record outside resource directory')
        return base + relative
    def walk(relative, keys):
        if relative in visited or len(keys) > 2:
            raise ValueError('Cyclic or invalid resource tree')
        visited.add(relative)
        pos = bound(relative, 16)
        named, ids = unpack('<HH', pos + 12)
        bound(relative, 16 + 8 * (named + ids))
        metadata.append((pos, pos + 16 + 8 * (named + ids)))
        for i in range(named + ids):
            key, target = unpack('<II', pos + 16 + i * 8)
            if key & 0x80000000:
                name_pos = bound(key & 0x7fffffff, 2)
                length, = unpack('<H', name_pos)
                bound((key & 0x7fffffff) + 2, length * 2)
                metadata.append((name_pos, name_pos + 2 + length * 2))
            route = keys + (key,)
            if target & 0x80000000:
                walk(target & 0x7fffffff, route)
            else:
                entry = bound(target, 16)
                rva, size, _, _ = unpack('<IIII', entry)
                start = offset(rva, size)
                if len(route) != 3 or route in leaves or not size or start < base or start + size > base + resource_size:
                    raise ValueError('Invalid PE resource payload')
                leaves[route] = (start, size, entry)
                metadata.append((entry, entry + 16))
    walk(0, ())
    payloads = sorted((start, start + size) for start, size, _ in leaves.values())
    if any(a[1] > b[0] for a, b in zip(payloads, payloads[1:])):
        raise ValueError('Overlapping PE resources')
    if any(start < mend and mstart < end for start, end in payloads for mstart, mend in metadata):
        raise ValueError('PE payload overlaps resource metadata')
    return leaves


def replace_pe_icons(original, ico):
    images = parse_ico(ico)
    resources = pe_resources(original)
    groups = {key: value for key, value in resources.items() if key[0] == 14}
    icons = {key for key in resources if key[0] == 3}
    if not groups or not icons:
        raise ValueError('Missing PE launcher icon resources')
    output = bytearray(original)
    changed, used = [], set()
    for key, (start, size, _) in groups.items():
        reserved, kind, count = struct.unpack_from('<HHH', original, start)
        if (reserved, kind) != (0, 1) or count != len(images) or size != 6 + 14 * count:
            raise ValueError('ICO must match existing PE icon directory capacity')
        for i in range(count):
            entry = start + 6 + 14 * i
            w, h, _, _, _, _, _, icon_id = struct.unpack_from('<BBBBHHIH', original, entry)
            dimension = (w or 256, h or 256)
            if dimension not in images:
                raise ValueError('ICO dimensions must match existing PE icon slots')
            icon_key = (3, icon_id, key[2])
            if icon_key not in resources:
                raise ValueError('Missing PE icon payload')
            icon_start, capacity, data_entry = resources[icon_key]
            prefix, payload = images[dimension]
            if len(payload) > capacity:
                raise ValueError('Icon payload exceeds reserved PE icon capacity')
            output[icon_start:icon_start + capacity] = payload + b'\0' * (capacity - len(payload))
            struct.pack_into('<I', output, data_entry + 4, len(payload))
            output[entry:entry + 14] = prefix + struct.pack('<IH', len(payload), icon_id)
            used.add(icon_key)
            changed.extend(((icon_start, icon_start + capacity), (data_entry + 4, data_entry + 8)))
        changed.append((start, start + size))
    if used != icons:
        raise ValueError('Unreferenced PE icons would remain')
    # Verify every byte outside explicitly allowed icon spans before returning.
    cursor = 0
    for start, end in sorted(changed):
        if original[cursor:start] != output[cursor:start]:
            raise ValueError('Non-icon executable bytes changed')
        cursor = max(cursor, end)
    if original[cursor:] != output[cursor:] or len(original) != len(output):
        raise ValueError('Executable size or non-icon bytes changed')
    actual_resources = pe_resources(output)
    if set(actual_resources) != set(resources):
        raise ValueError('Resource inventory changed')
    for key, (start, size, _) in resources.items():
        if key[0] not in (3, 14):
            other_start, other_size, _ = actual_resources[key]
            if (start, size) != (other_start, other_size) or original[start:start + size] != output[other_start:other_start + other_size]:
                raise ValueError('Non-icon resource changed')
    return bytes(output)


def icon_patch_record(original, patched, ico):
    return {'kind': 'pe-existing-icon-resources-v1', 'source': 'assets/branding/chronicle.ico',
            'sourceSha256': sha(ico), 'originalSha256': sha(original), 'resultSha256': sha(patched),
            'allowedResourceTypes': [3, 14], 'byteLengthUnchanged': len(original) == len(patched)}


def patch_executable(path, ico_path):
    path, ico_path = Path(path), Path(ico_path)
    original, ico = path.read_bytes(), ico_path.read_bytes()
    patched = replace_pe_icons(original, ico)
    path.write_bytes(patched)
    return icon_patch_record(original, patched, ico)


VERSION_RESOURCE = 16


def _align4(value):
    return (value + 3) & ~3


def serialize_version_info(node):
    """Write one VS_VERSIONINFO-style node; wLength excludes trailing padding."""
    output = bytearray(6) + node['key'].encode('utf-16le') + b'\0\0'
    output += b'\0' * (_align4(len(output)) - len(output))
    output += node['value']
    for child in node['children']:
        output += b'\0' * (_align4(len(output)) - len(output))
        output += serialize_version_info(child)
    if len(output) > 0xffff:
        raise ValueError('Version resource too large')
    value_length = len(node['value']) // 2 if node['type'] == 1 else len(node['value'])
    struct.pack_into('<HHH', output, 0, len(output), value_length, node['type'])
    return bytes(output)


def parse_version_info(data):
    """Parse VS_VERSIONINFO; only canonical layouts that re-serialize byte for byte are accepted."""
    def node(offset, end, depth):
        if depth > 3 or offset + 6 > end:
            raise ValueError('Invalid version resource layout')
        length, value_length, kind = struct.unpack_from('<HHH', data, offset)
        stop = offset + length
        if length < 6 or stop > end or kind not in (0, 1):
            raise ValueError('Invalid version resource node')
        cursor = offset + 6
        while True:
            if cursor + 2 > stop:
                raise ValueError('Unterminated version resource key')
            if data[cursor:cursor + 2] == b'\0\0':
                break
            cursor += 2
        key = data[offset + 6:cursor].decode('utf-16le')
        cursor = _align4(cursor + 2)
        size = value_length * 2 if kind == 1 else value_length
        if cursor + size > stop:
            raise ValueError('Version resource value out of range')
        value, cursor = data[cursor:cursor + size], _align4(cursor + size)
        children = []
        while cursor < stop:
            child, child_end = node(cursor, stop, depth + 1)
            children.append(child)
            cursor = _align4(child_end)
        return {'key': key, 'type': kind, 'value': value, 'children': children}, stop
    data = bytes(data)
    root, end = node(0, len(data), 0)
    if (root['key'] != 'VS_VERSION_INFO' or root['type'] != 0 or len(root['value']) != 52
            or struct.unpack_from('<I', root['value'])[0] != 0xfeef04bd):
        raise ValueError('Not a VS_VERSIONINFO resource')
    if any(data[end:]) or serialize_version_info(root) != data[:end]:
        raise ValueError('Unsupported version resource layout')
    return root


def _version_table(root):
    tables = [table for child in root['children'] if child['key'] == 'StringFileInfo' and child['type'] == 1
              for table in child['children']]
    if len(tables) != 1 or tables[0]['type'] != 1 or tables[0]['value']:
        raise ValueError('Expected exactly one version string table')
    for item in tables[0]['children']:
        if item['type'] != 1 or item['children'] or len(item['value']) < 2 or item['value'][-2:] != b'\0\0':
            raise ValueError('Unsupported version string entry')
    keys = [item['key'] for item in tables[0]['children']]
    if len(keys) != len(set(keys)):
        raise ValueError('Duplicate version string')
    return tables[0]['children']


def read_version_strings(executable):
    """Return the StringFileInfo values of a PE file (the Explorer “Details” names)."""
    resources = {key: value for key, value in pe_resources(executable).items() if key[0] == VERSION_RESOURCE}
    if len(resources) != 1:
        raise ValueError('Expected exactly one PE version resource')
    (start, size, _), = resources.values()
    return {item['key']: item['value'][:-2].decode('utf-16le')
            for item in _version_table(parse_version_info(executable[start:start + size]))}


def replace_pe_version_strings(original, strings):
    """Rewrite only the listed StringFileInfo values in place; the resource may not grow."""
    if not strings or any(not isinstance(key, str) or not isinstance(value, str) or not key or '\0' in key + value
                          for key, value in strings.items()):
        raise ValueError('Invalid version strings')
    resources = pe_resources(original)
    versions = [key for key in resources if key[0] == VERSION_RESOURCE]
    if len(versions) != 1:
        raise ValueError('Expected exactly one PE version resource')
    key = versions[0]
    start, capacity, data_entry = resources[key]
    root = parse_version_info(original[start:start + capacity])
    found = set()
    for item in _version_table(root):
        if item['key'] in strings:
            item['value'] = (strings[item['key']] + '\0').encode('utf-16le')
            found.add(item['key'])
    if found != set(strings):
        raise ValueError('Missing version strings: ' + ', '.join(sorted(set(strings) - found)))
    payload = serialize_version_info(root)
    if len(payload) > capacity:
        raise ValueError('Version strings exceed reserved PE resource capacity')
    output = bytearray(original)
    output[start:start + capacity] = payload + b'\0' * (capacity - len(payload))
    struct.pack_into('<I', output, data_entry + 4, len(payload))
    # Verify every byte outside the version payload and its size field before returning.
    cursor = 0
    for span_start, span_end in sorted(((start, start + capacity), (data_entry + 4, data_entry + 8))):
        if original[cursor:span_start] != output[cursor:span_start]:
            raise ValueError('Non-version executable bytes changed')
        cursor = max(cursor, span_end)
    if original[cursor:] != output[cursor:] or len(original) != len(output):
        raise ValueError('Executable size or non-version bytes changed')
    actual = pe_resources(output)
    if set(actual) != set(resources):
        raise ValueError('Resource inventory changed')
    for other, (other_start, size, _) in resources.items():
        if other != key:
            new_start, new_size, _ = actual[other]
            if (other_start, size) != (new_start, new_size) or original[other_start:other_start + size] != output[new_start:new_start + new_size]:
                raise ValueError('Non-version resource changed')
    new_start, new_size, _ = actual[key]
    if parse_version_info(output[new_start:new_start + new_size]) != root:
        raise ValueError('Version resource did not round-trip')
    return bytes(output)


def version_patch_record(original, patched, strings):
    return {'kind': 'pe-existing-version-strings-v1', 'strings': dict(sorted(strings.items())),
            'originalSha256': sha(original), 'resultSha256': sha(patched),
            'allowedResourceTypes': [VERSION_RESOURCE], 'byteLengthUnchanged': len(original) == len(patched)}


def patch_version_strings(path, strings):
    path = Path(path)
    original = path.read_bytes()
    patched = replace_pe_version_strings(original, strings)
    path.write_bytes(patched)
    return version_patch_record(original, patched, strings)


def png_pixels(data):
    """Decode non-interlaced PNG pixels so AAPT's lossless PNG rewrite is harmless."""
    import zlib
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('Not a PNG')
    offset, compressed, palette, transparency = 8, bytearray(), b'', b''
    width = height = depth = color = None
    while offset < len(data):
        size, = struct.unpack_from('>I', data, offset)
        kind, chunk = data[offset + 4:offset + 8], data[offset + 8:offset + 8 + size]
        if offset + 12 + size > len(data) or zlib.crc32(kind + chunk) & 0xffffffff != struct.unpack_from('>I', data, offset + 8 + size)[0]:
            raise ValueError('Invalid PNG chunk')
        if kind == b'IHDR':
            width, height, depth, color, compression, filtering, interlace = struct.unpack('>IIBBBBB', chunk)
            if not 0 < width <= 4096 or not 0 < height <= 4096 or compression or filtering or interlace:
                raise ValueError('Unsupported PNG dimensions or interlacing')
        elif kind == b'IDAT': compressed.extend(chunk)
        elif kind == b'PLTE': palette = chunk
        elif kind == b'tRNS': transparency = chunk
        offset += 12 + size
        if kind == b'IEND': break
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
    if not channels or depth not in (1, 2, 4, 8) or (color not in (0, 3) and depth != 8):
        raise ValueError('Unsupported PNG format')
    stride = (width * channels * depth + 7) // 8
    bpp = max(1, (channels * depth + 7) // 8)
    raw = zlib.decompress(compressed)
    if len(raw) != (stride + 1) * height:
        raise ValueError('Invalid PNG scanlines')
    previous, rgba = bytearray(stride), bytearray()
    for y in range(height):
        filter_type = raw[y * (stride + 1)]
        row = bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for x in range(stride):
            a = row[x - bpp] if x >= bpp else 0
            b, c = previous[x], previous[x - bpp] if x >= bpp else 0
            if filter_type == 1: predictor = a
            elif filter_type == 2: predictor = b
            elif filter_type == 3: predictor = (a + b) // 2
            elif filter_type == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                predictor = a if pa <= pb and pa <= pc else b if pb <= pc else c
            elif filter_type == 0: predictor = 0
            else: raise ValueError('Invalid PNG filter')
            row[x] = (row[x] + predictor) & 255
        for x in range(width):
            if depth < 8:
                sample = (row[x * depth // 8] >> (8 - depth - x * depth % 8)) & ((1 << depth) - 1)
            else: sample = row[x * channels]
            if color == 6: pixel = row[x * 4:x * 4 + 4]
            elif color == 2:
                rgb = row[x * 3:x * 3 + 3]
                alpha = 0 if transparency and tuple(rgb) == struct.unpack('>HHH', transparency) else 255
                pixel = [*rgb, alpha]
            elif color == 3:
                rgb = palette[sample * 3:sample * 3 + 3]
                if len(rgb) != 3: raise ValueError('Missing PNG palette entry')
                pixel = [*rgb, transparency[sample] if sample < len(transparency) else 255]
            else:
                gray = sample * 255 // ((1 << depth) - 1)
                alpha = row[x * 2 + 1] if color == 4 else 0 if transparency and sample == struct.unpack('>H', transparency)[0] else 255
                pixel = [gray, gray, gray, alpha]
            rgba.extend(pixel if pixel[3] else [0, 0, 0, 0])
        previous = row
    return struct.pack('>II', width, height) + bytes(rgba)


def verify_android_icons(root, apk, aapt):
    """Resolve Android's optimized resource names and inspect actual APK icons."""
    import re
    import subprocess
    import zipfile
    root = Path(root)
    def dump(*arguments):
        return subprocess.run([str(aapt), 'dump', *arguments], capture_output=True, text=True, check=True, timeout=90).stdout
    listing = dump('--values', 'resources', str(apk))
    config, resources, ids = None, {}, {}
    lines = listing.splitlines()
    for i, line in enumerate(lines):
        match = re.search(r'^\s*config ([^:]*):', line)
        if match: config = match[1]
        match = re.search(r'^\s*resource (0x[0-9a-f]+) [^\s:]+:mipmap/(ic_launcher(?:_foreground|_round)?):', line)
        if match:
            resource_id, name = match.groups()
            path = re.search(r'\(string\d*\) "([^"]+)"', lines[i + 1] if i + 1 < len(lines) else '')
            if not path: raise ValueError('Android icon resource is not a file')
            if (config, name) in resources: raise ValueError('Duplicate Android icon resource')
            resources[config, name] = path[1]
            ids[name] = resource_id
    background = re.search(r'^\s*resource (0x[0-9a-f]+) [^\s:]+:color/ic_launcher_background:.* d=(0x[0-9a-f]+)', listing, re.M)
    expected_color = re.search(r'<color name="ic_launcher_background">(#[0-9A-Fa-f]{6})</color>',
                               (root / 'mobile/android/app/src/main/res/values/ic_launcher_background.xml').read_text())[1]
    if not background or int(background[2], 16) != int('ff' + expected_color[1:], 16):
        raise ValueError('Stale Android adaptive icon background')
    densities = ('mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi')
    expected_keys = {(density, name) for density in densities for name in ('ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground')}
    expected_keys |= {('anydpi-v26', name) for name in ('ic_launcher', 'ic_launcher_round')}
    if set(resources) != expected_keys:
        raise ValueError('Android launcher icon density inventory differs')
    with zipfile.ZipFile(apk) as archive:
        for (density, name), member in resources.items():
            if density == 'anydpi-v26':
                xml = dump('xmltree', str(apk), member)
                if 'E: adaptive-icon' not in xml or not re.search(r'E: background[^\n]*\n\s*A: android:drawable[^=]*=@' + background[1] + r'\b', xml):
                    raise ValueError('Android adaptive icon background reference differs')
                if not re.search(r'E: foreground[^\n]*\n\s*A: android:drawable[^=]*=@' + ids['ic_launcher_foreground'] + r'\b', xml):
                    raise ValueError('Android adaptive icon foreground reference differs')
            else:
                source = root / f'mobile/android/app/src/main/res/mipmap-{density}/{name}.png'
                if png_pixels(source.read_bytes()) != png_pixels(archive.read(member)):
                    raise ValueError('Android packaged launcher icon differs: ' + density + '/' + name)
    manifest = dump('xmltree', str(apk), 'AndroidManifest.xml')
    for attribute, icon in (('icon', 'ic_launcher'), ('roundIcon', 'ic_launcher_round')):
        if not re.search(r'A: android:' + attribute + r'\([^)]*\)=@' + ids[icon] + r'\b', manifest):
            raise ValueError('Android manifest launcher icon reference differs')
    return {'rasterCount': 15, 'adaptiveCount': 2, 'background': expected_color.upper()}
