#!/usr/bin/env node
'use strict';
const path = require('node:path');
const Migration = require('../shared/desktop-daily-routine-consolidation'), Guard = require('./migrate-native-diary');
const ROOT = path.resolve(__dirname, '..');
function optionsFor(argv) {
    const result = { storagePath: path.join(ROOT, 'calendar_storage.json'), planPath: path.join(ROOT, '.mac-build/daily-routine-consolidation/final-plan.private.json') };
    const flags = { '--storage': 'storagePath', '--plan': 'planPath', '--preferences': 'preferencesPath', '--expected-sha': 'expectedStorageSHA' };
    for (let i = 0; i < argv.length; i++) { if (argv[i] === '--apply') { result.apply = true; continue; } if (!flags[argv[i]] || !argv[i + 1] || argv[i + 1].startsWith('--')) throw Error('INVALID_ARGUMENT'); result[flags[argv[i]]] = argv[++i]; }
    result.storagePath = path.resolve(result.storagePath); result.planPath = path.resolve(result.planPath); result.preferencesPath = path.resolve(result.preferencesPath || path.join(path.dirname(result.storagePath), 'ui-preferences.json'));
    return result;
}
function run(options, dependencies = {}) {
    const context = Migration.prepare(options);
    return options.apply ? Migration.commit(options, context, { ...dependencies, assertStopped: () => Guard.assertStopped(dependencies.getCommands) }) : context.report;
}
module.exports = { optionsFor, run };
if (require.main === module) {
    try { const result = run(optionsFor(process.argv.slice(2))); console.log(JSON.stringify(result)); }
    catch (error) { console.error(JSON.stringify({ ok: false, error: error.code || (/quit Chronicle/.test(error.message) ? 'CHRONICLE_MUST_BE_STOPPED' : error.message) })); process.exitCode = 1; }
}
