// Options scrcpy et lecture de ses sorties. Chargé par index.html (<script>) et par main.js (require).
// Fichier séparé pour rester testable sans Electron : `node opts.js`.

// Découpe une ligne d'arguments en respectant les guillemets : --window-title "Ma TV"
function splitArgs(text) {
    return (String(text || '').match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [])
        .map(a => a.replace(/"([^"]*)"|'([^']*)'/g, (_, d, s) => d ?? s));
}

function buildOpts(profile) {
    const opts = [];
    if (profile.fullscreen)  opts.push('--fullscreen');
    // pas --stay-awake : n'agit que sur secteur, et échoue sur certaines box
    // ("Could not change stay_on_while_plugged_in"). --keep-active (scrcpy 4.0) marche partout.
    if (profile.stayAwake)   opts.push('--keep-active');
    if (profile.screenOff)   opts.push('--turn-screen-off');
    if (profile.maxSize)     opts.push('--max-size', profile.maxSize);
    if (profile.bitrate)     opts.push('--video-bit-rate', profile.bitrate + 'M');
    // par défaut (source "output") scrcpy coupe le son de l'appareil. "playback" + dup le garde des deux
    // côtés (Android 13+ ; les applis qui refusent la capture restent sur l'appareil seul).
    // Avant Android 13, scrcpy continue sans le son PC.
    if (profile.audio === 'dup')         opts.push('--audio-source=playback', '--audio-dup');
    else if (profile.audio === 'device') opts.push('--no-audio');
    // écran virtuel redimensionnable avec la fenêtre ; incompatible avec --display-id
    if (profile.newDisplay)  opts.push('--new-display', '--flex-display');
    else if (profile.display) opts.push('--display-id', profile.display);
    opts.push(...splitArgs(profile.extraArgs));
    return opts;
}

// Sortie de `scrcpy --list-displays` : "    --display-id=0    (1280x720)"
function parseDisplays(text) {
    return [...text.matchAll(/--display-id=(\d+)\s+\(([^)]*)\)/g)].map(m => ({ id: m[1], size: m[2] }));
}

// Le serveur scrcpy a planté sur l'appareil : vu du PC c'est une « déconnexion » (code 2),
// mais relancer ne servirait à rien.
const serverCrashed = stderr => /\[server\] ERROR: Exception/.test(stderr);

// Message lisible à partir du code de sortie et de stderr (qui contient aussi la sortie de `adb push`)
function exitMessage(code, stderr) {
    const lines  = stderr.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/file pushed/.test(l));
    const errors = lines.filter(l => l.startsWith('ERROR')).map(l => l.replace(/^ERROR:\s*/, ''));
    if (/displayToken must not be null/.test(stderr)) return 'cet appareil refuse à adb l\'accès à son écran, et il n\'est pas rooté pour contourner';
    if (serverCrashed(stderr)) return 'la capture d\'écran a planté sur l\'appareil (sa version d\'Android est peut-être mal prise en charge par cette version de scrcpy)';
    if (errors.length) return errors.join('\n');
    if (code === 0xC0000005) return 'scrcpy a planté — relance la session';
    return lines.pop() || `code ${code}`;
}

if (typeof module !== 'undefined') module.exports = { splitArgs, buildOpts, parseDisplays, serverCrashed, exitMessage };

// ─── Auto-test ───────────────────────────────────────────────
if (typeof require !== 'undefined' && require.main === module) {
    const assert = require('assert');

    assert.deepStrictEqual(splitArgs(''), []);
    assert.deepStrictEqual(splitArgs('  -S   --window-title "Ma TV" '), ['-S', '--window-title', 'Ma TV']);
    assert.deepStrictEqual(splitArgs('--window-title="Ma TV" -b 8M'), ['--window-title=Ma TV', '-b', '8M']);

    assert.deepStrictEqual(buildOpts({}), []);
    assert.deepStrictEqual(buildOpts({ stayAwake: true, audio: 'dup' }),
        ['--keep-active', '--audio-source=playback', '--audio-dup']);
    assert.deepStrictEqual(buildOpts({ newDisplay: true, display: '2' }), ['--new-display', '--flex-display']);
    assert.deepStrictEqual(buildOpts({ display: '2', audio: 'device' }), ['--no-audio', '--display-id', '2']);

    assert.deepStrictEqual(parseDisplays('List of displays:\n    --display-id=0    (1280x720)\n    --display-id=12    (size unknown)'),
        [{ id: '0', size: '1280x720' }, { id: '12', size: 'size unknown' }]);

    const push = 'C:\\x\\scrcpy-server: 1 file pushed, 0 skipped. 9.9 MB/s';
    assert.strictEqual(exitMessage(1, push + '\nERROR: Server connection failed'), 'Server connection failed');
    assert.match(exitMessage(0xC0000005, push), /planté/);
    assert.strictEqual(exitMessage(1, push), 'code 1');
    const crash = 'WARN: Device disconnected\n[server] ERROR: Exception on thread Thread[video,5,main]';
    assert.ok(serverCrashed(crash) && !serverCrashed('WARN: Device disconnected'));
    assert.match(exitMessage(2, crash), /capture d'écran a planté/);

    console.log('opts.js : OK');
}
