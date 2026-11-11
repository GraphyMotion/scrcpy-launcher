// Parsing du flux `host:track-devices` du serveur adb (port 5037).
// Trames : "OKAY" puis, en boucle, [4 hex = longueur][payload].
// Fichier séparé de main.js pour rester testable sans Electron : `node track.js`.

function parseFrames(buf) {
    const frames = [];
    if (buf.startsWith('OKAY')) buf = buf.slice(4);
    while (buf.length >= 4) {
        const len = parseInt(buf.slice(0, 4), 16);
        if (Number.isNaN(len) || buf.length < 4 + len) break;
        frames.push(buf.slice(4, 4 + len));
        buf = buf.slice(4 + len);
    }
    return { frames, rest: buf };
}

function parseTrack(payload) {
    return payload.split('\n').map(l => l.split('\t')).filter(p => p[0]).map(([serial, state]) => ({
        serial,
        state: (state || '').trim(),
        type:  /^\d+\.\d+\.\d+\.\d+:/.test(serial) ? 'Wi-Fi' : 'USB',
    }));
}

module.exports = { parseFrames, parseTrack };

// ─── Auto-test ───────────────────────────────────────────────
if (require.main === module) {
    const assert = require('assert');
    const frame = s => s.length.toString(16).padStart(4, '0') + s;

    const p1 = 'R58M12ABCDE\tdevice\n192.168.1.50:5555\tdevice\n';
    const p2 = '192.168.1.51:5555\tunauthorized\n';

    // trame unique précédée de OKAY
    let r = parseFrames('OKAY' + frame(p1));
    assert.deepStrictEqual(r.frames, [p1]);
    assert.strictEqual(r.rest, '');

    // deux trames collées dans le même chunk
    r = parseFrames('OKAY' + frame(p1) + frame(p2));
    assert.deepStrictEqual(r.frames, [p1, p2]);

    // trame coupée en deux : le reste est conservé puis complété
    const whole = 'OKAY' + frame(p1);
    const cut   = whole.length - 5;
    r = parseFrames(whole.slice(0, cut));
    assert.deepStrictEqual(r.frames, []);
    r = parseFrames(r.rest + whole.slice(cut));
    assert.deepStrictEqual(r.frames, [p1]);

    // "OKAY" arrivant en morceaux
    r = parseFrames('OK');
    assert.deepStrictEqual(r.frames, []);
    assert.strictEqual(r.rest, 'OK');
    r = parseFrames(r.rest + 'AY' + frame(p2));
    assert.deepStrictEqual(r.frames, [p2]);

    // liste vide (aucun appareil) = trame de longueur 0
    assert.deepStrictEqual(parseFrames('OKAY0000').frames, ['']);

    // typage USB / Wi-Fi et états
    assert.deepStrictEqual(parseTrack(p1), [
        { serial: 'R58M12ABCDE',   state: 'device', type: 'USB'   },
        { serial: '192.168.1.50:5555',  state: 'device', type: 'Wi-Fi' },
    ]);
    assert.deepStrictEqual(parseTrack(p2)[0].state, 'unauthorized');
    assert.deepStrictEqual(parseTrack(''), []);

    console.log('track.js : OK');
}
