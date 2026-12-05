'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { startMacUsageCapture, startWindowsUsageCapture, validSample } = require('../shared/desktop-usage-capture');

function harness(options = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const writes = [];
  child.stdin = new EventEmitter(); child.stdin.writable = true;
  child.stdin.write = line => {
    const data = JSON.parse(line); writes.push(data);
    if (data.command === 'stop') queueMicrotask(() => child.emit('close', 0));
  };
  child.kill = () => child.emit('close', 0);
  const monitor = new EventEmitter();
  monitor.getSystemIdleState = () => options.initialState || 'active';
  monitor.getSystemIdleTime = () => options.idleSeconds || 0;
  const samples = [], statuses = [];
  const capture = (options.platform === 'win32' ? startWindowsUsageCapture : startMacUsageCapture)({ helperPath: '/fixture/helper', powerMonitor: monitor,
    spawn: () => child, now: () => 20000, monotonicNow: () => 2000,
    captureTitles: options.captureTitles === true, onSample: s => samples.push(s), onStatus: s => statuses.push(s) });
  const write = message => child.stdout.write(JSON.stringify(message) + '\n');
  return { capture, write, child, monitor, samples, statuses, writes };
}
function sample(override = {}) {
  return { type: 'sample', timestamp: 10000, monotonicMs: 1000, idleSeconds: 0,
    app: { name: 'Synthetic App', bundleId: 'test.synthetic', pid: 42 },
    displayState: 'unknown', systemState: 'awake', titlePermission: 'not-requested', ...override };
}

test('native sample validation rejects malformed fields without affecting future samples', async () => {
  const h = harness();
  h.child.stdout.write('not json\n'); h.write(sample({ app: null })); h.write(sample({ timestamp: 'yesterday' }));
  h.write(sample());
  assert.equal(h.samples.length, 1); assert.equal(h.samples[0].monotonicMs, 2000);
  assert.equal(validSample(sample({ displayState: 'idle' })), false);
  await h.capture.stop();
});

test('idle is independent from display power and lock state', async () => {
  const h = harness(); h.write(sample({ idleSeconds: 1000 }));
  assert.equal(h.samples[0].displayState, 'unknown'); assert.equal(h.samples[0].locked, false);
  h.write(sample({ displayState: 'off', idleSeconds: 1 }));
  assert.equal(h.samples[1].displayState, 'off'); assert.equal(h.samples[1].idleSeconds, 1);
  await h.capture.stop();
});

test('initial locked state, lock/unlock and suspend/resume use explicit OS events', async () => {
  const h = harness({ initialState: 'locked' }); h.write(sample());
  assert.equal(h.samples.at(-1).locked, true);
  h.monitor.emit('unlock-screen'); assert.equal(h.samples.at(-1).locked, false);
  h.monitor.emit('suspend'); assert.equal(h.samples.at(-1).systemState, 'sleeping');
  h.write(sample()); assert.equal(h.samples.at(-1).systemState, 'sleeping');
  h.monitor.getSystemIdleState = () => 'active';
  h.monitor.emit('resume'); assert.equal(h.samples.at(-1).systemState, 'awake');
  h.monitor.emit('lock-screen'); assert.equal(h.samples.at(-1).reason, 'lock-screen');
  const count = h.samples.length; await h.capture.stop(); h.monitor.emit('unlock-screen');
  assert.equal(h.samples.length, count); assert.equal(h.monitor.listenerCount('lock-screen'), 0);
});

test('title capture is opt-in, denied permission preserves basic data, prompt is explicit', async () => {
  const h = harness(); h.write({ type: 'ready' });
  assert.equal(h.capture.requestTitlePermission(), false);
  h.write(sample({ windowTitle: 'Private synthetic title' })); assert.equal(h.samples[0].windowTitle, undefined);
  h.capture.configure({ captureTitles: true });
  h.write(sample({ titlePermission: 'denied' }));
  assert.equal(h.samples.at(-1).app.bundleId, 'test.synthetic');
  assert.equal(h.statuses.at(-1).titlePermission, 'denied');
  assert.equal(h.writes.some(x => x.command === 'request-title-permission'), false);
  h.write(sample({ titlePermission: 'denied', windowTitle: 'Must not escape while denied' }));
  assert.equal(h.samples.at(-1).windowTitle, undefined);
  assert.equal(h.capture.requestTitlePermission(), true);
  assert.equal(h.writes.at(-1).command, 'request-title-permission');
  h.write(sample({ titlePermission: 'granted', windowTitle: 'Synthetic title' }));
  assert.equal(h.samples.at(-1).windowTitle, 'Synthetic title');
  h.write(sample({ titlePermission: 'granted', idleSeconds: 181, windowTitle: 'Must not escape while idle' }));
  assert.equal(h.samples.at(-1).windowTitle, undefined);
  h.monitor.emit('lock-screen'); assert.equal(h.samples.at(-1).windowTitle, undefined);
  h.capture.configure({ captureTitles: false }); h.write(sample({ windowTitle: 'No longer enabled' }));
  assert.equal(h.samples.at(-1).windowTitle, undefined);
  await h.capture.stop();
});

test('split UTF-8 JSON is decoded safely, stderr is drained and final sample is accepted', async () => {
  const h = harness(); const json = Buffer.from(JSON.stringify(sample({ app: { name: '合成应用', bundleId: 'test.synthetic' } })) + '\n');
  const at = json.indexOf(Buffer.from('合')) + 1;
  h.child.stdout.write(json.subarray(0, at)); h.child.stdout.write(json.subarray(at));
  assert.equal(h.samples[0].app.name, '合成应用');
  const stop = h.capture.stop(); h.write(sample({ reason: 'stop', timestamp: 25000 }));
  await stop; assert.equal(h.samples.at(-1).reason, 'stop');
  assert.equal(h.statuses.at(-1).state, 'stopped');
});


test('Windows native session/power samples remain authoritative, including parent lock events', async () => {
  const h = harness({ platform: 'win32', captureTitles: true }); h.write({type:'ready'});
  h.write(sample({ locked:true,lockStateKnown:true,titlePermission:'granted',windowTitle:'SUPPRESSED' }));
  assert.equal(h.samples.at(-1).locked,true); assert.equal(h.samples.at(-1).windowTitle,undefined);
  h.write(sample({ locked:false,lockStateKnown:true,titlePermission:'granted',windowTitle:'Synthetic title' }));
  assert.equal(h.samples.at(-1).locked,false);assert.equal(h.samples.at(-1).windowTitle,'Synthetic title');
  h.monitor.emit('lock-screen');assert.equal(h.samples.at(-1).locked,true);assert.equal(h.samples.at(-1).windowTitle,undefined);
  h.monitor.emit('unlock-screen');assert.equal(h.samples.at(-1).locked,false);
  h.write(sample({ locked:false,lockStateKnown:true,systemState:'sleeping',titlePermission:'granted',windowTitle:'SUPPRESSED' }));
  assert.equal(h.samples.at(-1).systemState,'sleeping');assert.equal(h.samples.at(-1).windowTitle,undefined);
  h.write(sample({ locked:false,lockStateKnown:true,displayState:'off',titlePermission:'granted',windowTitle:'SUPPRESSED' }));
  assert.equal(h.samples.at(-1).displayState,'off');assert.equal(h.samples.at(-1).windowTitle,undefined);
  await h.capture.stop();
});

test('Windows startup never prompts, and disabling titles immediately strips helper output', async () => {
  const h=harness({platform:'win32',captureTitles:true});h.write({type:'ready'});
  assert.equal(h.writes.some(x=>x.command==='request-title-permission'),false);
  h.write(sample({titlePermission:'granted',windowTitle:'Synthetic title'}));assert.equal(h.statuses.at(-1).titlePermission,'granted');
  h.capture.configure({captureTitles:false});h.write(sample({titlePermission:'granted',windowTitle:'SUPPRESSED'}));assert.equal(h.samples.at(-1).windowTitle,undefined);
  assert.equal(h.capture.requestTitlePermission(),false);await h.capture.stop();
});
