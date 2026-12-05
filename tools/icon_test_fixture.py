"""Small synthetic PE fixture for offline icon/release tests; never distributed."""
import struct


def _version_node(key, value=b'', kind=1, children=()):
    # Independent of icon_resources: the documented VS_VERSIONINFO layout, as in Electron's electron.exe.
    output = bytearray(6) + key.encode('utf-16le') + b'\0\0'
    while len(output) % 4: output.append(0)
    output += value
    for child in children:
        while len(output) % 4: output.append(0)
        output += child
    struct.pack_into('<HHH', output, 0, len(output), len(value) // 2 if kind == 1 else len(value), kind)
    return bytes(output)


VERSION_STRINGS = (('CompanyName', 'Synthetic Runtime Inc.'), ('FileDescription', 'Electron'), ('FileVersion', '44.4.5'),
                   ('InternalName', 'electron.exe'), ('LegalCopyright', 'Synthetic copyright notice'),
                   ('OriginalFilename', 'electron.exe'), ('ProductName', 'Electron'), ('ProductVersion', '44.4.5'))


def synthetic_version_info():
    table = _version_node('040904b0', children=[_version_node(key, (value + '\0').encode('utf-16le')) for key, value in VERSION_STRINGS])
    fixed = struct.pack('<13I', 0xfeef04bd, 0x10000, 44 << 16 | 4, 5 << 16, 44 << 16 | 4, 5 << 16, 0x3f, 0, 4, 1, 0, 0, 0)
    translation = _version_node('Translation', struct.pack('<HH', 0x409, 0x4b0), kind=0)
    return _version_node('VS_VERSION_INFO', fixed, kind=0, children=[
        _version_node('StringFileInfo', children=[table]), _version_node('VarFileInfo', children=[translation])])


def synthetic_pe():
    group = struct.pack('<HHH', 0, 1, 4)
    payloads = []
    for i, (dimension, capacity) in enumerate([(16,1320),(32,5160),(48,11560),(256,18963)], 1):
        w = dimension % 256
        group += struct.pack('<BBBBHHIH', w, w, 0, 0, 1, 32, capacity, i)
        payloads.append(((3, i, 1033), bytes([i]) * capacity))
    payloads += [((14,1,1033),group), ((16,1,1033), synthetic_version_info())]
    tree = {}
    for keys, data in payloads:
        branch = tree
        for key in keys[:-1]:
            branch = branch.setdefault(key,{})
        branch[keys[-1]] = data
    resources = bytearray()
    pending = []
    def directory(branch):
        position = len(resources)
        resources.extend(b'\0' * (16 + len(branch)*8))
        struct.pack_into('<HH',resources,position+12,0,len(branch))
        for i,(key, value) in enumerate(sorted(branch.items())):
            if isinstance(value,dict):
                target = directory(value) | 0x80000000
            else:
                target = len(resources)
                resources.extend(b'\0'*16)
                pending.append((target,value))
            struct.pack_into('<II',resources,position+16+i*8,key,target)
        return position
    directory(tree)
    for entry,value in pending:
        while len(resources)%4:resources.append(0)
        offset = len(resources)
        resources.extend(value)
        struct.pack_into('<IIII',resources,entry,4096+offset,len(value),0,0)
    resource_size = len(resources)
    while len(resources)%512:resources.append(0)
    header = bytearray(512)
    header[:2]=b'MZ';struct.pack_into('<I',header,60,128)
    header[128:132]=b'PE\0\0';struct.pack_into('<HH',header,132,0x8664,1)
    struct.pack_into('<H',header,148,240)
    opt=152;struct.pack_into('<H',header,opt,0x20b)
    struct.pack_into('<II',header,opt+112+16,4096,resource_size)
    struct.pack_into('<8sIIII',header,opt+240,b'.rsrc\0\0\0',resource_size,4096,len(resources),512)
    return bytes(header+resources)
