// ============================================
// STATE
// ============================================
let state    = { devices: [], known: [], sessions: [] };   // poussé par le main à chaque changement
let selected = null;                                       // { serial, model } — conservé si l'appareil décroche
const greeted = new Map();                                 // serial -> date de la dernière notification « connecté »
const started  = new Map();                                // serial -> heure de début de la session en cours
const lastOpts = new Map();                                // serial -> options du dernier lancement

const $ = id => document.getElementById(id);
const deviceOf   = serial => state.devices.find(d => d.serial === serial);
const isReady    = serial => deviceOf(serial)?.state === 'device';
const isRunning  = serial => state.sessions.includes(serial);

// ============================================
// INIT
// ============================================
document.addEventListener('DOMContentLoaded', () => {
    // délégation : un seul listener au lieu d'un onclick inline régénéré à chaque repaint
    const onRow = e => {
        const row = e.target.closest('.device-item');
        const d   = row && deviceOf(row.dataset.serial);
        if (!d) return;
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (action === 'promote') return promoteToWifi(d);
        if (action === 'stop')    return stopScrcpy(d.serial);
        if (action === 'launch')  return selectDevice(d).then(launchScrcpy);
        if (d.state === 'device') return selectDevice(d);
        if (d.type === 'Wi-Fi')   connectTo(...d.serial.split(':'));    // offline / non autorisé : on retente
    };
    $('device-list').addEventListener('click', onRow);
    $('device-list').addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.classList.contains('device-item')) onRow(e);
    });
    $('known-list').addEventListener('click', async e => {
        const row = e.target.closest('[data-addr]');
        if (!row) return;
        if (e.target.closest('[data-forget]')) return window.scrcpy.forget(row.dataset.addr);
        connectTo(...row.dataset.addr.split(':'));
    });

    $('btn-scan').addEventListener('click', scanDevices);
    $('btn-disconnect-all').addEventListener('click', disconnectAll);
    $('btn-clear-log').addEventListener('click', () => { $('terminal').innerHTML = ''; });
    $('new-version').addEventListener('click', () => window.scrcpy.openReleases());

    // Panneau de l'appareil sélectionné
    $('btn-launch').addEventListener('click', launchScrcpy);
    $('btn-stop').addEventListener('click', () => stopScrcpy(selected.serial));
    $('btn-screenshot').addEventListener('click', screenshot);
    $('btn-install').addEventListener('click', installApk);
    $('btn-disconnect').addEventListener('click', () => {
        log(`Déconnexion de ${selected.model}`, 'warn');
        window.scrcpy.disconnect(selected.serial);
    });
    $('btn-displays').addEventListener('click', detectDisplays);
    $('btn-reset').addEventListener('click', resetProfile);
    // réglages retenus dès qu'on les touche : plus de bouton Sauvegarder à ne pas oublier
    $('options').addEventListener('change', e => {
        if (e.target.id === 'opt-record') return;     // jamais retenu : on enregistrerait sans le savoir
        window.scrcpy.saveProfile(selected.model, buildProfile());
        $('btn-reset').hidden = false;
        renderPanel();
    });
    $('opt-record').addEventListener('change', renderPanel);
    $('options').addEventListener('submit', e => e.preventDefault());    // Entrée dans un champ

    // Fenêtre « Ajouter un appareil »
    $('btn-add').addEventListener('click', () => $('dlg-add').showModal());
    $('btn-scan-subnet').addEventListener('click', scanSubnet);
    $('form-connect').addEventListener('submit', async e => {
        e.preventDefault();
        // accepte "192.168.1.50" ou "192.168.1.50:5555" (copié depuis la liste)
        const [ip, port] = $('wifi-ip').value.trim().split(':');
        if (await busy(e.submitter, 'Connexion…', () => connectTo(ip, port))) $('dlg-add').close();
    });
    $('form-pair').addEventListener('submit', async e => {
        e.preventDefault();
        const r = await busy(e.submitter, 'Appairage…', () =>
            window.scrcpy.pair($('pair-addr').value.trim(), $('pair-code').value.trim()));
        log(r.ok ? 'Appareil appairé' : 'Appairage refusé : ' + r.msg, r.ok ? 'ok' : 'error');
        toast(r.ok ? 'Appareil appairé' : 'Appairage refusé — vérifie l\'adresse et le code', r.ok ? 'success' : 'error');
        if (r.ok) { e.target.reset(); $('dlg-add').close(); }
    });

    // Journal
    $('btn-logs').addEventListener('click', async () => {
        $('log-content').textContent = await window.scrcpy.getLogs();
        $('dlg-logs').showModal();
        $('log-content').scrollTop = $('log-content').scrollHeight;    // le plus récent est à la fin
    });
    $('btn-clear-logs-modal').addEventListener('click', async () => {
        await window.scrcpy.clearLogs();
        $('log-content').textContent = '';
    });
    document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
        if (e.target === d || e.target.closest('[data-close]')) d.close();    // clic à côté = fermer
    }));

    // Événements poussés par le main
    window.scrcpy.onState(({ added, removed, ...next }) => {
        state = next;
        for (const s of started.keys()) if (!isRunning(s)) started.delete(s);
        for (const s of state.sessions) if (!started.has(s)) started.set(s, hhmm());
        if (!selected) preselect();
        render();
        added.forEach(d => {
            log(`${d.model} connecté`, 'ok', d.serial);
            // un appareil en veille se connecte et se perd en boucle : une notification suffit
            // (et au démarrage, la liste qui se remplit suffit)
            if (performance.now() > 8000 && Date.now() - (greeted.get(d.serial) || 0) > 10 * 60 * 1000) toast(`${d.model} connecté`, 'success');
            greeted.set(d.serial, Date.now());
        });
        removed.forEach(d => log(`${d.model} déconnecté`, 'info', d.serial));
    });
    window.scrcpy.onInstallStart(name => {
        log(`Installation de ${name}…`);
        toast(`Installation de ${name}…`, 'info');
    });
    // scrcpy peut échouer après le lancement (Wi-Fi lent, autorisation) : le main nous prévient
    window.scrcpy.onScrcpyExit(({ model, code, message, file, relaunch }) => {
        if (file) {
            log(`Vidéo enregistrée : ${file}`, 'ok');
            toast('Vidéo enregistrée — cliquer pour la voir', 'success', () => window.scrcpy.showFile(file));
        }
        if (!code) return log(`Session fermée (${model})`);
        if (relaunch) {
            log(`${model} a décroché pendant la session — relance automatique s'il revient d'ici 3 min`, 'warn');
            return toast(`${model} a décroché — relance à son retour`, 'warn');
        }
        log(`scrcpy (${model}) : ${message}`, 'error');
        toast('Erreur scrcpy : ' + message, 'error');
    });

    window.scrcpy.version().then(({ current, latest }) => {
        $('app-sub').textContent = current ? `scrcpy ${current}` : 'scrcpy introuvable';
        if (!current) {
            log('scrcpy.exe est introuvable : dézippe scrcpy dans le dossier du launcher (voir README)', 'error');
        } else if (latest && latest !== current) {
            $('new-version').textContent = `scrcpy ${latest} est disponible`;
            $('new-version').hidden = false;
        }
    });
});

const hhmm = () => new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

// Au démarrage : le dernier appareil utilisé, sinon le premier prêt, plutôt qu'un panneau vide
function preselect() {
    const ready = state.devices.filter(d => d.state === 'device');
    const d = ready.find(d => d.model === localStorage.lastModel) || ready[0];
    if (d) selectDevice(d);
}

// Bouton occupé pendant une action, rétabli même en cas d'erreur
async function busy(btn, label, action) {
    const before = btn.textContent;
    btn.textContent = label; btn.disabled = true;
    try { return await action(); }
    catch (e) { log(e.message, 'error'); toast(e.message, 'error'); }
    finally { btn.textContent = before; btn.disabled = false; }
}

// ============================================
// CONNEXION
// ============================================
async function connectTo(ip, port = '5555') {
    log(`Connexion à ${ip}:${port}…`);
    const r  = await window.scrcpy.connect(ip, port);
    const ok = r.includes('connected');
    if (!ok) {
        log(r, 'error');
        toast(`${ip} ne répond pas — appareil éteint ou ADB Wi-Fi désactivé`, 'error');
    }
    return ok;       // si ok, l'appareil apparaît dans la liste et s'annonce tout seul
}

function scanDevices() {
    return busy($('btn-scan'), 'Recherche…', async () => {
        const n = (await window.scrcpy.scan()).filter(d => d.state === 'device').length;
        log(`Appareils connus vérifiés : ${n} prêt(s)`, n ? 'ok' : 'warn');
        if (!n) toast('Aucun appareil ne répond', 'warn');
    });
}

function scanSubnet() {
    return busy($('btn-scan-subnet'), 'Recherche…', async () => {
        const { found, subnets } = await window.scrcpy.scanSubnet();
        log(`Réseaux parcourus : ${subnets.map(s => s + '.x').join(', ') || 'aucun (PC hors réseau ?)'}`);
        log(found.length ? `Trouvé : ${found.join(', ')}` : 'Aucun nouvel appareil', found.length ? 'ok' : 'warn');
        if (found.length) $('dlg-add').close();
        else toast('Aucun nouvel appareil sur le réseau', 'warn');
    });
}

async function disconnectAll() {
    await window.scrcpy.disconnectAll();
    log('Appareils Wi-Fi déconnectés — reconnexion automatique en pause jusqu\'à Actualiser', 'warn');
    toast('Appareils Wi-Fi déconnectés', 'warn');
}

async function promoteToWifi(d) {
    log(`Passage de ${d.model} en Wi-Fi…`);
    toast(`Passage de ${d.model} en Wi-Fi…`, 'info');
    const r = await window.scrcpy.promoteWifi(d.serial);
    log(r.ok ? `${d.model} disponible en Wi-Fi : ${r.addr}` : `Passage en Wi-Fi impossible : ${r.msg}`, r.ok ? 'ok' : 'error');
    toast(r.ok ? `${d.model} est en Wi-Fi, tu peux débrancher le câble` : r.msg, r.ok ? 'success' : 'error');
}

// ============================================
// AFFICHAGE
// ============================================
let lastRenderKey = null;

function render() {
    // le main pousse une mise à jour à chaque changement adb :
    // on ne repeint que si quelque chose a bougé, sinon la liste clignote
    const key = JSON.stringify([selected, state]);
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    const ready = state.devices.filter(d => d.state === 'device').length;
    $('device-count').textContent = `${ready} prêt${ready > 1 ? 's' : ''}`;
    $('device-list').innerHTML = state.devices.map(rowHtml).join('') || `
        <div class="empty-state"><h3>Aucun appareil connecté</h3>
        <p>Branche un appareil en USB, ou clique sur « Ajouter un appareil ».<br>
        Les appareils connus reviennent tout seuls quand ils s'allument.</p></div>`;

    $('known').hidden = !state.known.length;
    $('known-count').textContent = state.known.length;
    $('known-list').innerHTML = state.known.map(k => `
        <div class="known-item" data-addr="${escHtml(k.addr)}">
            <button class="known-connect" title="Essayer de le connecter">${escHtml(k.model || k.addr)}
                ${k.model ? `<span>${escHtml(k.addr)}</span>` : ''}</button>
            <button class="btn-link" data-forget>Oublier</button>
        </div>`).join('');
    renderPanel();
}

const ICONS = {
    tv:     '<rect x="2" y="4" width="20" height="13" rx="1.5"/><path d="M8 20.5h8M12 17v3.5"/>',
    tablet: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M11 18.5h2"/>',
    phone:  '<rect x="6.5" y="2" width="11" height="20" rx="2"/><path d="M11 19h2"/>',
};

function rowHtml(d) {
    const ready   = d.state === 'device';
    const running = isRunning(d.serial);
    // USB ou « Débogage sans fil » (port aléatoire) : proposer le port 5555, retrouvé tout seul ensuite
    const promote = ready && (d.type === 'USB' || (d.type === 'Wi-Fi' && !d.serial.endsWith(':5555')));
    const detail  = ready
        ? [running && `En cours depuis ${started.get(d.serial)}`, d.type, d.release && `Android ${d.release}`, d.serial.replace(/:5555$/, '')]
        : [stateLabel(d.state), d.type === 'Wi-Fi' && 'cliquer pour reconnecter'];
    return `
    <div class="device-item ${selected?.serial === d.serial ? 'selected' : ''} ${ready ? '' : 'not-ready'}"
         data-serial="${escHtml(d.serial)}" tabindex="0">
        <span class="device-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[d.kind] || ICONS.phone}</svg>
            <span class="status-dot ${running ? 'running' : ready ? 'ready' : ''}"></span></span>
        <div class="device-info">
            <div class="device-model">${escHtml(d.model)}</div>
            <div class="device-detail ${running ? 'running-text' : ''}">${escHtml(detail.filter(Boolean).join(' · '))}</div>
        </div>
        ${promote ? '<button class="btn btn-sm" data-action="promote" title="Se connecter sans câble, et le retrouver automatiquement ensuite">Passer en Wi-Fi</button>' : ''}
        ${running ? '<button class="btn btn-sm btn-stop" data-action="stop">Arrêter</button>'
            : ready ? '<button class="btn btn-sm btn-go" data-action="launch" title="Lancer avec les réglages de cet appareil">Lancer</button>' : ''}
    </div>`;
}

function renderPanel() {
    const ready   = Boolean(selected) && isReady(selected.serial);
    const running = Boolean(selected) && isRunning(selected.serial);
    const d       = selected && deviceOf(selected.serial);
    $('panel-empty').hidden = Boolean(selected);
    $('panel').hidden       = !selected;
    if (!selected) return;
    $('panel-title').textContent = selected.model;
    // en session, « Relancer » n'a de sens que si un réglage a changé depuis le lancement
    const changed = running && ($('opt-record').checked || lastOpts.get(selected.serial) !== currentOpts());
    $('panel-sub').textContent   = running ? `Session en cours depuis ${started.get(selected.serial)}` : ready ? 'Prêt' : 'Déconnecté — en attente de son retour';
    $('btn-launch').textContent  = running ? 'Relancer avec ces réglages' : 'Lancer';
    $('btn-launch').disabled     = !ready;
    $('btn-launch').hidden       = running && !changed;
    $('btn-stop').hidden         = !running;
    ['btn-screenshot', 'btn-install', 'btn-displays'].forEach(id => { $(id).disabled = !ready; });
    $('btn-disconnect').hidden   = !(d?.type === 'Wi-Fi');
    syncOptions();
}

// États adb qui demandent une explication
function stateLabel(s) {
    return { unauthorized: 'Accepte la demande d\'autorisation sur l\'appareil', offline: 'Hors ligne',
             authorizing: 'Autorisation en cours', connecting: 'Connexion…' }[s] || s;
}

function escHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
                    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ============================================
// RÉGLAGES (retenus par modèle)
// ============================================
async function selectDevice({ serial, model }) {
    if (selected?.serial === serial && selected.model === model) return;    // garde les réglages en cours
    selected = { serial, model };
    localStorage.lastModel = model;
    // Profil indexé par modèle : en Wi-Fi le serial est l'IP, il change avec le DHCP,
    // et le même téléphone aurait un profil USB et un profil Wi-Fi.
    // ponytail: deux appareils du même modèle partagent un profil ; passer à ro.serialno si ça arrive
    const profile = await window.scrcpy.getProfile(model);
    if (selected.serial !== serial) return;       // autre appareil cliqué entre-temps
    applyProfile(profile || {});                  // sinon les options de l'appareil précédent restent
    $('btn-reset').hidden = !profile;
    render();
}

function applyProfile(p) {
    $('opt-fullscreen').checked  = !!p.fullscreen;
    $('opt-stay-awake').checked  = p.stayAwake !== false;    // coché par défaut
    $('opt-screen-off').checked  = !!p.screenOff;
    $('opt-new-display').checked = !!p.newDisplay;
    $('opt-record').checked      = false;
    $('opt-maxsize').value = p.maxSize   || '';
    $('opt-bitrate').value = p.bitrate   || '';
    $('options').elements.audio.value = p.audio || '';
    $('opt-extra').value   = p.extraArgs || '';
    setDisplays(p.display ? [{ id: p.display }] : [], p.display);
    $('advanced').open = Boolean(p.display || p.extraArgs);
}

function buildProfile() {
    return {
        fullscreen: $('opt-fullscreen').checked,
        stayAwake:  $('opt-stay-awake').checked,
        screenOff:  $('opt-screen-off').checked,
        newDisplay: $('opt-new-display').checked,
        maxSize:    $('opt-maxsize').value,
        bitrate:    $('opt-bitrate').value,
        audio:      $('options').elements.audio.value,
        display:    $('opt-display').value,
        extraArgs:  $('opt-extra').value,
    };
}

const currentOpts = () => buildOpts(buildProfile()).join(' ');

async function resetProfile() {
    await window.scrcpy.saveProfile(selected.model, null);
    applyProfile({});
    renderPanel();
    $('btn-reset').hidden = true;
    toast(`Réglages par défaut pour ${selected.model}`, 'info');
}

// Désactive ce que l'appareil ou un autre réglage rend impossible, et dit pourquoi
function syncOptions() {
    const sdk = deviceOf(selected?.serial)?.sdk || 0;      // 0 = inconnu : on ne bloque rien
    const audio = $('options').elements.audio;
    const minSdk = { '': 30, dup: 33, device: 0 };
    audio.forEach(r => { r.disabled = sdk > 0 && sdk < minSdk[r.value]; });
    if ([...audio].some(r => r.checked && r.disabled)) audio.value = sdk < 30 ? 'device' : '';
    $('audio-hint').textContent = !sdk || sdk >= 33
        ? { '': 'L\'appareil devient muet pendant la session.', dup: 'Certaines applis refusent d\'envoyer leur son au PC.', device: 'Rien ne sort sur le PC.' }[audio.value]
        : sdk < 30 ? 'Android trop ancien pour envoyer le son au PC : il reste sur l\'appareil.'
        : 'Le son sur les deux demande Android 13 ou plus.';
    $('opt-display').disabled = $('opt-new-display').checked;
}

function setDisplays(list, value = '') {
    $('opt-display').innerHTML = '<option value="">Écran principal</option>' + list.filter(d => d.id !== '0')
        .map(d => `<option value="${escHtml(d.id)}">Écran ${escHtml(d.id)}${d.size ? ` (${escHtml(d.size)})` : ''}</option>`).join('');
    $('opt-display').value = value;
}

function detectDisplays() {
    const { serial } = selected, current = $('opt-display').value;
    return busy($('btn-displays'), 'Détection…', async () => {
        const { displays, msg } = await window.scrcpy.listDisplays(serial);
        if (selected.serial !== serial) return;
        if (!displays.length) return toast('Écrans introuvables : ' + msg, 'error');
        setDisplays(displays, displays.some(d => d.id === current) ? current : '');
        toast(displays.length > 1 ? `${displays.length} écrans trouvés` : 'Cet appareil n\'a qu\'un écran', 'info');
    });
}

// ============================================
// SESSION
// ============================================
async function launchScrcpy() {
    const { serial, model } = selected;
    const opts   = buildOpts(buildProfile());
    const record = $('opt-record').checked;
    $('opt-record').checked = false;
    log(`Lancement de ${model}`);
    lastOpts.set(serial, opts.join(' '));
    const r = await busy($('btn-launch'), 'Lancement…', () => window.scrcpy.launch({ serial, model, opts, record }));
    if (r?.status === 'error') {
        log(r.message, 'error');
        toast('Erreur scrcpy : ' + r.message, 'error');
    }
    lastRenderKey = null;
    render();                        // busy() a remis l'ancien libellé, l'heure de début a pu changer
}

function stopScrcpy(serial) { return window.scrcpy.stop(serial); }

function screenshot() {
    const { serial, model } = selected;
    return busy($('btn-screenshot'), 'Capture…', async () => {
        const r = await window.scrcpy.screenshot(serial, model);
        log(r.ok ? `Capture enregistrée : ${r.file}` : `Capture impossible : ${r.msg}`, r.ok ? 'ok' : 'error');
        if (r.ok) toast('Capture copiée et enregistrée — cliquer pour la voir', 'success', () => window.scrcpy.showFile(r.file));
        else toast(`Capture impossible : ${r.msg}`, 'error');
    });
}

function installApk() {
    const { serial, model } = selected;
    return busy($('btn-install'), 'Installation…', async () => {
        const r = await window.scrcpy.install(serial);
        if (!r) return;              // annulé
        log(r.ok ? `${r.name} installé sur ${model}` : `Installation de ${r.name} refusée : ${r.msg}`, r.ok ? 'ok' : 'error');
        toast(r.ok ? `${r.name} installé` : `Installation refusée : ${r.msg}`, r.ok ? 'success' : 'error');
    });
}

// ============================================
// ACTIVITÉ / NOTIFICATIONS
// ============================================
// key : un appareil en veille va et vient sans arrêt, on ne garde que sa dernière ligne
function log(text, type = 'info', key) {
    const el  = $('terminal');
    const div = document.createElement('div');
    div.className = 'line-' + type;
    if (key) {
        el.querySelectorAll('[data-key]').forEach(l => { if (l.dataset.key === key) l.remove(); });
        div.dataset.key = key;
    }
    div.textContent = `${new Date().toLocaleTimeString('fr-FR')}  ${text}`;
    el.appendChild(div);
    while (el.childElementCount > 300) el.firstElementChild.remove();
    el.scrollTop = el.scrollHeight;
}

function toast(msg, type = 'success', onClick) {
    const el = document.createElement(onClick ? 'button' : 'div');
    el.className = `toast toast-${type}`;
    el.textContent = msg;
    if (onClick) el.addEventListener('click', onClick);
    $('toast-container').appendChild(el);
    setTimeout(() => el.classList.add('show'), 10);
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, onClick || type === 'error' ? 7000 : 3000);
}
