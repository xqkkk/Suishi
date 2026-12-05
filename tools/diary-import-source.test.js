'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Source = require('../shared/diary-import-source');
// Exercise the pre-native capability path explicitly, rather than treating the
// continually updated Android bundle as if it were a permanently old client.
const legacyContext = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared/sync-model.js'), 'utf8'), legacyContext);
const LegacyModel = legacyContext.CalendarSyncModel;

function payload() {
    return { version: 1, sourceApp: '一本日记', batchId: 'synthetic-batch', recordId: 'synthetic-42',
        record: { id: 42, title: '测试标题 🌱', text: '第一行\r\n第二行', originalFlag: false,
            unknown: { zero: 0, empty: '', optional: null, list: ['中文', 'e\u0301', '🙂'] } },
        presentation: [{ label: '天气', value: '晴' }, { label: '来源', value: '合成测试' }],
        assets: [{ originalName: 'sample.jpeg', mime: 'image/png', sha256: 'synthetic-only' }] };
}

function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return ((crc ^ -1) >>> 0).toString(16).padStart(8, '0');
}

function rawCapsule(bytes) {
    return '\n\n<!-- ChronicleSource:v1:' + bytes.toString('base64') + ':' + crc32(bytes) + ' -->';
}

test('Unicode、CRLF与正文首尾空白原样往返，原记录完整保留', () => {
    const body = '  标题之外的正文 🌱\r\n\r\n第二行\n  ';
    const original = payload();
    const content = Source.pack(body, original);
    const parsed = Source.unpack(content);
    assert.equal(parsed.body, body);
    assert.deepEqual(parsed.source, original);
    assert.equal(parsed.body + parsed.capsule, content);
    assert.match(parsed.capsule, /^\n\n<!-- ChronicleSource:v1:[A-Za-z0-9+/]+=*:[a-f0-9]{8} -->$/);
    assert.equal(JSON.stringify(original), JSON.stringify(payload()), 'pack不能改动调用方对象');
});

test('空正文可以携带记录，替换正文逐字保留整个原capsule', () => {
    const content = Source.pack('', payload());
    assert.equal(Source.unpack(content).body, '');
    // Uppercase CRC is valid and must not be normalized when the body changes.
    const original = content.replace(/([0-9a-f]{8}) -->$/, (_, checksum) => checksum.toUpperCase() + ' -->');
    const source = Source.unpack(original);
    const replaced = Source.replaceBody(original, '\r\n新正文  ');
    assert.equal(replaced, '\r\n新正文  ' + source.capsule);
    assert.equal(Source.unpack(replaced).capsule, source.capsule);
    assert.equal(Source.replaceBody('普通旧日记', '修改后'), '修改后');
});

test('CRC篡改、非法JSON/字段、非UTF8与末尾多余字符都不隐藏任何原文', () => {
    const content = Source.pack('正文', payload());
    const alteredChecksum = content.replace(/:[0-9a-f]{8} -->$/, ':00000000 -->');
    const wrong = { ...payload(), version: 2 };
    const cases = [alteredChecksum, content + '\n', content.slice(0, -2),
        content.replace('ChronicleSource:v1:', 'ChronicleSource:v2:'),
        'body' + rawCapsule(Buffer.from('{invalid json')),
        'body' + rawCapsule(Buffer.from(JSON.stringify(wrong))),
        'body' + rawCapsule(Buffer.from([0xff, 0xfe, 0x80]))];
    for (const invalid of cases) {
        assert.deepEqual(Source.unpack(invalid), { body: invalid, source: null, capsule: '' });
    }
    const marker = alteredChecksum.indexOf('\n\n<!-- ChronicleSource:');
    const tail = alteredChecksum.slice(marker);
    assert.equal(Source.replaceBody(alteredChecksum, '修改正文'), '修改正文' + tail, '坏CRC尾块不得被静默丢弃');
    assert.equal(Source.replaceBody(alteredChecksum, '修改正文' + tail), '修改正文' + tail, '已保留的坏块不得重复附加');
});

test('pack拒绝无效字段和JSON会静默丢失或转换的值', () => {
    const cases = [null, {}, { ...payload(), version: 2 }, { ...payload(), sourceApp: 'other' },
        { ...payload(), batchId: '' }, { ...payload(), recordId: null }, { ...payload(), record: [] },
        { ...payload(), assets: {} }, { ...payload(), presentation: [{ label: '天气', value: 1 }] }];
    for (const value of cases) assert.throws(() => Source.pack('body', value), TypeError);
    for (const value of [undefined, NaN, Infinity, () => {}, new Date(0), 1n]) {
        const source = payload(); source.record.extra = value;
        assert.throws(() => Source.pack('body', source), TypeError);
    }
    const cyclic = payload(); cyclic.record.self = cyclic.record;
    assert.throws(() => Source.pack('body', cyclic), TypeError);
    assert.throws(() => Source.pack(null, payload()), TypeError);
    const numericId = { ...payload(), recordId: 42 };
    assert.equal(Source.unpack(Source.pack('', numericId)).source.recordId, 42);
});

test('payload限制按UTF8字节计，1MiB边界接受、超过拒绝', () => {
    const source = payload(); source.record.padding = '';
    const overhead = Buffer.byteLength(JSON.stringify(source), 'utf8');
    source.record.padding = 'x'.repeat(Source.MAX_PAYLOAD_BYTES - overhead);
    const packed = Source.pack('正文不计入payload限额', source);
    assert.equal(Buffer.byteLength(JSON.stringify(Source.unpack(packed).source), 'utf8'), Source.MAX_PAYLOAD_BYTES);
    source.record.padding += 'x';
    assert.throws(() => Source.pack('', source), RangeError);
    const oversized = rawCapsule(Buffer.from(JSON.stringify(source)));
    assert.equal(Source.unpack(oversized).body, oversized);
    assert.equal(Source.unpack(oversized).source, null);
    source.record.padding = '中'.repeat(Math.ceil(Source.MAX_PAYLOAD_BYTES / 3));
    assert.throws(() => Source.pack('', source), RangeError);
});

test('旧模型normalize与旧式编辑保存保留capsule，即使扩展字段被剥离', () => {
    const doc = LegacyModel.createEmptyDoc();
    const body = 'Synthetic body\r\n第二行';
    const content = Source.pack(body, payload());
    doc.diary.entries.synthetic = { date: '2026-10-1', title: 'Synthetic', content,
        category: '', tags: [], images: [], mood: '', createdAt: 100, updatedAt: 200,
        sourceMetadata: { customField: 'would be stripped' } };
    const normalized = LegacyModel.normalizeDoc(doc);
    assert.equal(normalized.diary.entries.synthetic.sourceMetadata, undefined);
    assert.equal(normalized.diary.entries.synthetic.content, content);
    const entry = LegacyModel.listDiaryEntries(normalized)[0];
    LegacyModel.saveDiaryEntry(normalized, { id: entry.id, date: entry.date, title: 'Edited',
        content: entry.content, category: entry.category, tags: entry.tags, images: entry.images });
    const finalContent = normalized.diary.entries.synthetic.content;
    assert.equal(finalContent, content);
    assert.deepEqual(Source.unpack(finalContent).source, payload());
});

test('metadataRows只读取presentation字符串行，返回独立对象', () => {
    const source = payload();
    source.presentation.push({ label: 'invalid', value: 3 }, { value: 'missing label' });
    source.record.presentation = [{ label: '禁止推断', value: '不展示' }];
    const rows = Source.metadataRows(source);
    assert.deepEqual(rows, [{ label: '天气', value: '晴' }, { label: '来源', value: '合成测试' }]);
    rows[0].value = 'changed';
    assert.equal(source.presentation[0].value, '晴');
    assert.deepEqual(Source.metadataRows(null), []);
    assert.deepEqual(Source.metadataRows({ record: { weather: '晴' } }), []);
});

test('浏览器UMD无Buffer时生成与Node一致的UTF8/Base64 capsule', () => {
    const code = fs.readFileSync(path.join(__dirname, '../shared/diary-import-source.js'), 'utf8');
    const context = vm.createContext({ TextEncoder, TextDecoder,
        btoa: value => Buffer.from(value, 'binary').toString('base64'),
        atob: value => Buffer.from(value, 'base64').toString('binary') });
    vm.runInContext(code, context);
    context.payloadJson = JSON.stringify(payload());
    const browserPacked = vm.runInContext("ChronicleDiarySource.pack('浏览器 🌱\\r\\n', JSON.parse(payloadJson))", context);
    assert.equal(browserPacked, Source.pack('浏览器 🌱\r\n', payload()));
    const browserParsed = vm.runInContext('ChronicleDiarySource.unpack(' + JSON.stringify(browserPacked) + ')', context);
    assert.deepEqual(JSON.parse(JSON.stringify(browserParsed.source)), payload());
});
