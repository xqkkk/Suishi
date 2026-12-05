#!/usr/bin/env node
'use strict';
// No production defaults, auto-start job or legacy cleanup plan compatibility.
const fs = require('node:fs'), path = require('node:path');
const Metadata = require('../shared/desktop-routine-metadata'), Atomic = require('../shared/desktop-daily-routine-consolidation'), Guard = require('./migrate-native-diary');
function optionsFor(argv) {
    const result = {}, flags = { '--storage': 'storagePath', '--plan': 'planPath', '--preferences': 'preferencesPath', '--expected-sha': 'expectedStorageSHA' };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--apply' || argv[i] === '--audit') { result[argv[i].slice(2)] = true; continue; }
        if (!flags[argv[i]] || !argv[i + 1] || argv[i + 1].startsWith('--')) throw Error('INVALID_ARGUMENT'); result[flags[argv[i]]] = argv[++i];
    }
    if (!result.storagePath || !result.planPath || result.apply && result.audit) throw Error('EXPLICIT_STORAGE_AND_PLAN_REQUIRED');
    result.storagePath = path.resolve(result.storagePath); result.planPath = path.resolve(result.planPath);
    result.preferencesPath = path.resolve(result.preferencesPath || path.join(path.dirname(result.storagePath), 'ui-preferences.json'));
    if (result.storagePath === result.planPath || result.storagePath === result.preferencesPath || result.planPath === result.preferencesPath) throw Error('PATHS_MUST_BE_DISTINCT');
    return result;
}
function run(options, dependencies = {}) {
    if (options.audit) {
        const stat = fs.lstatSync(options.storagePath); if (!stat.isFile() || stat.isSymbolicLink()) throw Error('UNSAFE_INPUT_FILE');
        const before = fs.readFileSync(options.storagePath), plan = Metadata.buildPlan(JSON.parse(before));
        if (Metadata.sha(fs.readFileSync(options.storagePath)) !== Metadata.sha(before)) throw Error('SOURCE_CHANGED_DURING_AUDIT');
        plan.snapshot = { storageSha256: Metadata.sha(before), auditedAt: new Date().toISOString() };
        Atomic.privateJson(options.planPath, plan, true);
        return { status: 'audited', kind: Metadata.KIND, storageSha256: Metadata.sha(before), planSha256: Metadata.sha(fs.readFileSync(options.planPath)), summary: plan.summary, excluded: plan.excluded, table: plan.table, category: plan.category };
    }
    const context = Metadata.prepare(options);
    return options.apply ? Metadata.commit(options, context, { ...dependencies, assertStopped: () => Guard.assertStopped(dependencies.getCommands) }) : context.report;
}
module.exports = { optionsFor, run };
if (require.main === module) {
    try { console.log(JSON.stringify(run(optionsFor(process.argv.slice(2))))); }
    catch (error) { console.error(JSON.stringify({ ok: false, error: error.code || (/quit Chronicle/.test(error.message) ? 'CHRONICLE_MUST_BE_STOPPED' : error.message) })); process.exitCode = 1; }
}
