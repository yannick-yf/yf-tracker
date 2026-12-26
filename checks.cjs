const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
assert.ok(!/localStorage|fetch\(|XMLHttpRequest/.test(script));
assert.ok(fs.readFileSync(path.join(__dirname, 'review-store.js'), 'utf8').includes("'yf-tracker-v2'"));

const nodes = new Map();
const listeners = new Map();
function nodeFor(id) {
    if (!nodes.has(id)) {
        nodes.set(id, {
            value: '', textContent: '', innerHTML: '', hidden: false, open: false, style: {},
            classList: { remove() { }, add() { } }, setAttribute() { }, addEventListener() { },
            showModal() { this.open = true; }, close() { this.open = false; }
        });
    }
    return nodes.get(id);
}
const context = vm.createContext({
    document: { getElementById: nodeFor, querySelector() { return null; }, addEventListener(type, listener) { listeners.set(type, listener); } },
    window: { scrollTo() { }, addEventListener() { } },
    setTimeout() { return 1; }, clearTimeout() { }, setInterval() { return 1; }, clearInterval() { }
});
vm.runInContext(fs.readFileSync(path.join(__dirname, 'review-store.js'), 'utf8'), context);
vm.runInContext(script, context);
// Production starts without demo data; these checks exercise the demo catalog explicitly.
vm.runInContext('state.demo = true', context);
const api = vm.runInContext('({state, configuration, selectedEquipment, draftFor, workoutEntries, historyFor, referenceFor, elsewhereFor, pruneIdleDraftDates, repairState, repairBundle, loadConfirmed, formatSets, finish, finishSample, loadOptionHTML, closeSheet, completeSet, timer, stopTimer, guidanceFor, knownExercise, legacyWorkout, hasAnyDraftEntries, importBackup, reviewDraft})', context);
const backup = require('./review-store.js');
const catalogBefore = vm.runInContext('JSON.stringify(equipmentCatalog)', context);
const json = value => JSON.parse(JSON.stringify(value));
const checks = [];

function reset(session = 'upper-a', venue = 'ttl') {
    api.state.session = session;
    api.state.venue = venue;
    api.state.drafts.clear();
    api.state.draftItems.clear();
    api.state.draftDates.clear();
    api.state.equipment.clear();
    api.state.custom.clear();
    api.state.customExercises.clear(); api.state.pairs.clear(); api.state.substitutions.clear(); api.state.skipped.clear(); api.state.mappings.clear(); api.state.notes.clear(); api.state.archive = null;
    api.state.history.clear();
    api.state.workouts = [];
    api.state.sampleSessions = 0;
    api.stopTimer();
}
function itemFor(key) {
    return api.configuration().find(item => item.key === key);
}
function entered(weight, reps, rir = '', done = false) {
    return { weight: String(weight), reps: String(reps), rir: String(rir), done };
}
function putSet(item, index, entry, equipment = api.selectedEquipment(item)) {
    Object.assign(api.draftFor(item, equipment)[index], entry);
}
function check(name, run) {
    reset();
    run();
    assert.equal(vm.runInContext('JSON.stringify(equipmentCatalog)', context), catalogBefore);
    checks.push(name);
}

check('Save valid unticked rows with checked rows', () => {
    const item = itemFor('pulldown');
    putSet(item, 0, entered(70, 9, 1, true));
    putSet(item, 1, entered(70, 8, 2));
    api.finishSample();
    assert.deepEqual(json(api.state.workouts[0].exercises[0].sets), [
        { weight: 70, reps: 9, rir: 1 }, { weight: 70, reps: 8, rir: 2 }
    ]);
});

check('Incomplete rows prevent saving without clearing any draft', () => {
    const item = itemFor('pulldown');
    putSet(item, 0, entered(70, 9, 1, true));
    putSet(item, 1, entered(72, ''));
    const before = JSON.stringify([...api.state.drafts]);
    api.finishSample();
    assert.equal(api.state.workouts.length, 0);
    assert.equal(JSON.stringify([...api.state.drafts]), before);
    assert.equal(nodeFor('sheet-title').textContent, 'Review incomplete sets');
});

check('Finish includes sets from alternate equipment and clears only saved drafts', () => {
    const item = itemFor('pulldown');
    const original = api.selectedEquipment(item);
    putSet(item, 0, entered(70, 9, 1), original);
    const alternate = { ...original, id: 'test-stack', name: 'Other stack', previous: null, exerciseKey: item.key };
    api.state.custom.set(alternate.id, alternate);
    api.state.equipment.set('ttl|' + item.key, alternate.id);
    putSet(item, 0, entered(60, 10, 2), alternate);
    api.finishSample();
    assert.equal(api.state.workouts[0].exercises.length, 2);
    assert.deepEqual(json(api.state.workouts[0].exercises.map(exercise => exercise.sets[0].weight)), [70, 60]);
    assert.equal(api.state.history.get(original.id)[0].venue, 'ttl');
    assert.equal(api.state.history.get(alternate.id)[0].sets[0].rir, 2);
    assert.equal(api.workoutEntries().length, 0);
});

check('Shared free-weight references do not share drafts across venues', () => {
    reset('lower-a', 'ttl');
    const ttlItem = itemFor('rdl');
    putSet(ttlItem, 0, entered(80, 6, 2, true));
    api.state.venue = 'bf';
    const basicFitItem = itemFor('rdl');
    assert.equal(api.draftFor(basicFitItem)[0].weight, '');
    putSet(basicFitItem, 0, entered(75, 8, 2));
    api.finishSample();
    assert.equal(api.state.workouts[0].venue, 'bf');
    api.state.venue = 'ttl';
    assert.equal(api.draftFor(ttlItem)[0].weight, '80');
    assert.equal(api.draftFor(ttlItem)[0].done, true);
});

check('Earlier sample workouts and history remain unchanged after subsequent saves', () => {
    const item = itemFor('pulldown');
    putSet(item, 0, entered(70, 8, 2));
    api.finishSample();
    const firstWorkout = JSON.stringify(api.state.workouts[0]);
    const firstRecord = JSON.stringify(api.state.history.get('pulldown-ttl')[0]);
    putSet(item, 0, entered(70, 9, 0));
    api.finishSample();
    assert.equal(JSON.stringify(api.state.workouts[0]), firstWorkout);
    assert.equal(JSON.stringify(api.state.history.get('pulldown-ttl')[1]), firstRecord);
});

check('Unknown conventions cannot be completed or silently assigned', () => {
    reset('upper-b', 'hotel');
    const item = itemFor('preacher');
    const raw = api.selectedEquipment(item);
    assert.equal(raw.kind, 'Unidentified setup');
    assert.equal(api.loadConfirmed(raw), false);
    putSet(item, 0, entered(12.5, 10, 1));
    api.finishSample();
    assert.equal(api.state.workouts.length, 0);
    const confirmed = { ...raw, id: 'preacher-test-per-arm', sourceId: raw.id, kind: 'Plate-loaded', unit: 'kg per arm', previous: null, exerciseKey: item.key };
    assert.equal(api.historyFor(confirmed).length, 0);
    assert.equal(api.loadConfirmed(confirmed), true);
});

check('Known TTL plate machines start with a usable total-plates convention', () => {
    reset('lower-a', 'ttl');
    for (const key of ['glute', 'abBench']) {
        const equipment = api.selectedEquipment(itemFor(key));
        assert.equal(equipment.unit, 'kg total plates');
        assert.equal(api.loadConfirmed(equipment), true);
    }
    reset('upper-c', 'ttl');
    assert.equal(api.selectedEquipment(itemFor('isoRow')).unit, 'kg per arm');
    assert.equal(api.selectedEquipment(itemFor('frontPulldown')).unit, 'kg per arm');
    reset('upper-b', 'ttl');
    assert.equal(api.selectedEquipment(itemFor('shoulderPress')).unit, 'kg per arm');
    assert.equal(api.selectedEquipment(itemFor('lateral')).unit, 'kg per arm');
    for (const key of ['hsTriceps', 'preacher']) assert.equal(api.selectedEquipment(itemFor(key)).unit, 'kg total plates');
    reset('lower-b', 'ttl');
    assert.equal(api.selectedEquipment(itemFor('hack')).unit, 'kg total plates');
    assert.equal(api.selectedEquipment(api.knownExercise('kneelingCurl')).unit, 'kg per arm');
    assert.equal(api.selectedEquipment(itemFor('seatedCurl')).unit, 'kg');
    reset('lower-a', 'ttl');
    assert.equal(api.selectedEquipment(itemFor('belt')).unit, 'kg total plates');
});

check('Both TTL leg days use the weighted jackknife and no oblique machine', () => {
    for (const session of ['lower-a', 'lower-b']) {
        reset(session, 'ttl');
        const keys = api.configuration().map(item => item.key);
        assert.ok(keys.includes('jackknife'));
        assert.ok(!keys.includes('oblique'));
    }
});

check('TTL Lower B uses the seated leg curl and keeps the Oct 6 loads as its reference', () => {
    reset('lower-b', 'ttl');
    const keys = api.configuration().map(item => item.key);
    assert.ok(keys.includes('seatedCurl') && !keys.includes('kneelingCurl'));
    api.state.archive = { app: 'yf-tracker', version: 1, health: [], program: null, workouts: [{ date: '06/10/2026', session: 'Lower B \u00b7 TTL', location: 'ToTheLimitGym', exercises: [
        { name: 'Kneeling leg curl iso-lateral (HS)', sets: [{ weight: 10, reps: 18, rir: 2 }, { weight: 15, reps: 15, rir: 1 }, { weight: 68, reps: 10, rir: 1 }, { weight: 68, reps: 9, rir: 1 }] }] }] };
    const seated = api.selectedEquipment(itemFor('seatedCurl'));
    const reference = api.referenceFor(seated);
    assert.deepEqual(json(reference.record.sets.map(set => [set.weight, set.reps])), [[68, 10], [68, 9]]);
    assert.equal(reference.record.venue, 'ttl');
    const kneeling = api.selectedEquipment({ ...api.knownExercise('kneelingCurl') });
    assert.deepEqual(json(api.historyFor(kneeling).map(record => record.sets.map(set => set.weight))), [[10, 15]]);
});

check('Every exercise offered in the change menu has a definition', () => {
    const missing = vm.runInContext(`(() => { const keys = new Set(); for (const [k, v] of Object.entries(alternatives)) { keys.add(k); v.forEach(x => keys.add(x)); } for (const k of Object.keys(equipmentCatalog)) keys.add(k); return [...keys].filter(k => !knownExercise(k)); })()`, context);
    assert.deepEqual(json(missing), []);
});

check('The stale Oct 10 Lower A is repaired in saved state and in imported files, once', () => {
    const state = [{ date: '09/10/2026', session: 'lower-a', venue: 'ttl', exercises: [] }];
    assert.equal(api.repairState(state)[0].date, '10/10/2026');
    const bundle = { workouts: [{ date: '09/10/2026', session: 'Lower A', exercises: [{ name: 'Oblique crunch machine (HS)', equipment_name: 'Weighted jackknife', sets: [] }, { name: 'Ab bench crunch', sets: [] }] }], tracker_review: { state: { workouts: [{ date: '09/10/2026', session: 'lower-a' }] } } };
    const fixed = json(api.repairBundle(bundle));
    assert.equal(fixed.workouts[0].date, '10/10/2026');
    assert.deepEqual(fixed.workouts[0].exercises.map(exercise => exercise.name), ['Weighted jackknife', 'Ab bench crunch']);
    assert.equal(fixed.tracker_review.state.workouts[0].date, '10/10/2026');
    const withHistory = json(api.repairBundle({ workouts: bundle.workouts.map(workout => ({ ...workout, date: '09/10/2026' })), tracker_review: { state: { workouts: [], history: [['ab-ttl', [{ date: '09/10/2026', session: 'lower-a', sets: [] }, { date: '08/10/2026', session: 'upper-b', sets: [] }]]] } } }));
    assert.deepEqual(withHistory.tracker_review.state.history[0][1].map(record => record.date), ['10/10/2026', '08/10/2026']);
    const other = [{ date: '09/10/2026', session: 'upper-c' }, { date: '09/10/2026', session: 'lower-a' }, { date: '10/10/2026', session: 'lower-a' }];
    assert.equal(api.repairState(other)[1].date, '09/10/2026');
});

check('The optional T-bar row sits in TTL Upper C (after the Iso-Lateral Row) and Upper A (after the close-grip row) only', () => {
    reset('upper-c', 'ttl');
    const keys = api.configuration().map(item => item.key);
    assert.equal(keys.indexOf('tbarRow'), keys.indexOf('isoRow') + 1);
    const equipment = api.selectedEquipment(itemFor('tbarRow'));
    assert.equal(equipment.unit, 'kg total plates');
    assert.equal(api.loadConfirmed(equipment), true);
    reset('upper-a', 'ttl');
    const upperA = api.configuration().map(item => item.key);
    assert.equal(upperA.indexOf('tbarRow'), upperA.indexOf('closeRow') + 1);
    assert.equal(api.selectedEquipment(itemFor('tbarRow')).unit, 'kg total plates');
    for (const session of ['upper-a', 'upper-c']) for (const venue of ['bf', 'home', 'hotel', 'other']) {
        reset(session, venue);
        assert.ok(!api.configuration().some(item => item.key === 'tbarRow'));
    }
    for (const session of ['lower-a', 'lower-b', 'upper-b']) {
        reset(session, 'ttl');
        assert.ok(!api.configuration().some(item => item.key === 'tbarRow'));
    }
    reset('upper-c', 'ttl');
    putSet(itemFor('tbarRow'), 0, entered(40, 12, 2));
    api.finishSample();
    const exported = api.legacyWorkout(api.state.workouts[0]);
    assert.equal(exported.exercises[0].name, 'T-bar row (optionnel)');
});

check('RIR zero, recorded RIR and unknown RIR stay distinct', () => {
    assert.ok(api.formatSets([{ weight: 70, reps: 9, rir: 0 }]).includes('RIR 0'));
    assert.ok(api.formatSets([{ weight: 70, reps: 9, rir: 3 }]).includes('RIR 3'));
    assert.ok(api.formatSets([{ weight: 70, reps: 9, rir: null }]).includes('RIR ?'));
});

check('Load options respect known hardware', () => {
    const plateOptions = api.loadOptionHTML({ kind: 'Plate-loaded' }, 'unconfirmed');
    assert.ok(plateOptions.includes('kg per arm') && plateOptions.includes('kg total plates'));
    assert.ok(!plateOptions.includes('Stack or cable'));
    const stackOptions = api.loadOptionHTML({ kind: 'Weight stack' }, 'kg');
    assert.ok(stackOptions.includes('Stack or cable'));
    assert.ok(!stackOptions.includes('kg per arm'));
});

check('Removing an RIR-only row asks before discarding its value', () => {
    const item = itemFor('pulldown');
    const draft = api.draftFor(item);
    draft[draft.length - 1].rir = '0';
    const button = { dataset: { action: 'remove-set', index: '0' } };
    listeners.get('click')({ target: { closest() { return button; } } });
    assert.equal(nodeFor('sheet-title').textContent, 'Remove this set?');
    assert.equal(draft.length, item.sets);
    assert.equal(draft[draft.length - 1].rir, '0');
    api.closeSheet(false);
});

check('Compact references omit RIR without losing detailed effort data', () => {
    const sets = [{ weight: 70, reps: 9, rir: 0 }];
    assert.equal(api.formatSets(sets, false, false), '70 x 9');
    assert.ok(api.formatSets(sets).includes('RIR 0'));
    assert.equal(sets[0].rir, 0);
});

check('Home sample history uses sample visits, not invented calendar dates', () => {
    reset('upper-b', 'home');
    const equipment = api.selectedEquipment(itemFor('ohp'));
    const reference = api.referenceFor(equipment);
    assert.equal(reference.record.date, 'Sample visit 3');
    assert.equal(reference.record.venue, 'home');
    assert.equal(reference.label, 'Last on this setup');
});

check('A shared free-weight reference names its source, not a fictitious local visit', () => {
    reset('upper-b', 'home');
    const equipment = api.selectedEquipment(itemFor('inclineCurl'));
    const reference = api.referenceFor(equipment);
    assert.equal(reference.label, 'Shared free-weight reference');
    assert.equal(reference.record.venue, 'ttl');
    api.state.history.set(equipment.id, [
        { date: 'New sample', venue: 'ttl', sets: [{ weight: 12.5, reps: 11, rir: 1 }] },
        { date: 'Older sample', venue: 'home', sets: [{ weight: 12.5, reps: 9, rir: 2 }] }
    ]);
    assert.equal(api.referenceFor(equipment).record.venue, 'home');
    assert.equal(api.referenceFor(equipment).label, 'Last on this setup');
});

check('A machine reference never falls back to a different venue', () => {
    const equipment = api.selectedEquipment(itemFor('pulldown'));
    api.state.history.set(equipment.id, [{ date: 'Other venue', venue: 'bf', sets: [{ weight: 66, reps: 9, rir: 1 }] }]);
    assert.equal(api.referenceFor(equipment), null);
});

check('Last time in another venue shows only when the latest performance was elsewhere', () => {
    const item = itemFor('pulldown'), equipment = api.selectedEquipment(item);
    api.state.history.set(equipment.id, [
        { date: '05/10/2026', venue: 'bf', sets: [{ weight: 70, reps: 9, rir: 1 }] },
        { date: '23/09/2026', venue: 'ttl', sets: [{ weight: 66, reps: 9, rir: 1 }] }
    ]);
    assert.equal(api.referenceFor(equipment).record.date, '23/09/2026');
    assert.equal(api.elsewhereFor(item, equipment).venue, 'bf');
    assert.equal(api.elsewhereFor(item, equipment).date, '05/10/2026');
    api.state.venue = 'bf';
    assert.equal(api.referenceFor(equipment).record.date, '05/10/2026');
    assert.equal(api.elsewhereFor(item, equipment), null);
});

check('Demo sample visits keep the other-venue line because they have no dates to compare', () => {
    reset('upper-a', 'bf');
    const item = itemFor('pulldown'), equipment = api.selectedEquipment(item);
    assert.equal(api.referenceFor(equipment).record.venue, 'bf');
    const other = api.elsewhereFor(item, equipment);
    assert.ok(other && other.venue !== 'bf');
});

check('The other-venue rule holds for every venue pair, session and exercise', () => {
    const venues = ['ttl', 'bf', 'home', 'hotel', 'other'], sessions = ['upper-a', 'lower-a', 'upper-b', 'upper-c', 'lower-b', 'v3-upper-a', 'v3-lower-b', 'v3-upper-b', 'v3-upper-c'];
    const sets = [{ weight: 40, reps: 10, rir: 1 }], failures = [];
    let pairs = 0;
    for (const session of sessions) for (const there of venues) for (const here of venues) {
        if (here === there) continue;
        reset(session, there);
        const thereItems = api.configuration();
        reset(session, here);
        for (const item of api.configuration()) {
            const source = thereItems.find(candidate => candidate.key === item.key);
            if (!source) continue;
            reset(session, there);
            const thereEquipment = api.selectedEquipment(source);
            api.state.history.set(thereEquipment.id, [{ date: '05/10/2026', venue: there, sets }]);
            api.state.venue = here;
            const equipment = api.selectedEquipment(item), shown = api.elsewhereFor(item, equipment);
            const label = session + ' ' + item.key + ' ' + there + '->' + here;
            const reference = api.referenceFor(equipment);
            const inBox = reference && reference.record.venue === there && reference.record.date === '05/10/2026';
            if (!inBox && (!shown || shown.venue !== there || shown.date !== '05/10/2026')) failures.push(label + ' missing');
            api.state.history.set(equipment.id, [{ date: '06/10/2026', venue: here, sets }, ...(api.state.history.get(equipment.id) || []).filter(record => record.venue !== here)]);
            if (equipment.id !== thereEquipment.id && api.elsewhereFor(item, equipment)) failures.push(label + ' not hidden after newer local');
            pairs++;
        }
    }
    assert.ok(pairs > 500, 'only ' + pairs + ' combinations tested');
    assert.deepEqual(failures, []);
});

check('A new venue shows the latest performance from anywhere as context only', () => {
    const item = itemFor('pulldown'), equipment = api.selectedEquipment(item);
    api.state.history.set(equipment.id, [{ date: '05/10/2026', venue: 'ttl', sets: [{ weight: 70, reps: 9, rir: 1 }] }]);
    api.state.venue = 'hotel';
    const hotelEquipment = api.selectedEquipment(item);
    const other = api.elsewhereFor(item, hotelEquipment);
    assert.equal(other.venue, 'ttl');
    assert.equal(other.date, '05/10/2026');
    assert.equal(api.referenceFor(hotelEquipment), null);
});

check('Supersets advance partners and start rest only after the pair', () => {
    reset('upper-b', 'ttl');
    const items = api.configuration(), first = items.findIndex(item => item.key === 'inclineCurl'), second = items.findIndex(item => item.key === 'rope');
    putSet(items[first], 0, entered(12.5, 10, 1)); api.completeSet(first, 0);
    assert.equal(api.timer.interval, null);
    assert.equal(api.state.pairs.get('upper-b|ttl|' + items[first].group), 'rope');
    putSet(items[second], 0, entered(35, 10, 1)); api.completeSet(second, 0);
    assert.notEqual(api.timer.interval, null);
});

check('Load guidance follows first-set reps and RIR, not another machine load', () => {
    const item = itemFor('pulldown'), equipment = api.selectedEquipment(item);
    putSet(item, 0, entered(70, 5, 0)); assert.ok(api.guidanceFor(item, equipment).includes('below target'));
    putSet(item, 0, entered(70, 10, 4)); assert.ok(api.guidanceFor(item, equipment).includes('headroom'));
    putSet(item, 0, entered(70, 9, 1)); assert.ok(api.guidanceFor(item, equipment).includes('fits the target'));
});

check('A replacement retains original performed sets at finish', () => {
    const original = itemFor('pulldown'); putSet(original, 0, entered(70, 9, 1));
    const replacement = { ...api.knownExercise('frontPulldown'), slotKey: 'pulldown' };
    api.state.substitutions.set('upper-a|ttl|pulldown', replacement);
    putSet(itemFor('frontPulldown'), 0, entered(35, 10, 1));
    api.finishSample(); assert.equal(api.state.workouts[0].exercises.length, 2);
});

check('Full backups preserve all legacy workout/health/program fields exactly', () => {
    const archive = { app: 'yf-tracker', version: 1, health: [{ date: '01/10/2026', weight: 72.4 }], program: { name: 'v1.7', sessions: [] }, workouts: [{ date: '01/10/2026', session: 'Upper A', location: 'Home', exercises: [{ name: 'Original label', target: '3x8', note: 'Original note', sets: [{ weight: 40, reps: 8, rir: 0 }] }] }] };
    api.state.archive = backup.clone(archive); const result = backup.buildBundle(api.state, api.legacyWorkout);
    assert.deepEqual(result.workouts, archive.workouts); assert.deepEqual(result.health, archive.health); assert.deepEqual(result.program, archive.program);
    const restored = {}; backup.apply(restored, backup.validateBundle(result).tracker_review.state); assert.equal(restored.session, 'upper-a');
});

check('A later conflicting import cannot overwrite existing history', () => {
    const original = { app: 'yf-tracker', health: [], workouts: [{ date: '01/10/2026', session: 'Upper A', exercises: [{ name: 'Lift', sets: [{ weight: 70, reps: 9 }] }] }] };
    const changed = backup.clone(original); changed.workouts[0].exercises[0].sets[0].weight = 999;
    const merged = backup.mergeArchives(original, changed); assert.equal(merged.conflicts.length, 1); assert.deepEqual(merged.archive.workouts, original.workouts);
});

check('Rollback retains newer workouts', () => {
    const previous = { app: 'yf-tracker', health: [], workouts: [{ date: '01/10/2026', session: 'Upper A', exercises: [] }] };
    const current = backup.clone(previous); current.workouts.push({ date: '02/10/2026', session: 'Upper B', exercises: [] });
    assert.deepEqual(backup.rollbackArchive(current, previous).workouts, current.workouts);
});

check('Malformed restore metadata cannot partly mutate current state', () => {
    const invalid = backup.pack(api.state); invalid.drafts = [['bad', { not: 'rows' }]];
    const untouched = { sentinel: true }; assert.throws(() => backup.apply(untouched, invalid)); assert.deepEqual(untouched, { sentinel: true });
});

check('Active drafts cannot be replaced by backup import', () => {
    const item = itemFor('pulldown'); putSet(item, 0, entered(70, 9));
    api.importBackup({ size: 0, text() { throw new Error('Protected draft must stop before reading the file'); } });
    assert.equal(nodeFor('sheet-title').textContent, 'Active drafts protected');
    assert.equal(api.draftFor(item)[0].weight, '70');
    api.closeSheet();
});

check('Note-only drafts receive the same import protection', () => {
    api.state.notes.set('upper-a|ttl|pulldown|pulldown-ttl', 'Seat position 3');
    assert.equal(api.hasAnyDraftEntries(), true);
    api.importBackup({ size: 0, text() { throw new Error('Protected note must stop before reading the file'); } });
    assert.equal(nodeFor('sheet-title').textContent, 'Active drafts protected');
    assert.equal(api.state.notes.values().next().value, 'Seat position 3');
    api.closeSheet();
});

check('Review metadata must match full-history records before restore', () => {
    putSet(itemFor('pulldown'), 0, entered(70, 9)); api.finishSample();
    const bundle = backup.buildBundle(api.state, api.legacyWorkout);
    assert.doesNotThrow(() => backup.validateReviewRecords(bundle, api.legacyWorkout));
    bundle.tracker_review.state.workouts[0].exercises[0].sets[0].weight = 999;
    assert.throws(() => backup.validateReviewRecords(bundle, api.legacyWorkout));
});

check('Recovery activates the incomplete superset partner', () => {
    reset('upper-b', 'ttl');
    const item = itemFor('rope'); putSet(item, 0, entered(35, ''));
    const key = [...api.state.drafts.keys()].find(candidate => candidate.includes('|rope|'));
    api.reviewDraft(key);
    assert.equal(api.state.pairs.get('upper-b|ttl|' + item.group), 'rope');
    assert.ok(nodeFor('exercise-list').innerHTML.includes('data-exercise="rope"'));
});

check('New exports retain seated versus standing OHP identity', () => {
    const seated = { date: '01/01/2099', session: 'upper-b', venue: 'home', exercises: [{ exerciseKey: 'ohp', name: 'Seated barbell OHP', equipmentId: 'seated-home-ohp', equipmentName: 'Seated barbell OHP', unit: 'kg', sets: [{ weight: 35, reps: 7, rir: 2 }] }] };
    assert.equal(api.legacyWorkout(seated).exercises[0].name, 'Seated OHP barbell');
    seated.exercises[0].equipmentName = 'Standing barbell OHP';
    assert.equal(api.legacyWorkout(seated).exercises[0].name, 'Standing OHP barbell');
});

check('Draft dates are separate and survive backup restore', () => {
    reset('lower-a', 'ttl'); api.state.dateISO = '2099-01-01'; putSet(itemFor('rdl'), 0, entered(80, 6, 2));
    api.state.session = 'upper-b'; api.state.dateISO = '2099-01-02'; putSet(itemFor('ohp'), 0, entered(40, 5, 1));
    assert.equal(api.state.draftDates.get('lower-a|ttl'), '2099-01-01');
    assert.equal(api.state.draftDates.get('upper-b|ttl'), '2099-01-02');
    const restored = {}; backup.apply(restored, backup.pack(api.state));
    assert.equal(restored.draftDates.get('lower-a|ttl'), '2099-01-01');
});

check('Idle past draft dates fall back to today and dated drafts are kept', () => {
    reset('lower-a', 'ttl'); api.state.dateISO = '2020-01-01';
    api.configuration().forEach(item => api.draftFor(item));
    assert.equal(api.state.draftDates.get('lower-a|ttl'), '2020-01-01');
    assert.equal(api.pruneIdleDraftDates(), true);
    assert.equal(api.state.draftDates.has('lower-a|ttl'), false);
    assert.notEqual(api.state.dateISO, '2020-01-01');
    reset('lower-a', 'ttl'); api.state.dateISO = '2020-01-01'; putSet(itemFor('rdl'), 0, entered(80, 6, 2));
    api.pruneIdleDraftDates();
    assert.equal(api.state.draftDates.get('lower-a|ttl'), '2020-01-01');
});

check('A canonical session cannot duplicate its same-day historical TTL variant', () => {
    reset('lower-a', 'ttl'); api.state.dateISO = '2099-01-01'; putSet(itemFor('rdl'), 0, entered(80, 6, 2));
    api.state.archive = { app: 'yf-tracker', health: [], workouts: [{ date: '01/01/2099', session: 'Lower A \u00b7 TTL', exercises: [] }] };
    api.finishSample(); assert.equal(api.state.workouts.length, 0);
    assert.equal(api.state.archive.workouts[0].session, 'Lower A \u00b7 TTL');
});

check('Program v3 lists its four workouts in week order, with rest capped at 2:00', () => {
    assert.deepEqual(json(vm.runInContext('programs.v3.sessions', context)), ['v3-upper-a', 'v3-lower-b', 'v3-upper-b', 'v3-upper-c']);
    const arms = ['inclineCurl', 'overhead', 'hammer', 'wristCurl'];
    const expected = {
        'v3-upper-a': { ttl: ['pulldown', 'dips', 'tbarRow', 'bench', 'cableLateral', 'singlePull', 'pecFly'], bf: ['pulldown', 'dips', 'wideRow', 'bench', 'cableLateral', 'singlePull', 'pecFly'] },
        'v3-lower-b': { ttl: ['hack', 'seatedCurl', 'extension', 'splitSquat', 'stiffLeg', 'shrug', 'abBench'], bf: ['hack', 'seatedCurl', 'extension', 'splitSquat', 'stiffLeg', 'shrug', 'jackknife'] },
        'v3-upper-b': { ttl: ['smithPress', 'cableLateral', 'rearCable', 'rearDelt', 'inclineCurl', 'rope', 'hsTriceps', 'preacher'], bf: ['smithPress', 'cableLateral', 'rearDelt', 'inclineCurl', 'rope', 'overhead', 'preacher'] },
        'v3-upper-c': { ttl: ['frontPulldown', 'inclinePress', 'cableLateral', 'facePull', 'uprightRow', ...arms], bf: ['closePulldown', 'inclinePress', 'cableLateral', 'facePull', 'uprightRow', ...arms] }
    };
    const seconds = rest => rest.split(':').map(Number).reduce((minutes, value) => minutes * 60 + value);
    for (const [session, layouts] of Object.entries(expected)) for (const [venue, keys] of Object.entries(layouts)) {
        reset(session, venue);
        const items = api.configuration();
        assert.deepEqual(json(items.map(item => item.key)), keys, session + ' ' + venue);
        assert.ok(items.every(item => seconds(item.rest) <= 120), session + ' ' + venue + ' rest');
    }
    reset('v3-lower-b', 'ttl');
    assert.deepEqual(json(api.configuration().map(item => item.sets)), [4, 4, 3, 3, 3, 4, 3]);
    reset('v3-upper-b', 'ttl');
    assert.deepEqual(json(api.configuration().map(item => item.sets)), [3, 5, 2, 2, 3, 3, 3, 3]);
    reset('v3-upper-b', 'bf');
    assert.equal(itemFor('rearDelt').sets, 4);
});

check('The five v2 workouts stay selectable and unchanged', () => {
    assert.deepEqual(json(vm.runInContext('programs.v2.sessions', context)), ['upper-a', 'lower-a', 'upper-b', 'upper-c', 'lower-b']);
    reset('upper-a', 'ttl');
    assert.deepEqual(json(api.configuration().map(item => item.key)), ['pulldown', 'closeRow', 'tbarRow', 'bench', 'singlePull', 'dips', 'shrug', 'lateral', 'facePull']);
    listeners.get('change')({ target: { id: 'program', value: 'v2' } });
    assert.equal(api.state.session, 'upper-a');
    listeners.get('change')({ target: { id: 'program', value: 'v3' } });
    assert.equal(api.state.session, 'v3-upper-a');
});

check('v3 exercises keep their own setups and export under stable names', () => {
    reset('v3-upper-b', 'ttl');
    assert.equal(api.selectedEquipment(itemFor('cableLateral')).id, 'cable-lateral-ttl');
    assert.equal(api.selectedEquipment(itemFor('smithPress')).unit, 'kg total plates');
    reset('v3-upper-c', 'ttl');
    for (const key of ['overhead', 'facePull', 'uprightRow', 'frontPulldown', 'hammer', 'wristCurl']) assert.equal(api.loadConfirmed(api.selectedEquipment(itemFor(key))), true, key);
    assert.equal(api.selectedEquipment(itemFor('frontPulldown')).id, 'front-pulldown-ttl');
    reset('v3-upper-c', 'bf');
    assert.equal(api.selectedEquipment(itemFor('closePulldown')).id, 'close-pulldown-bf');
    assert.equal(api.loadConfirmed(api.selectedEquipment(itemFor('closePulldown'))), true);
    putSet(itemFor('closePulldown'), 0, entered(55, 10, 1));
    api.finishSample();
    assert.deepEqual(json(api.legacyWorkout(api.state.workouts[0]).exercises.map(exercise => exercise.name)), ['Tirage vertical prise serr\u00e9e neutre']);
    assert.equal(api.state.history.has('pulldown-bf'), false);
    reset('v3-upper-c', 'ttl');
    putSet(itemFor('frontPulldown'), 0, entered(35, 12, 1));
    api.finishSample();
    assert.deepEqual(json(api.legacyWorkout(api.state.workouts[0]).exercises.map(exercise => exercise.name)), ['Iso-Lateral Front Lat Pulldown (HS)']);
    reset('v3-upper-b', 'bf');
    assert.equal(api.selectedEquipment(itemFor('cableLateral')).id, 'cable-lateral-bf');
    reset('v3-upper-b', 'ttl');
    putSet(itemFor('smithPress'), 0, entered(40, 10, 1));
    putSet(itemFor('cableLateral'), 0, entered(5, 14, 1));
    putSet(itemFor('rearCable'), 0, entered(3.75, 14, 1));
    putSet(itemFor('rearDelt'), 0, entered(56.5, 10, 1));
    assert.equal(api.selectedEquipment(itemFor('rearCable')).id, 'rear-cable-ttl');
    assert.deepEqual(json(vm.runInContext("correctedExercises({ date: '07/10/2026', session: 'Upper B', exercises: [{ name: 'Rear delt cable fly', sets: [] }] }).map(item => item.exercise.name)", context)), ['Rear delt machine']);
    api.finishSample();
    const exported = api.legacyWorkout(api.state.workouts[0]);
    assert.equal(exported.session, 'Upper B v3');
    assert.deepEqual(json(exported.exercises.map(exercise => exercise.name)), ['Smith shoulder press', 'Élévations latérales poulie', 'Rear delt cable fly', 'Rear delt machine']);
    assert.equal(api.state.history.has('lateral-db'), false);
    assert.equal(api.state.history.has('lateral-ttl'), false);
    const restored = {}; backup.apply(restored, backup.pack(api.state)); assert.equal(restored.session, 'v3-upper-b');
    reset('v3-lower-b', 'ttl');
    putSet(itemFor('stiffLeg'), 0, entered(24, 10, 2));
    api.finishSample();
    assert.equal(api.legacyWorkout(api.state.workouts[0]).exercises[0].name, 'Soulevé de terre jambes tendues haltères');
});

check('Next up follows the v3 week order and never overrides a hand pick or an active draft', () => {
    reset('upper-b', 'ttl');
    vm.runInContext('pickedByHand = false', context);
    assert.equal(vm.runInContext('nextUp()', context), 'v3-upper-a');
    assert.equal(vm.runInContext('openNextUp()', context), true);
    assert.equal(api.state.session, 'v3-upper-a');
    api.state.workouts.push({ date: '09/12/2026', session: 'v3-upper-a', venue: 'ttl', exercises: [] });
    assert.equal(vm.runInContext('nextUp()', context), 'v3-lower-b');
    api.state.workouts.push({ date: '13/12/2026', session: 'v3-upper-c', venue: 'ttl', exercises: [] });
    assert.equal(vm.runInContext('nextUp()', context), 'v3-upper-a');
    api.state.workouts = [];
    api.state.archive = { app: 'yf-tracker', health: [], program: null, workouts: [{ date: '10/12/2026', session: 'Upper B v3', exercises: [] }, { date: '11/12/2026', session: 'Upper A', exercises: [] }] };
    assert.equal(vm.runInContext('nextUp()', context), 'v3-upper-c');
    vm.runInContext('render()', context);
    assert.ok(nodeFor('session').innerHTML.includes('Upper C - next up'));
    assert.equal(nodeFor('program').value, 'v3');
    api.state.archive = null;
    vm.runInContext('pickedByHand = true', context);
    api.state.session = 'upper-b';
    assert.equal(vm.runInContext('openNextUp()', context), false);
    assert.equal(api.state.session, 'upper-b');
    vm.runInContext('pickedByHand = false', context);
    putSet(itemFor('ohp'), 0, entered(40, 5, 1));
    assert.equal(vm.runInContext('openNextUp()', context), false);
    assert.equal(api.state.session, 'upper-b');
    listeners.get('change')({ target: { id: 'session', value: 'v3-upper-b' } });
    assert.equal(nodeFor('sheet-title').textContent, 'Change workout?');
    api.closeSheet(false);
});

check('Upper C v3 starts its arm exercises at 2 sets for two workouts, then the full sets', () => {
    reset('v3-upper-c', 'ttl');
    const armSets = () => json(api.configuration().filter(item => ['inclineCurl', 'overhead', 'hammer', 'wristCurl'].includes(item.key)).map(item => item.sets));
    assert.deepEqual(armSets(), [2, 2, 2, 2]);
    assert.equal(api.draftFor(itemFor('hammer')).length, 2);
    for (const date of ['2099-01-01', '2099-01-08']) {
        api.state.draftDates.set('v3-upper-c|ttl', date);
        putSet(itemFor('frontPulldown'), 0, entered(35, 10, 1));
        api.finishSample();
    }
    assert.equal(api.state.workouts.length, 2);
    assert.deepEqual(armSets(), [4, 4, 3, 3]);
    assert.equal(api.draftFor(itemFor('hammer')).length, 3);
});

check('A taken pec fly machine swaps to the dumbbell fly, which keeps its own history and export name', () => {
    reset('v3-upper-a', 'ttl');
    const index = api.configuration().findIndex(item => item.key === 'pecFly');
    vm.runInContext('showUnavailable(' + index + ')', context);
    assert.ok(nodeFor('sheet-body').innerHTML.includes('Use Dumbbell chest fly'));
    api.closeSheet(false);
    vm.runInContext("changeExercise(" + index + ", 'fly')", context);
    const fly = api.configuration()[index];
    assert.equal(fly.key, 'fly');
    assert.equal(fly.sets, 2);
    assert.equal(api.selectedEquipment(fly).id, 'db-fly');
    putSet(fly, 0, entered(20, 8, 1));
    api.finishSample();
    assert.equal(api.state.history.has('pecfly-ttl'), false);
    assert.ok(api.state.history.has('db-fly'));
    const exported = api.legacyWorkout(api.state.workouts[0]);
    assert.deepEqual(json(exported.exercises.map(exercise => exercise.name)), ['Écarté haltère pec']);
    reset('upper-c', 'ttl');
    vm.runInContext('showUnavailable(' + api.configuration().findIndex(item => item.key === 'pecFly') + ')', context);
    assert.ok(!nodeFor('sheet-body').innerHTML.includes('Use Dumbbell chest fly'));
    api.closeSheet(false);
});

check('Swaps and skips last one workout: saving it restores the planned exercises, other workouts keep theirs', () => {
    reset('v3-upper-a', 'ttl');
    const flySlot = api.configuration().findIndex(item => item.key === 'pecFly');
    const singleSlot = api.configuration().findIndex(item => item.key === 'singlePull');
    vm.runInContext("changeExercise(" + flySlot + ", 'fly')", context);
    vm.runInContext("changeExercise(" + singleSlot + ", 'skip')", context);
    api.state.substitutions.set('v3-upper-a|bf|pecFly', { ...api.knownExercise('fly'), slotKey: 'pecFly' });
    api.state.substitutions.set('v3-upper-b|ttl|hsTriceps', { ...api.knownExercise('overhead'), slotKey: 'hsTriceps' });
    putSet(api.configuration()[flySlot], 0, entered(20, 10, 1));
    putSet(itemFor('pulldown'), 0, entered(70, 10, 1));
    api.finishSample();
    assert.equal(api.state.workouts.length, 1);
    assert.deepEqual(json(api.state.workouts[0].exercises.map(exercise => exercise.exerciseKey)).sort(), ['fly', 'pulldown']);
    assert.equal(api.configuration()[flySlot].key, 'pecFly');
    assert.equal(api.state.skipped.size, 0);
    assert.deepEqual([...api.state.substitutions.keys()].sort(), ['v3-upper-a|bf|pecFly', 'v3-upper-b|ttl|hsTriceps']);
});

check('A swap with entered sets stays until its workout is saved', () => {
    reset('v3-upper-a', 'ttl');
    const flySlot = api.configuration().findIndex(item => item.key === 'pecFly');
    vm.runInContext("changeExercise(" + flySlot + ", 'fly')", context);
    putSet(api.configuration()[flySlot], 0, entered(20, 10, 1));
    vm.runInContext('render()', context);
    assert.equal(api.configuration()[flySlot].key, 'fly');
    assert.ok(api.hasAnyDraftEntries());
});

check('Sets saved on the planned slot but done on another machine show under the machine used, display only', () => {
    reset('v3-lower-b', 'bf');
    const set = (weight, reps) => ({ weight, reps, rir: 2 });
    api.state.history.set('stiff-leg-db', [{ date: '15/12/2026', session: 'v3-lower-b', venue: 'ttl', unit: 'kg / DB', sets: [set(32, 18), set(46, 8)] }, { date: '10/12/2026', session: 'v3-lower-b', venue: 'ttl', unit: 'kg / DB', sets: [set(15, 10)] }]);
    api.state.history.set('pecfly-ttl', [{ date: '14/12/2026', session: 'v3-upper-a', venue: 'ttl', unit: 'kg', sets: [set(20, 8)] }, { date: '09/12/2026', session: 'v3-upper-a', venue: 'ttl', unit: 'kg', sets: [set(40, 12)] }]);
    api.state.history.set('lying-ttl', [{ date: '01/10/2026', session: 'lower-a', venue: 'ttl', unit: 'kg', sets: [set(46, 12)] }]);
    const stiff = api.selectedEquipment(itemFor('stiffLeg'));
    assert.equal(stiff.id, 'stiff-leg-db');
    assert.equal(api.referenceFor(stiff).record.date, '10/12/2026');
    const lying = vm.runInContext("equipmentCatalog.lyingCurl.find(option => option.id === 'lying-ttl')", context);
    assert.deepEqual(json(api.historyFor(lying).map(record => [record.date, record.unit])), [['15/12/2026', 'kg'], ['01/10/2026', 'kg']]);
    reset('v3-upper-a', 'ttl');
    api.state.history.set('pecfly-ttl', [{ date: '14/12/2026', session: 'v3-upper-a', venue: 'ttl', unit: 'kg', sets: [set(20, 8)] }, { date: '09/12/2026', session: 'v3-upper-a', venue: 'ttl', unit: 'kg', sets: [set(40, 12)] }]);
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('pecFly'))).record.date, '09/12/2026');
    const fly = vm.runInContext("equipmentCatalog.fly[0]", context);
    assert.deepEqual(json(api.historyFor(fly).map(record => [record.date, record.unit])), [['14/12/2026', 'kg / DB']]);
    assert.equal(api.state.history.get('pecfly-ttl').length, 2);
    api.state.history.set('pecfly-ttl', [{ date: '14/12/2026', session: 'upper-c', venue: 'ttl', unit: 'kg', sets: [set(45, 10)] }]);
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('pecFly'))).record.date, '14/12/2026');
    // The same sessions inside an imported backup, alone and next to the phone's own copy.
    reset('v3-lower-b', 'bf');
    const archived = { app: 'yf-tracker', health: [], program: null, workouts: [
        { date: '15/12/2026', session: 'Lower B v3', location: 'ToTheLimitGym', exercises: [{ name: 'Soulev\u00e9 de terre jambes tendues halt\u00e8res', sets: [set(32, 18), set(46, 8)] }] },
        { date: '10/12/2026', session: 'Lower B v3', location: 'ToTheLimitGym', exercises: [{ name: 'Soulev\u00e9 de terre jambes tendues halt\u00e8res', sets: [set(15, 10)] }] },
        { date: '14/12/2026', session: 'Upper A v3', location: 'ToTheLimitGym', exercises: [{ name: 'Pec fly machine', sets: [set(20, 8)] }] }] };
    api.state.archive = json(archived);
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('stiffLeg'))).record.date, '10/12/2026');
    assert.deepEqual(json(api.historyFor(lying).map(record => [record.date, record.unit])), [['15/12/2026', 'kg']]);
    api.state.history.set('stiff-leg-db', [{ date: '15/12/2026', session: 'v3-lower-b', venue: 'ttl', unit: 'kg / DB', sets: [set(32, 18), set(46, 8)] }]);
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('stiffLeg'))).record.date, '10/12/2026');
    assert.equal(api.historyFor(lying).length, 1);
    assert.equal(api.historyFor(fly)[0].date, '14/12/2026');
    assert.equal(api.historyFor(vm.runInContext("equipmentCatalog.pecFly[0]", context)).length, 0);
    reset('v3-lower-b', 'ttl');
    vm.runInContext('showUnavailable(' + api.configuration().findIndex(item => item.key === 'stiffLeg') + ')', context);
    assert.ok(nodeFor('sheet-body').innerHTML.includes('Use Lying leg curl'));
    api.closeSheet(false);
});

check('Wrist curls on the TTL cable keep their own history; the Dec 18 cable sets leave the dumbbell history', () => {
    const set = (weight, reps) => ({ weight, reps, rir: 1 });
    const saved = () => [{ date: '18/12/2026', session: 'v3-upper-c', venue: 'ttl', unit: 'kg / DB', sets: [set(35, 7), set(30, 12)] }];
    // Since v2.12 the cable is also the Basic Fit default, so dumbbells are picked there by hand.
    reset('v3-upper-c', 'bf'); api.state.equipment.set('bf|wristCurl', 'wrist-curl-db');
    const dumbbell = api.selectedEquipment(itemFor('wristCurl'));
    assert.equal(dumbbell.id, 'wrist-curl-db');
    assert.equal(itemFor('wristCurl').name, 'Wrist curl');
    api.state.history.set('wrist-curl-db', saved());
    assert.equal(api.referenceFor(dumbbell), null);
    reset('v3-upper-c', 'ttl');
    api.state.history.set('wrist-curl-db', saved());
    const cable = api.selectedEquipment(itemFor('wristCurl'));
    assert.equal(cable.id, 'wrist-curl-cable-ttl');
    assert.equal(api.loadConfirmed(cable), true);
    assert.deepEqual(json(api.referenceFor(cable).record.sets.map(entry => [entry.weight, entry.reps])), [[35, 7], [30, 12]]);
    assert.equal(api.referenceFor(cable).record.unit, 'kg');
    assert.equal(api.state.history.get('wrist-curl-db').length, 1);
    // A later dumbbell session elsewhere is still the dumbbell reference.
    api.state.history.set('wrist-curl-db', [{ date: '23/12/2026', session: 'v3-upper-c', venue: 'bf', unit: 'kg / DB', sets: [set(14, 15)] }, ...saved()]);
    reset('v3-upper-c', 'bf'); api.state.equipment.set('bf|wristCurl', 'wrist-curl-db');
    api.state.history.set('wrist-curl-db', [{ date: '23/12/2026', session: 'v3-upper-c', venue: 'bf', unit: 'kg / DB', sets: [set(14, 15)] }, ...saved()]);
    assert.deepEqual(json(api.historyFor(api.selectedEquipment(itemFor('wristCurl'))).map(record => record.date)), ['23/12/2026']);
    // Exports: the cable under its own name, dumbbells unchanged.
    reset('v3-upper-c', 'ttl');
    putSet(itemFor('wristCurl'), 0, entered(30, 14, 1));
    api.finishSample();
    assert.deepEqual(json(api.legacyWorkout(api.state.workouts[0]).exercises.map(exercise => exercise.name)), ['Wrist curl poulie']);
    assert.equal(api.state.history.has('wrist-curl-db'), false);
    reset('v3-upper-c', 'bf'); api.state.equipment.set('bf|wristCurl', 'wrist-curl-db');
    putSet(itemFor('wristCurl'), 0, entered(14, 15, 1));
    api.finishSample();
    assert.deepEqual(json(api.legacyWorkout(api.state.workouts[0]).exercises.map(exercise => exercise.name)), ['Wrist curl haltères']);
    // The same session inside an imported backup.
    reset('v3-upper-c', 'bf'); api.state.equipment.set('bf|wristCurl', 'wrist-curl-db');
    api.state.archive = json({ app: 'yf-tracker', health: [], program: null, workouts: [
        { date: '18/12/2026', session: 'Upper C v3', location: 'ToTheLimitGym', exercises: [{ name: 'Wrist curl haltères', sets: [set(35, 7), set(30, 12)] }] }] });
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('wristCurl'))), null);
    assert.deepEqual(json(api.historyFor(cable).map(record => [record.date, record.unit])), [['18/12/2026', 'kg']]);
});

check('Basic Fit cable wrist curl is the Basic Fit default; the Dec 24 lying-curl and Dec 26 cable sets leave the dumbbell histories', () => {
    const set = (weight, reps) => ({ weight, reps, rir: 1 });
    const upperC = () => [{ date: '26/12/2026', session: 'v3-upper-c', venue: 'bf', unit: 'kg / DB', sets: [set(27, 12), set(27, 10)] }];
    const lowerB = () => [{ date: '24/12/2026', session: 'v3-lower-b', venue: 'bf', unit: 'kg / DB', sets: [set(32, 12), set(36, 10), set(32, 12)] }, { date: '10/12/2026', session: 'v3-lower-b', venue: 'ttl', unit: 'kg / DB', sets: [set(15, 10)] }];
    reset('v3-upper-c', 'bf');
    api.state.history.set('wrist-curl-db', upperC());
    const cable = api.selectedEquipment(itemFor('wristCurl'));
    assert.equal(cable.id, 'wrist-curl-cable-bf');
    assert.equal(api.loadConfirmed(cable), true);
    assert.deepEqual(json(api.referenceFor(cable).record.sets.map(entry => [entry.weight, entry.reps])), [[27, 12], [27, 10]]);
    assert.equal(api.referenceFor(cable).record.unit, 'kg');
    api.state.equipment.set('bf|wristCurl', 'wrist-curl-db');
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('wristCurl'))), null);
    // The TTL cable keeps only its own sessions.
    reset('v3-upper-c', 'ttl');
    api.state.history.set('wrist-curl-db', upperC());
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('wristCurl'))), null);
    // Lower B: the lying-curl sets move to the Basic Fit lying curl; the dumbbell stiff-leg keeps Dec 10.
    reset('v3-lower-b', 'bf');
    api.state.history.set('stiff-leg-db', lowerB());
    const stiff = api.selectedEquipment(itemFor('stiffLeg'));
    assert.equal(stiff.id, 'stiff-leg-db');
    assert.equal(api.referenceFor(stiff).record.date, '10/12/2026');
    const lying = vm.runInContext("equipmentCatalog.lyingCurl.find(option => option.id === 'lying-bf')", context);
    assert.deepEqual(json(api.historyFor(lying).map(record => [record.date, record.unit])), [['24/12/2026', 'kg']]);
    assert.equal(api.state.history.get('stiff-leg-db').length, 2);
    // Exports: the Basic Fit cable under the cable name.
    reset('v3-upper-c', 'bf');
    putSet(itemFor('wristCurl'), 0, entered(27, 12, 1));
    api.finishSample();
    assert.deepEqual(json(api.legacyWorkout(api.state.workouts[0]).exercises.map(exercise => exercise.name)), ['Wrist curl poulie']);
    // The same sessions inside an imported backup.
    reset('v3-lower-b', 'bf');
    api.state.archive = json({ app: 'yf-tracker', health: [], program: null, workouts: [
        { date: '24/12/2026', session: 'Lower B v3', location: 'Basic Fit', exercises: [{ name: 'Soulevé de terre jambes tendues haltères', sets: [set(32, 12), set(36, 10), set(32, 12)] }] },
        { date: '26/12/2026', session: 'Upper C v3', location: 'Basic Fit', exercises: [{ name: 'Wrist curl haltères', sets: [set(27, 12), set(27, 10)] }] }] });
    assert.equal(api.referenceFor(api.selectedEquipment(itemFor('stiffLeg'))), null);
    assert.deepEqual(json(api.historyFor(lying).map(record => [record.date, record.unit])), [['24/12/2026', 'kg']]);
    assert.deepEqual(json(api.historyFor(cable).map(record => [record.date, record.unit])), [['26/12/2026', 'kg']]);
    assert.equal(api.historyFor(vm.runInContext("equipmentCatalog.wristCurl[0]", context)).length, 0);
});

if (process.argv[2]) {
    const original = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    reset(); api.state.archive = backup.legacyArchive(original);
    const exported = backup.buildBundle(api.state, api.legacyWorkout);
    assert.deepEqual(exported.workouts, original.workouts); assert.deepEqual(exported.health, original.health); assert.deepEqual(exported.program, original.program);
    checks.push('Read-only real-history roundtrip: ' + original.workouts.length + ' original workouts unchanged');
}

console.log(checks.length + ' review-build checks passed:');
for (const name of checks) console.log('- ' + name);