const { app, BrowserWindow, ipcMain } = require('electron');
const { execFile, spawn } = require('child_process');
const net  = require('net');
const os   = require('os');
const path = require('path');
const fs   = require('fs');

const SCRCPY_DIR    = __dirname;
const ADB_EXE       = path.join(SCRCPY_DIR, 'adb.exe');
const SCRCPY_EXE    = path.join(SCRCPY_DIR, 'scrcpy.exe');
const LOG_FILE      = path.join(SCRCPY_DIR, 'sessions.log');
const PROFILES_FILE = path.join(SCRCPY_DIR, 'profiles.json');
const KNOWN_FILE    = path.join(SCRCPY_DIR, 'known-devices.json');

const ADB_PORT     = 5555;
const PROBE_MS     = 400;            // sonde TCP : un `adb connect` sur une IP morte bloque 21 s
const RECONNECT_MS = 15000;          // période de reconnexion auto des appareils Wi-Fi connus
const RELAUNCH_MS  = 3 * 60 * 1000;  // scrcpy coupé par une déconnexion : relancé si l'appareil revient dans ce délai
const ENV = { ...process.env, PATH: `${SCRCPY_DIR};${process.env.PATH}` };

let mainWindow    = null;
let devices       = [];          // liste courante, tenue à jour par track-devices
let autoReconnect = true;        // coupé par "Tout déconnecter", rétabli par Scanner / Connecter
const MODELS      = new Map();   // serial -> model (résolu une seule fois)
const interrupted = new Map();   // serial -> { opts, until } : sessions scrcpy coupées par une déconnexion

// ─── Helpers ────────────────────────────────────────────────
// execFile : pas de cmd.exe intermédiaire, pas de bug de quoting.
// timeout : un `adb shell` sur un appareil Wi-Fi qui décroche peut pendre indéfiniment
// et figer la file des mises à jour de la liste.
function adb(args) {
    return new Promise(resolve => {
        execFile(ADB_EXE, args, { windowsHide: true, env: ENV, timeout: 15000 }, (err, stdout, stderr) =>
            resolve({ stdout: (stdout || '').trim(), stderr: (stderr || '').trim(), err }));
    });
}

function send(channel, data) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

function log(msg) {
    fs.appendFile(LOG_FILE, `[${new Date().toLocaleString('fr-FR')}] ${msg}\n`, () => {});
}

function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// ─── Sonde TCP ──────────────────────────────────────────────
// Un `adb connect` sur une IP qui ne répond pas bloque ~21 s (timeout SYN Windows).
// On teste le port en direct d'abord : IP morte = 400 ms au lieu de 21 s.
function probe(ip, port = ADB_PORT, timeout = PROBE_MS) {
    return new Promise(resolve => {
        const s = new net.Socket();
        const done = ok => { s.destroy(); resolve(ok); };
        s.setTimeout(timeout);
        s.once('connect', () => done(true));
        s.once('timeout', () => done(false));
        s.once('error',   () => done(false));
        s.connect(port, ip);
    });
}

// Point de (re)connexion unique : scan, scan réseau, bouton Connecter, clic sur un appareil grisé, timer.
// force : repart aussi de zéro sur un appareil "unauthorized" (réaffiche la demande d'autorisation).
// Le timer ne force pas, sinon la demande disparaîtrait toutes les 15 s sous les doigts de l'utilisateur.
async function connectIfAlive(addr, force = false) {
    const cur = devices.find(d => d.serial === addr);
    if (cur && (cur.state === 'device' || (!force && cur.state !== 'offline'))) return `already connected to ${addr}`;
    const [ip, port] = addr.split(':');
    const alive = await probe(ip, Number(port) || ADB_PORT);
    // Un appareil "offline" reste bloqué : `adb connect` répond "already connected". On repart de zéro.
    if (cur) await adb(['disconnect', addr]);
    if (!alive) return `cannot connect to ${addr}: aucune réponse (appareil éteint ou ADB Wi-Fi désactivé)`;
    const { stdout } = await adb(['connect', addr]);
    if (/connected/i.test(stdout)) rememberAddr(addr);
    return stdout;
}

// ─── Adresses Wi-Fi connues (les IP changent, on les mémorise) ─
function knownAddrs() {
    return readJson(KNOWN_FILE, []);
}

function rememberAddr(addr) {
    const all = knownAddrs();
    if (all.includes(addr)) return;
    all.push(addr);
    fs.writeFile(KNOWN_FILE, JSON.stringify(all, null, 2), () => {});
}

// Sondes + connexions en parallèle : ~400 ms au pire, quel que soit le nombre d'IP
function reconnectKnown(force = false) {
    return Promise.all(knownAddrs().map(a => connectIfAlive(a, force)));
}

// Sous-réseaux /24 du PC : le réseau change (box, partage de connexion…), pas de 192.168.1 en dur
function localSubnets() {
    const nets = Object.values(os.networkInterfaces()).flat()
        .filter(n => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'));
    return [...new Set(nets.map(n => n.address.split('.').slice(0, 3).join('.')))];
}

// ─── Modèle appareil (résolu une fois, mis en cache) ─────────
async function modelOf(serial) {
    if (MODELS.has(serial)) return MODELS.get(serial);
    // un seul shell pour les deux props au lieu de deux allers-retours
    const { stdout } = await adb(['-s', serial, 'shell',
        'getprop ro.product.marketname; getprop ro.product.model']);
    const found = stdout.split('\n').map(s => s.trim()).find(Boolean);
    if (!found) return serial;                       // pas de cache sur échec
    MODELS.set(serial, found.replace(/_/g, ' '));
    return MODELS.get(serial);
}

// ─── Flux host:track-devices ────────────────────────────────
// adb pousse la liste à chaque changement : plus de polling, détection instantanée.
const { parseFrames, parseTrack } = require('./track');   // parsing testable : `node track.js`

let applyQueue = Promise.resolve();
let markReady;
const ready = new Promise(r => { markReady = r; });   // résolu à la 1re liste reçue d'adb

function applyTrack(payload) {
    // sérialisé : d'autres trames peuvent arriver pendant un modelOf()
    applyQueue = applyQueue.then(async () => {
        const next = parseTrack(payload);
        for (const d of next) d.model = d.state === 'device' ? await modelOf(d.serial) : d.serial;

        const before  = new Set(devices.filter(d => d.state === 'device').map(d => d.serial));
        const now     = new Set(next.filter(d => d.state === 'device').map(d => d.serial));
        const added   = next.filter(d => d.state === 'device' && !before.has(d.serial));
        const removed = [...before].filter(s => !now.has(s));
        devices = next;
        markReady();

        added.forEach(d => {
            log(`AUTO-DETECTED ${d.serial} (${d.model})`);
            if (d.type === 'Wi-Fi') rememberAddr(d.serial);
            // la session scrcpy avait été coupée par la déconnexion : on la relance telle quelle
            const s = interrupted.get(d.serial);
            interrupted.delete(d.serial);
            if (s && Date.now() < s.until) {
                log(`AUTO-RELAUNCH ${d.serial}`);
                launchScrcpy(d.serial, s.opts);
            }
        });
        removed.forEach(s => {
            log(`DISCONNECTED  ${s}`);
            MODELS.delete(s);        // en Wi-Fi le serial est l'IP : un autre appareil peut la récupérer
        });

        send('devices:update', { devices, added, removed });
    }).catch(() => {});
}

function trackDevices() {
    const sock = net.connect(5037, '127.0.0.1');
    let buf = '', dead = false;
    const retry = async () => {
        if (dead) return;                            // 'error' est suivi de 'close'
        dead = true;
        sock.destroy();
        await wait(2000);
        await adb(['start-server']);
        trackDevices();
    };
    sock.on('connect', () => sock.write('0012host:track-devices'));
    sock.on('data', d => {
        const { frames, rest } = parseFrames(buf + d.toString());
        buf = rest;
        frames.forEach(applyTrack);
    });
    sock.on('error', retry);
    sock.on('close', retry);
}

// ─── Fenêtre ─────────────────────────────────────────────────
function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100, height: 720, minWidth: 800, minHeight: 600,
        title: 'Scrcpy 4.0 — Device Launcher',
        backgroundColor: '#0f1117',
        autoHideMenuBar: true,
        show: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
        }
    });
    mainWindow.once('ready-to-show', () => mainWindow.show());
    // la 1re liste d'adb arrive souvent avant que la page écoute : on la renvoie une fois chargée
    mainWindow.webContents.on('did-finish-load', () =>
        ready.then(() => send('devices:update', { devices, added: [], removed: [] })));
    mainWindow.loadFile('index.html');
}

// ─── App ready ───────────────────────────────────────────────
// Fenêtre d'abord, ADB ensuite : plus d'attente avant l'affichage.
// Et plus de `kill-server` (redémarrage complet du serveur + casse les autres clients adb).
app.whenReady().then(() => {
    createWindow();
    adb(['start-server']).then(trackDevices);
    ready.then(() => {               // après la 1re liste, pour savoir qui est offline
        reconnectKnown();
        // Rattrape un appareil rallumé ou revenu sur le réseau. Coût : des sondes TCP,
        // aucun process lancé tant qu'aucun appareil connu ne répond.
        let busy = false;
        setInterval(() => {
            if (!autoReconnect || busy) return;
            busy = true;
            reconnectKnown().finally(() => { busy = false; });
        }, RECONNECT_MS);
    });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ─── IPC ─────────────────────────────────────────────────────
ipcMain.handle('adb:scan', async () => {
    autoReconnect = true;
    await reconnectKnown(true);
    await wait(200);                 // laisse track-devices pousser la mise à jour
    return devices;
});

ipcMain.handle('adb:scan-subnet', async () => {
    autoReconnect = true;
    // 254 sondes TCP par sous-réseau, toutes en parallèle (~400 ms), puis `adb connect` sur les seuls
    // hôtes vivants. Avant : 254 `adb connect` par paquets de 20 => plusieurs minutes.
    const subnets = localSubnets();
    const ips   = subnets.flatMap(s => Array.from({ length: 254 }, (_, i) => `${s}.${i + 1}`));
    const alive = (await Promise.all(ips.map(async ip => (await probe(ip)) ? ip : null))).filter(Boolean);
    // on ne compte comme "trouvés" que les appareils qui n'étaient pas déjà prêts
    const fresh = alive.map(ip => `${ip}:${ADB_PORT}`)
        .filter(a => !devices.some(d => d.serial === a && d.state === 'device'));
    const out   = await Promise.all(fresh.map(a => connectIfAlive(a, true)));
    const found = fresh.filter((_, i) => /connected/i.test(out[i]));
    await wait(200);
    return { found, devices, subnets };
});

ipcMain.handle('adb:connect', async (_, { ip, port }) => {
    autoReconnect = true;
    const addr = `${ip}:${port}`;
    const out  = await connectIfAlive(addr, true);
    log(`CONNECT ${addr} → ${out}`);
    return out;
});

ipcMain.handle('adb:disconnect-all', async () => {
    autoReconnect = false;           // sinon le timer reconnecterait tout dans les 15 s
    interrupted.clear();
    const { stdout } = await adb(['disconnect']);
    log(`DISCONNECT ALL → ${stdout}`);
    return stdout;
});

ipcMain.handle('scrcpy:list-displays', async (_, serial) => {
    const { stdout, stderr } = await new Promise(resolve =>
        execFile(SCRCPY_EXE, ['--serial', serial, '--list-displays'],
            { env: ENV, cwd: SCRCPY_DIR, windowsHide: true, timeout: 15000 },
            (e, o, r) => resolve({ stdout: (o || '').trim(), stderr: (r || '').trim() })));
    return stdout || stderr;
});

ipcMain.handle('scrcpy:launch', (_, { serial, opts }) => launchScrcpy(serial, opts));

function launchScrcpy(serial, opts) {
    const args = ['--serial', serial, ...opts.filter(Boolean)];
    log(`LAUNCH serial=${serial} opts=${opts.join(' ')}`);

    return new Promise(resolve => {
        const child = spawn(SCRCPY_EXE, args,
            { detached: true, stdio: ['ignore', 'ignore', 'pipe'], env: ENV, cwd: SCRCPY_DIR });
        let errOut = '';
        child.stderr.on('data', d => { errOut = (errOut + d).slice(-4000); });
        child.once('spawn', () => resolve({ status: 'launched', serial }));
        child.once('error', err => {
            log(`LAUNCH ERROR: ${err.message}`);
            resolve({ status: 'error', message: err.message });
        });
        // En Wi-Fi scrcpy peut échouer plusieurs secondes après le démarrage (envoi du serveur,
        // autorisation…) : pas de minuteur, la fin du process est poussée à l'UI quand elle arrive.
        child.on('exit', code => {
            const lines   = errOut.trim().split(/\r?\n/);
            const message = lines.filter(l => l.startsWith('ERROR')).join('\n') || lines.pop();
            if (code) log(`SCRCPY EXIT ${code} (${serial}): ${message}`);
            // 2 = "Device disconnected while running" (scrcpy --help) : relance au retour de l'appareil
            if (code === 2) interrupted.set(serial, { opts, until: Date.now() + RELAUNCH_MS });
            send('scrcpy:exit', { serial, code, message });
        });
        child.unref();
    });
}

// ─── USB → Wi-Fi promotion ───────────────────────────────────
ipcMain.handle('adb:promote-wifi', async (_, serial) => {
    // IP lue AVANT tcpip : après, adbd redémarre sur l'appareil et l'USB décroche un instant
    const r = await adb(['-s', serial, 'shell', 'ip -f inet addr show wlan0; getprop dhcp.wlan0.ipaddress']);
    const ip = (r.stdout.match(/(\d+\.\d+\.\d+\.\d+)/) || [])[1];
    if (!ip) return { ok: false, msg: "IP introuvable — vérifie que le Wi-Fi est activé sur l'appareil" };

    const t = await adb(['-s', serial, 'tcpip', String(ADB_PORT)]);
    if (t.err && !t.stdout) return { ok: false, msg: t.stderr || 'Erreur tcpip' };

    // on attend que adbd écoute en TCP (≈1 s) au lieu d'un délai fixe ; ~13 s max
    for (let i = 0; i < 20 && !await probe(ip); i++) await wait(250);

    const addr = `${ip}:${ADB_PORT}`;
    const out  = await connectIfAlive(addr);
    if (!/connected/i.test(out)) return { ok: false, msg: out };
    log(`PROMOTED USB→WiFi ${serial} → ${addr}`);
    return { ok: true, addr };
});

// ─── Profils ─────────────────────────────────────────────────
ipcMain.handle('profiles:get', (_, serial) => readJson(PROFILES_FILE, {})[serial] || null);

ipcMain.handle('profiles:save', (_, { serial, profile }) => {
    const all = readJson(PROFILES_FILE, {});
    all[serial] = profile;
    fs.writeFileSync(PROFILES_FILE, JSON.stringify(all, null, 2));
    return 'ok';
});

// ─── Logs ────────────────────────────────────────────────────
ipcMain.handle('log:get', () => {
    try { return fs.readFileSync(LOG_FILE, 'utf8') || 'Aucun log.'; } catch { return 'Aucun log.'; }
});
ipcMain.handle('log:clear', () => { fs.writeFileSync(LOG_FILE, ''); return 'ok'; });


