const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, nativeImage } = require('electron');
const { execFile, spawn } = require('child_process');
const net  = require('net');
const os   = require('os');
const path = require('path');
const fs   = require('fs');
const { exitMessage, parseDisplays, serverCrashed } = require('./opts');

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
const RELAUNCH_TRIES = 3;            // relances ratées d'affilée avant d'abandonner
const TLS_PORT_MIN = 32768;          // « Débogage sans fil » : port aléatoire, change à chaque activation
const RELEASES_URL = 'https://github.com/Genymobile/scrcpy/releases/latest';
const ENV = { ...process.env, PATH: `${SCRCPY_DIR};${process.env.PATH}` };

let mainWindow    = null;
let devices       = [];          // liste courante, tenue à jour par track-devices
let autoReconnect = true;        // coupé par "Tout déconnecter", rétabli par Scanner / Connecter
const INFOS       = new Map();   // serial -> { model, release, sdk, kind } (résolu une seule fois)
const sessions    = new Map();   // serial -> { child, stopped, done } : scrcpy ouverts par ce launcher
const interrupted = new Map();   // serial -> { req, until, tries } : sessions coupées par une déconnexion
const paused      = new Set();   // adresses déconnectées à la main : pas de reconnexion auto

// ─── Helpers ────────────────────────────────────────────────
// execFile : pas de cmd.exe intermédiaire, pas de bug de quoting.
// timeout : un `adb shell` sur un appareil Wi-Fi qui décroche peut pendre indéfiniment
// et figer la file des mises à jour de la liste.
function adb(args, timeout = 15000) {
    return new Promise(resolve => {
        execFile(ADB_EXE, args, { windowsHide: true, env: ENV, timeout }, (err, stdout, stderr) =>
            resolve({ stdout: (stdout || '').trim(), stderr: (stderr || '').trim(), err }));
    });
}

function send(channel, data) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

// Un seul message pour tout l'état : l'interface n'a rien à recalculer ni à redemander
function pushState(added = [], removed = []) {
    const known = knownDevices().filter(k => !devices.some(d => d.serial === k.addr));
    send('state', { devices, known, sessions: [...sessions.keys()], added, removed });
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
    if (force) paused.delete(addr);
    else if (paused.has(addr)) return `paused ${addr}`;
    const cur = devices.find(d => d.serial === addr);
    if (cur && (cur.state === 'device' || (!force && cur.state !== 'offline'))) return `already connected to ${addr}`;
    const [ip, port] = addr.split(':');
    const alive = await probe(ip, Number(port) || ADB_PORT);
    // Un appareil "offline" reste bloqué : `adb connect` répond "already connected". On repart de zéro.
    if (cur) await adb(['disconnect', addr]);
    if (!alive) return `cannot connect to ${addr}: aucune réponse (appareil éteint ou ADB Wi-Fi désactivé)`;
    const { stdout } = await adb(['connect', addr]);
    if (/connected/i.test(stdout)) remember(addr);
    return stdout;
}

// ─── Appareils Wi-Fi connus (les IP changent, on les mémorise) ─
// Les ports aléatoires du « Débogage sans fil » ne servent plus à rien après coup : jamais mémorisés.
const isLasting = addr => Number(addr.split(':')[1]) < TLS_PORT_MIN;

function knownDevices() {
    return readJson(KNOWN_FILE, [])
        .map(k => typeof k === 'string' ? { addr: k } : k)          // ancien format : liste d'adresses
        .filter(k => isLasting(k.addr));
}

function saveKnown(list) { fs.writeFileSync(KNOWN_FILE, JSON.stringify(list, null, 2)); }

function remember(addr, model) {
    if (!isLasting(addr)) return;
    const all = knownDevices();
    const cur = all.find(k => k.addr === addr);
    if (cur && (!model || cur.model === model)) return;
    if (cur) cur.model = model;
    else all.push({ addr, model });
    saveKnown(all);
}

// Sondes + connexions en parallèle : ~400 ms au pire, quel que soit le nombre d'IP
function reconnectKnown(force = false) {
    return Promise.all(knownDevices().map(k => connectIfAlive(k.addr, force)));
}

// Sous-réseaux /24 du PC : le réseau change (box, partage de connexion…), pas de 192.168.1 en dur
function localSubnets() {
    const nets = Object.values(os.networkInterfaces()).flat()
        .filter(n => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'));
    return [...new Set(nets.map(n => n.address.split('.').slice(0, 3).join('.')))];
}

// ─── Modèle et version d'Android (résolus une fois, mis en cache) ─
async function infoOf(serial) {
    if (INFOS.has(serial)) return INFOS.get(serial);
    // un seul shell pour toutes les props ; séparateur explicite car marketname est souvent vide
    const { stdout } = await adb(['-s', serial, 'shell',
        'echo "$(getprop ro.product.marketname)|$(getprop ro.product.model)|$(getprop ro.build.version.release)|$(getprop ro.build.version.sdk)|$(getprop ro.build.characteristics)"']);
    const [market, model, release, sdk, traits = ''] = stdout.split('|').map(s => s.trim());
    const name = (market || model || '').replace(/_/g, ' ');
    // pas de cache sur échec ; le nom déjà connu évite d'afficher (et d'indexer le profil par) une IP
    if (!name) return { model: knownDevices().find(k => k.addr === serial)?.model || serial };
    const kind = /tv|mbx/.test(traits) ? 'tv' : /tablet/.test(traits) ? 'tablet' : 'phone';    // mbx = box Amlogic
    INFOS.set(serial, { model: name, release, sdk: Number(sdk) || 0, kind });
    return INFOS.get(serial);
}

// ─── Flux host:track-devices ────────────────────────────────
// adb pousse la liste à chaque changement : plus de polling, détection instantanée.
const { parseFrames, parseTrack } = require('./track');   // parsing testable : `node track.js`

let applyQueue = Promise.resolve();
let markReady;
const ready = new Promise(r => { markReady = r; });   // résolu à la 1re liste reçue d'adb

function applyTrack(payload) {
    // sérialisé : d'autres trames peuvent arriver pendant un infoOf()
    applyQueue = applyQueue.then(async () => {
        const next = parseTrack(payload);
        for (const d of next) Object.assign(d, d.state === 'device' ? await infoOf(d.serial)
            : { model: knownDevices().find(k => k.addr === d.serial)?.model || d.serial });

        const before  = new Set(devices.filter(d => d.state === 'device').map(d => d.serial));
        const now     = new Set(next.filter(d => d.state === 'device').map(d => d.serial));
        const added   = next.filter(d => d.state === 'device' && !before.has(d.serial));
        const removed = [...before].filter(s => !now.has(s));
        devices = next;
        markReady();

        added.forEach(d => {
            log(`AUTO-DETECTED ${d.serial} (${d.model})`);
            if (/^[\d.]+:\d+$/.test(d.serial)) remember(d.serial, d.model === d.serial ? undefined : d.model);
            resume(d.serial);        // session scrcpy coupée par la déconnexion : relancée telle quelle
        });
        const gone = removed.map(s => ({ serial: s, model: INFOS.get(s)?.model || s }));
        removed.forEach(s => {
            log(`DISCONNECTED  ${s}`);
            INFOS.delete(s);        // en Wi-Fi le serial est l'IP : un autre appareil peut la récupérer
        });

        pushState(added, gone);
    }).catch(e => log(`TRACK ERROR: ${e.message}`));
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
        title: 'scrcpy launcher',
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
        ready.then(() => pushState()));
    mainWindow.loadFile('index.html');
}

// ─── App ready ───────────────────────────────────────────────
// Fenêtre d'abord, ADB ensuite : plus d'attente avant l'affichage.
// Et plus de `kill-server` (redémarrage complet du serveur + casse les autres clients adb).
// Une seule instance : deux launchers relanceraient chacun la même session.
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
});

app.whenReady().then(() => {
    if (!app.hasSingleInstanceLock()) return;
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

// Appairage « Débogage sans fil » (Android 11+) : évite le câble. Le port d'appairage n'est pas celui
// de connexion : adb annonce ce dernier en mDNS une fois l'appareil appairé.
ipcMain.handle('adb:pair', async (_, { addr, code }) => {
    const p = await adb(['pair', addr, code], 30000);
    if (!/Successfully paired/i.test(p.stdout)) return { ok: false, msg: p.stderr || p.stdout || 'aucune réponse' };
    log(`PAIRED ${addr}`);
    autoReconnect = true;
    const ip = addr.split(':')[0];
    for (let i = 0; i < 10; i++) {
        if (devices.some(d => d.state === 'device' && d.serial.startsWith(ip + ':'))) break;
        const { stdout } = await adb(['mdns', 'services']);
        const found = stdout.split('\n').find(l => l.includes('_adb-tls-connect') && l.includes(`\t${ip}:`));
        if (found) { await adb(['connect', found.trim().split('\t').pop()]); break; }
        await wait(500);
    }
    return { ok: true };
});

ipcMain.handle('adb:disconnect-all', async () => {
    autoReconnect = false;           // sinon le timer reconnecterait tout dans les 15 s
    // sessions Wi-Fi fermées d'abord : coupées par adb, elles passeraient pour une perte de réseau
    await Promise.all(devices.filter(d => d.type === 'Wi-Fi').map(d => stopSession(d.serial)));
    interrupted.clear();
    const { stdout } = await adb(['disconnect']);
    log(`DISCONNECT ALL → ${stdout}`);
    return stdout;
});

ipcMain.handle('adb:disconnect', async (_, serial) => {
    paused.add(serial);              // jusqu'au prochain clic sur l'appareil ou Actualiser
    await stopSession(serial);
    interrupted.delete(serial);
    const { stdout, stderr } = await adb(['disconnect', serial]);
    log(`DISCONNECT ${serial}`);
    return stdout || stderr;
});

ipcMain.handle('known:forget', (_, addr) => {
    saveKnown(knownDevices().filter(k => k.addr !== addr));
    pushState();
});

// ─── Capture d'écran et APK ──────────────────────────────────
// Dossiers « scrcpy » dans Images et Vidéos, noms horodatés : jamais d'écrasement
function mediaFile(kind, model, ext) {
    const dir = path.join(app.getPath(kind), 'scrcpy');
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), p = (n, l = 2) => String(n).padStart(l, '0');
    const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}h${p(d.getMinutes())}m${p(d.getSeconds())}s`;
    return path.join(dir, `${model.replace(/[<>:"/\\|?*]/g, '-')} ${stamp}.${ext}`);
}

ipcMain.handle('adb:screenshot', async (_, { serial, model }) => {
    const out = await new Promise(resolve => execFile(ADB_EXE, ['-s', serial, 'exec-out', 'screencap', '-p'],
        { windowsHide: true, env: ENV, timeout: 15000, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
        (_e, stdout) => resolve(stdout || Buffer.alloc(0))));
    // certains appareils écrivent un avertissement avant l'image
    const start = out.indexOf(Buffer.from([0x89, 0x50, 0x4E, 0x47]));
    if (start < 0) return { ok: false, msg: "l'appareil n'a pas renvoyé d'image" };
    const png  = out.subarray(start);
    const file = mediaFile('pictures', model, 'png');
    fs.writeFileSync(file, png);
    clipboard.writeImage(nativeImage.createFromBuffer(png));
    log(`SCREENSHOT ${serial} → ${file}`);
    return { ok: true, file };
});

ipcMain.handle('adb:install', async (_, serial) => {
    const pick = await dialog.showOpenDialog(mainWindow, { title: 'Installer un APK', properties: ['openFile'],
        filters: [{ name: 'Application Android', extensions: ['apk'] }] });
    if (pick.canceled) return null;
    const name = path.basename(pick.filePaths[0]);
    send('install:start', name);
    const r  = await adb(['-s', serial, 'install', '-r', pick.filePaths[0]], 5 * 60 * 1000);
    const ok = /Success/.test(r.stdout);
    const msg = (r.stderr || r.stdout).match(/INSTALL_[A-Z_]+[^\]\n]*/)?.[0]
        || (r.stderr || r.stdout).split('\n')[0] || 'délai dépassé';
    log(`INSTALL ${name} (${serial}) → ${ok ? 'OK' : msg}`);
    return { ok, name, msg };
});

// n'ouvre que les fichiers créés par le launcher
ipcMain.handle('file:show', (_, file) => {
    const dirs = ['pictures', 'videos'].map(k => path.join(app.getPath(k), 'scrcpy') + path.sep);
    if (dirs.some(d => path.normalize(file).startsWith(d))) shell.showItemInFolder(file);
});

// ─── scrcpy ──────────────────────────────────────────────────
function run(args) {
    return new Promise(resolve => execFile(SCRCPY_EXE, args,
        { env: ENV, cwd: SCRCPY_DIR, windowsHide: true, timeout: 15000 },
        (_e, o, r) => resolve((o || '') + (r || ''))));
}

ipcMain.handle('scrcpy:list-displays', async (_, serial) => {
    const out = await run(['--serial', serial, '--list-displays']);
    return { displays: parseDisplays(out), msg: exitMessage(1, out) };
});

// Version installée, et dernière version publiée (silencieux hors ligne)
ipcMain.handle('scrcpy:version', async () => {
    const current = (await run(['--version'])).match(/scrcpy ([\d.]+)/)?.[1] || null;
    let latest = null;
    try {
        const res = await fetch('https://api.github.com/repos/Genymobile/scrcpy/releases/latest',
            { signal: AbortSignal.timeout(5000) });
        if (res.ok) latest = (await res.json()).tag_name.replace(/^v/, '');
    } catch {}
    return { current, latest };
});
ipcMain.handle('scrcpy:releases', () => shell.openExternal(RELEASES_URL));

ipcMain.handle('scrcpy:launch', async (_, req) => {
    interrupted.delete(req.serial);
    await stopSession(req.serial);   // déjà ouvert : on repart avec les nouveaux réglages
    return launchScrcpy(req);
});
ipcMain.handle('scrcpy:stop', (_, serial) => {
    interrupted.delete(serial);
    return stopSession(serial);
});

// Fermeture propre (WM_CLOSE) : scrcpy termine le fichier vidéo et rétablit l'appareil.
// Pas encore de fenêtre, ou pas de réponse : arrêt forcé.
async function stopSession(serial) {
    const s = sessions.get(serial);
    if (!s) return;
    s.stopped = true;
    const kill = (...f) => new Promise(r => execFile('taskkill', ['/PID', String(s.child.pid), ...f], { windowsHide: true }, r));
    const err  = await kill();
    if (!err) await Promise.race([s.done, wait(4000)]);
    if (sessions.get(serial) === s) await kill('/F');
    await Promise.race([s.done, wait(2000)]);
}

// Relance une session coupée par une déconnexion, si l'appareil est revenu à temps
function resume(serial) {
    const s = interrupted.get(serial);
    if (!s || sessions.has(serial) || !devices.some(d => d.serial === serial && d.state === 'device')) return;
    interrupted.delete(serial);
    if (Date.now() > s.until || s.tries >= RELAUNCH_TRIES) return;
    log(`AUTO-RELAUNCH ${serial}`);
    launchScrcpy(s.req, s.tries + 1);
}

// Certaines box (vieux Android, ROM mal signée) refusent à adb l'accès à l'écran : le serveur scrcpy plante.
// Si elles sont rootées, il peut tourner avec le compte « system ». Pas en root : scrcpy quitte ce compte de lui-même.
async function needsSystem(serial) {
    const sdk = INFOS.get(serial)?.sdk;
    if (!sdk || sdk > 28) return false;
    const { stdout } = await adb(['-s', serial, 'shell', 'dumpsys package com.android.shell | grep SURFACE_FLINGER'], 5000);
    if (!stdout || /granted=true/.test(stdout)) return false;
    return (await adb(['-s', serial, 'shell', 'su 1000 id'], 5000)).stdout.startsWith('uid=1000');
}

// req : { serial, model, opts, record }
async function launchScrcpy(req, tries = 0) {
    const { serial, model, opts, record } = req;
    // titre et fichier vidéo avant les options de l'utilisateur : les siennes l'emportent
    const args = ['--serial', serial, '--window-title', model];
    const file = record ? mediaFile('videos', model, 'mkv') : null;   // mkv : reste lisible même coupé net
    if (file) args.push('--record', file);
    args.push(...opts);
    const system = await needsSystem(serial);
    if (sessions.has(serial)) return { status: 'launched', serial };    // lancé entre-temps
    log(`LAUNCH serial=${serial} opts=${args.slice(4).join(' ')}${system ? ' (compte system)' : ''}`);
    const env = system ? { ...ENV, ADB: path.join(SCRCPY_DIR, 'adb-system.cmd') } : ENV;

    return new Promise(resolve => {
        const started = Date.now();
        const child = spawn(SCRCPY_EXE, args,
            { detached: true, stdio: ['ignore', 'ignore', 'pipe'], env, cwd: SCRCPY_DIR });
        const session = { child, stopped: false };
        session.done = new Promise(r => { session.end = r; });
        let errOut = '';
        child.stderr.on('data', d => { errOut = (errOut + d).slice(-4000); });
        child.once('spawn', () => {
            sessions.set(serial, session);
            pushState();
            resolve({ status: 'launched', serial });
        });
        child.once('error', err => {
            log(`LAUNCH ERROR: ${err.message}`);
            resolve({ status: 'error', message: err.message });
        });
        // En Wi-Fi scrcpy peut échouer plusieurs secondes après le démarrage (envoi du serveur,
        // autorisation…) : pas de minuteur, la fin du process est poussée à l'UI quand elle arrive.
        child.on('exit', code => {
            sessions.delete(serial);
            session.end();
            if (session.stopped) code = 0;
            const message = code ? exitMessage(code, errOut) : '';
            if (code) log(`SCRCPY EXIT ${code} (${serial}): ${message}`);
            // 2 = "Device disconnected while running" (scrcpy --help). Une relance auto qui échoue
            // aussitôt (réseau encore instable) est retentée, dans la limite de RELAUNCH_TRIES.
            const lost = !serverCrashed(errOut) && (code === 2 || (code && tries > 0));
            if (lost) {
                interrupted.set(serial, { req, until: Date.now() + RELAUNCH_MS,
                    tries: Date.now() - started > 30000 ? 0 : tries });
                // scrcpy affiche « déconnecté » 2 s avant de se fermer : l'appareil est parfois déjà
                // revenu, et track-devices n'enverra plus d'événement pour déclencher la relance
                setTimeout(resume, 3000, serial);
            }
            pushState();
            const saved = file && fs.existsSync(file) ? file : null;
            send('scrcpy:exit', { serial, model, code, message, file: saved,
                relaunch: Boolean(lost && tries < RELAUNCH_TRIES) });
        });
        child.unref();
    });
}

// ─── USB → Wi-Fi promotion ───────────────────────────────────
ipcMain.handle('adb:promote-wifi', async (_, serial) => {
    // IP lue AVANT tcpip : après, adbd redémarre sur l'appareil et l'USB décroche un instant
    const r = await adb(['-s', serial, 'shell', 'ip -f inet addr show wlan0; ip route']);
    const ip = (r.stdout.match(/(?:inet|src) (\d+\.\d+\.\d+\.\d+)/) || [])[1];   // src : box en Ethernet
    if (!ip) return { ok: false, msg: "IP introuvable — vérifie que l'appareil est sur le réseau" };

    const t = await adb(['-s', serial, 'tcpip', String(ADB_PORT)]);
    if (t.err && !t.stdout) return { ok: false, msg: t.stderr || 'Erreur tcpip' };

    // on attend que adbd écoute en TCP (≈1 s) au lieu d'un délai fixe ; ~13 s max
    for (let i = 0; i < 20 && !await probe(ip); i++) await wait(250);

    const addr = `${ip}:${ADB_PORT}`;
    const out  = await connectIfAlive(addr, true);
    if (!/connected/i.test(out)) return { ok: false, msg: out };
    log(`PROMOTED USB→WiFi ${serial} → ${addr}`);
    return { ok: true, addr };
});

// ─── Profils ─────────────────────────────────────────────────
ipcMain.handle('profiles:get', (_, model) => readJson(PROFILES_FILE, {})[model] || null);

ipcMain.handle('profiles:save', (_, { model, profile }) => {
    const all = readJson(PROFILES_FILE, {});
    if (profile) all[model] = profile;
    else delete all[model];          // réinitialisation
    fs.writeFileSync(PROFILES_FILE, JSON.stringify(all, null, 2));
    return 'ok';
});

// ─── Logs ────────────────────────────────────────────────────
ipcMain.handle('log:get', () => {
    try { return fs.readFileSync(LOG_FILE, 'utf8') || 'Aucun log.'; } catch { return 'Aucun log.'; }
});
ipcMain.handle('log:clear', () => { fs.writeFileSync(LOG_FILE, ''); return 'ok'; });
