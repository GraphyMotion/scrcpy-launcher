// ============================================
// STATE
// ============================================
let selectedSerial = null;
let selectedModel  = null;
let currentDevices = [];

// ============================================
// INIT
// ============================================
document.addEventListener('DOMContentLoaded', () => {
    // délégation : un seul listener au lieu d'un onclick inline régénéré à chaque repaint
    document.getElementById('device-list').addEventListener('click', e => {
        const row = e.target.closest('.device-item');
        const d   = row && currentDevices.find(x => x.serial === row.dataset.serial);
        if (!d) return;
        if (e.target.closest('[data-promote]')) return promoteToWifi(d.serial, d.model);
        if (d.state === 'device') return selectDevice(d.serial, d.model);
        if (d.type === 'Wi-Fi') connectTo(...d.serial.split(':'));    // offline / non autorisé : on retente
    });

    // Pas de scan au démarrage : le main process pousse la liste dès qu'adb l'a envoyée.
    document.getElementById('btn-scan').addEventListener('click', scanDevices);
    document.getElementById('btn-scan-subnet').addEventListener('click', scanSubnet);
    document.getElementById('btn-disconnect-all').addEventListener('click', disconnectAll);
    document.getElementById('btn-launch').addEventListener('click', launchScrcpy);
    document.getElementById('btn-save-profile').addEventListener('click', saveProfile);
    document.getElementById('btn-clear-log').addEventListener('click', clearLogs);
    const connectFromForm = () => {
        // accepte "192.168.1.50" ou "192.168.1.50:5555" (copié depuis la liste)
        const [ip, port] = document.getElementById('wifi-ip').value.trim().split(':');
        if (!ip) return showToast('Saisis une IP', 'error');
        connectTo(ip, port || document.getElementById('wifi-port').value.trim() || '5555');
    };
    document.getElementById('btn-connect').addEventListener('click', connectFromForm);
    document.getElementById('wifi-ip').addEventListener('keydown', e => { if (e.key === 'Enter') connectFromForm(); });
    document.getElementById('btn-displays').addEventListener('click', async () => {
        if (!selectedSerial) return;
        const r = await window.scrcpy.listDisplays(selectedSerial);
        terminalLine('Displays:\n' + r, 'info');
    });
    document.getElementById('btn-logs').addEventListener('click', async () => {
        const logs = await window.scrcpy.getLogs();
        document.getElementById('log-content').textContent = logs || 'Aucun log.';
        document.getElementById('modal-logs').classList.add('open');
    });
    document.getElementById('btn-close-modal').addEventListener('click', () => {
        document.getElementById('modal-logs').classList.remove('open');
    });
    document.getElementById('btn-clear-logs-modal').addEventListener('click', async () => {
        await window.scrcpy.clearLogs();
        document.getElementById('log-content').textContent = '';
        showToast('Logs effacés', 'success');
    });

    // Auto-update depuis le watcher main process
    window.scrcpy.onDevicesUpdate(({ devices, added, removed }) => {
        currentDevices = devices;
        renderDevices(devices);
        added.forEach(d => {
            showToast(`📱 ${d.model} connecté`, 'success');
            terminalLine(`✔ Auto-détecté : ${d.serial} (${d.model})`, 'ok');
        });
        removed.forEach(s => {
            showToast(`❌ ${s} déconnecté`, 'error');
            terminalLine(`✘ Perdu : ${s}`, 'error');
            if (selectedSerial === s) {
                selectedSerial = null;
                selectedModel  = null;
                updatePanel(false);
            }
        });
        setStatus(`${readyCount(devices)} appareil(s) prêt(s)`);
    });

    // scrcpy peut échouer après le lancement (Wi-Fi lent, autorisation) : le main nous prévient
    window.scrcpy.onScrcpyExit(({ serial, code, message }) => {
        if (!code) return terminalLine(`■ Session scrcpy fermée (${serial})`, 'warn');
        if (code === 2) {
            terminalLine(`⚠ ${serial} déconnecté pendant la session — scrcpy sera relancé s'il revient d'ici 3 min`, 'warn');
            return showToast('Appareil déconnecté — relance auto à son retour', 'warn');
        }
        terminalLine(`✘ scrcpy (${serial}) : ${message || 'code ' + code}`, 'error');
        showToast('Erreur scrcpy : ' + (message || 'code ' + code), 'error');
    });
});

const readyCount = list => list.filter(d => d.state === 'device').length;

async function connectTo(ip, port = '5555') {
    terminalLine(`$ adb connect ${ip}:${port}`, 'info');
    const r  = await window.scrcpy.connect(ip, port);
    const ok = r.includes('connected');
    terminalLine('→ ' + r, ok ? 'ok' : 'error');
    showToast(ok ? 'Connecté !' : r, ok ? 'success' : 'error');
}

// ============================================
// SCAN
// ============================================
async function scanDevices() {
    const btn = document.getElementById('btn-scan');
    btn.innerHTML = '⏳ Scan...'; btn.disabled = true;
    setStatus('Scan en cours...');
    terminalLine('$ reconnexion des appareils connus', 'info');
    try {
        const devices = await window.scrcpy.scan();
        const n = readyCount(devices);
        currentDevices = devices;
        renderDevices(devices);
        terminalLine(`→ ${n} appareil(s) prêt(s) sur ${devices.length}`, n ? 'ok' : 'warn');
        setStatus(`${n} appareil(s) prêt(s)`);
        showToast(n ? `${n} appareil(s) prêt(s)` : 'Aucun appareil prêt', n ? 'success' : 'error');
    } catch (e) {
        terminalLine('Erreur scan : ' + e.message, 'error');
        showToast('Erreur de scan', 'error');
    }
    btn.innerHTML = '🔍 Scanner'; btn.disabled = false;
}

async function scanSubnet() {
    const btn = document.getElementById('btn-scan-subnet');
    btn.innerHTML = '⏳ Scan réseau...'; btn.disabled = true;
    setStatus('Scan du réseau local en cours...');
    terminalLine('$ scan réseau local, port 5555', 'info');
    try {
        const { found, devices, subnets } = await window.scrcpy.scanSubnet();
        currentDevices = devices;
        renderDevices(devices);
        terminalLine(`→ réseaux scannés : ${subnets.map(s => s + '.x').join(', ') || 'aucun (PC hors réseau ?)'}`, 'info');
        terminalLine(`→ ${found.length} IP(s) ADB : ${found.join(', ') || 'aucune'}`, found.length ? 'ok' : 'warn');
        setStatus(`${readyCount(devices)} appareil(s) prêt(s)`);
        showToast(found.length ? `${found.length} nouveau(x) appareil(s)` : 'Aucun nouvel appareil', found.length ? 'success' : 'warn');
    } catch (e) {
        terminalLine('Erreur scan réseau : ' + e.message, 'error');
        showToast('Erreur scan réseau', 'error');
    }
    btn.innerHTML = '🌐 Scan réseau'; btn.disabled = false;
}

// ============================================
// RENDER DEVICES
// ============================================
let lastRenderKey = null;

function renderDevices(list) {
    // le main process pousse une mise à jour à chaque changement adb :
    // on ne repeint que si quelque chose a bougé, sinon la liste clignote
    const key = JSON.stringify([selectedSerial, list]);
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    const container = document.getElementById('device-list');
    document.getElementById('device-count').textContent = list.length + ' appareil(s)';
    if (!list.length) {
        container.innerHTML = `<div class="empty-state"><div class="icon">🔍</div><h3>Aucun appareil</h3><p>Vérifie le débogage USB ou connecte<br>un appareil en Wi-Fi.</p></div>`;
        return;
    }
    container.innerHTML = list.map(d => {
        const ready = d.state === 'device';
        const note  = ready ? '' : ' — ' + stateLabel(d.state) + (d.type === 'Wi-Fi' ? ' · clic pour reconnecter' : '');
        return `
        <div class="device-item ${selectedSerial === d.serial ? 'selected' : ''}"
             data-serial="${escHtml(d.serial)}" style="${ready ? '' : 'opacity:.55'}">
            <div class="device-icon">${d.type === 'Wi-Fi' ? '📶' : '🔌'}</div>
            <div class="device-info">
                <div class="device-model">${escHtml(d.model)}</div>
                <div class="device-serial">${escHtml(d.serial + note)}</div>
            </div>
            <span class="badge ${d.type === 'Wi-Fi' ? 'badge-wifi' : 'badge-usb'}">
                <span class="badge-dot"></span>${d.type}
            </span>
            ${ready && d.type === 'USB' ? `<button class="btn btn-sm btn-promote" data-promote="${escHtml(d.serial)}" title="Passer en Wi-Fi">📶 Wi-Fi</button>` : ''}
            <span class="status-dot ${ready ? 'dot-green' : ''}" ${ready ? '' : 'style="background:#d29922"'}></span>
        </div>`;
    }).join('');
}

// adb voit ces états mais l'ancienne version les masquait : l'utilisateur voyait
// "Aucun appareil" sans savoir pourquoi.
function stateLabel(state) {
    return { unauthorized: 'accepte la demande d\'autorisation sur l\'appareil', offline: 'hors ligne',
             authorizing: 'autorisation en cours', connecting: 'connexion...' }[state] || state;
}

function escHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
                    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ============================================
// SELECT DEVICE
// ============================================
async function selectDevice(serial, model) {
    selectedSerial = serial;
    selectedModel  = model;
    renderDevices(currentDevices);
    updatePanel(true);
    document.getElementById('selected-device-info').textContent = `${model}  —  ${serial}`;
    terminalLine(`● Sélectionné : ${serial} (${model})`, 'info');

    // Profil indexé par modèle : en Wi-Fi le serial est l'IP, il change avec le DHCP,
    // et le même téléphone aurait un profil USB et un profil Wi-Fi.
    // ponytail: deux appareils du même modèle partagent un profil ; passer à ro.serialno si ça arrive
    const profile = await window.scrcpy.getProfile(model);
    applyProfile(profile || {});     // sinon les options de l'appareil précédent restent appliquées
    if (profile) terminalLine(`→ Profil chargé pour ${model}`, 'ok');
}

function updatePanel(active) {
    const panel      = document.getElementById('options-panel');
    const btnLaunch  = document.getElementById('btn-launch');
    const btnSave    = document.getElementById('btn-save-profile');
    const btnDisp    = document.getElementById('btn-displays');
    const title      = document.getElementById('panel-title');

    if (active) {
        panel.classList.remove('options-panel-disabled');
        btnLaunch.disabled = false;
        btnSave.disabled   = false;
        btnDisp.disabled   = false;
        title.textContent  = `⚙️ Options — ${selectedModel}`;
    } else {
        panel.classList.add('options-panel-disabled');
        btnLaunch.disabled = true;
        btnSave.disabled   = true;
        btnDisp.disabled   = true;
        title.textContent  = '⚙️ Options — Sélectionne un appareil';
        document.getElementById('selected-device-info').textContent = 'Sélectionne un appareil dans la liste';
    }
}

// ============================================
// PROFILES
// ============================================
function applyProfile(p) {
    document.getElementById('opt-fullscreen').checked  = !!p.fullscreen;
    document.getElementById('opt-stay-awake').checked  = p.stayAwake !== false;    // coché par défaut
    document.getElementById('opt-new-display').checked = !!p.newDisplay;
    document.getElementById('opt-maxsize').value = p.maxSize   || '';
    document.getElementById('opt-bitrate').value = p.bitrate   || '';
    document.getElementById('opt-audio').value   = p.audio     || '';
    document.getElementById('opt-display').value = p.display   || '';
    document.getElementById('opt-extra').value   = p.extraArgs || '';
}

async function saveProfile() {
    if (!selectedModel) return showToast('Sélectionne un appareil d\'abord', 'error');
    await window.scrcpy.saveProfile(selectedModel, buildProfile());
    showToast(`Profil sauvegardé pour ${selectedModel}`, 'success');
    terminalLine(`→ Profil sauvegardé : ${selectedModel}`, 'ok');
}

function buildProfile() {
    return {
        fullscreen: document.getElementById('opt-fullscreen').checked,
        stayAwake:  document.getElementById('opt-stay-awake').checked,
        newDisplay: document.getElementById('opt-new-display').checked,
        maxSize:    document.getElementById('opt-maxsize').value,
        bitrate:    document.getElementById('opt-bitrate').value,
        audio:      document.getElementById('opt-audio').value,
        display:    document.getElementById('opt-display').value,
        extraArgs:  document.getElementById('opt-extra').value,
    };
}

function buildOpts(profile) {
    const opts = [];
    if (profile.fullscreen)  opts.push('--fullscreen');
    // pas --stay-awake : n'agit que sur secteur, et échoue sur certaines box
    // ("Could not change stay_on_while_plugged_in"). --keep-active (scrcpy 4.0) marche partout.
    if (profile.stayAwake)   opts.push('--keep-active');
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
    if (profile.extraArgs)   profile.extraArgs.split(' ').filter(Boolean).forEach(a => opts.push(a));
    return opts;
}

// ============================================
// USB → WI-FI PROMOTION
// ============================================
async function promoteToWifi(serial, model) {
    terminalLine(`$ adb -s ${serial} tcpip 5555  →  connect IP:5555`, 'info');
    showToast(`⏳ Passage en Wi-Fi de ${model}...`, 'info');
    const btn = document.querySelector(`[data-promote="${CSS.escape(serial)}"]`);
    if (btn) { btn.disabled = true; btn.textContent = '⏳'; }

    const result = await window.scrcpy.promoteWifi(serial);
    if (result.ok) {
        terminalLine(`✔ ${model} disponible en Wi-Fi : ${result.addr}`, 'ok');
        showToast(`✅ ${model} maintenant en Wi-Fi (${result.addr})`, 'success');
    } else {
        terminalLine(`✘ Échec : ${result.msg}`, 'error');
        showToast(`❌ Échec : ${result.msg}`, 'error');
        if (btn) { btn.disabled = false; btn.textContent = '📶 Wi-Fi'; }
    }
}

// ============================================
// LAUNCH
// ============================================
async function launchScrcpy() {
    if (!selectedSerial) return showToast('Sélectionne un appareil', 'error');
    const profile = buildProfile();
    const opts    = buildOpts(profile);
    const btn     = document.getElementById('btn-launch');
    btn.innerHTML = '⏳ Lancement...'; btn.disabled = true;
    terminalLine(`$ scrcpy --serial ${selectedSerial} ${opts.join(' ')}`, 'info');

    try {
        const result = await window.scrcpy.launch({ serial: selectedSerial, opts });
        if (result.status === 'error') {
            showToast('Erreur scrcpy : ' + result.message, 'error');
            terminalLine('✘ Erreur : ' + result.message, 'error');
        } else {
            showToast(`📱 ${selectedModel} lancé !`, 'success');
            terminalLine(`✔ scrcpy lancé (${selectedSerial})`, 'ok');
        }
    } catch(e) {
        showToast('Erreur : ' + e.message, 'error');
        terminalLine('✘ ' + e.message, 'error');
    }
    btn.innerHTML = '▶ Lancer Scrcpy'; btn.disabled = false;
}

// ============================================
// WI-FI / DISCONNECT
// ============================================
// Pas de scan après : il reconnectait aussitôt tout ce qu'on venait de déconnecter.
// La liste se met à jour toute seule via track-devices.
async function disconnectAll() {
    const r = await window.scrcpy.disconnectAll();
    terminalLine('→ ' + r, 'warn');
    showToast('Appareils Wi-Fi déconnectés', 'warn');
    selectedSerial = null; selectedModel = null;
    updatePanel(false);
}

// ============================================
// LOGS / TERMINAL
// ============================================
async function clearLogs() {
    document.getElementById('terminal').innerHTML = '';
    showToast('Terminal effacé', 'success');
}

// ============================================
// HELPERS UI
// ============================================
function terminalLine(text, type = 'info') {
    const el  = document.getElementById('terminal');
    const cls = { info: 'line-info', ok: 'line-ok', warn: 'line-warn', error: 'line-error' }[type] || 'line-info';
    const div = document.createElement('div');
    div.className = cls;
    div.textContent = text;
    el.appendChild(div);
    el.scrollTop = el.scrollHeight;
}

function setStatus(msg) {
    const el = document.getElementById('status-bar');
    if (el) el.textContent = msg;
}

function showToast(msg, type = 'success') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = msg;
    document.getElementById('toast-container').appendChild(toast);
    setTimeout(() => toast.classList.add('show'), 10);
    setTimeout(() => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 400); }, 3000);
}
