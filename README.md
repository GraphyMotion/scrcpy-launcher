# scrcpy launcher

Une interface graphique Windows pour [scrcpy](https://github.com/Genymobile/scrcpy), l'outil qui affiche et contrôle un appareil Android (téléphone, tablette, box TV) depuis le PC.

> Projet indépendant et non officiel, sans lien avec Genymobile ni avec l'équipe de scrcpy. Ce dépôt ne contient ni scrcpy ni adb : chacun les télécharge depuis leurs sources officielles.

scrcpy s'utilise normalement en ligne de commande. Ce launcher évite de taper des commandes : il trouve tes appareils, les connecte en Wi-Fi, retient tes réglages pour chaque appareil, et ouvre scrcpy en un clic.

## Fonctionnalités

- **Liste des appareils en direct** : un appareil branché, débranché ou qui change d'état apparaît dans la liste immédiatement, sans bouton à cliquer.
- **Passage USB → Wi-Fi en un clic** : branche l'appareil une fois en USB, clique sur 📶 Wi-Fi, puis débranche le câble.
- **Scan du réseau** : cherche les appareils Android qui acceptent ADB sur le réseau du PC (quel que soit ce réseau), en moins d'une seconde.
- **Reconnexion automatique** : les appareils déjà connectés une fois sont reconnectés dès qu'ils se rallument (vérification toutes les 15 s).
- **Relance automatique** : si un appareil décroche pendant une session (Wi-Fi instable), scrcpy se relance tout seul quand il revient dans les 3 minutes.
- **Profils par modèle** : résolution, débit vidéo, plein écran, écran virtuel, son… enregistrés par modèle d'appareil, donc conservés même si son adresse IP change.
- **Choix du son** : sur le PC, sur l'appareil, ou sur les deux en même temps.
- **Journal** : chaque connexion, session et erreur est affichée dans le terminal intégré et enregistrée dans `sessions.log`.

## Prérequis

- **Windows 10 ou 11** (64 bits)
- **[Node.js](https://nodejs.org/)** 18 ou plus récent
- Sur chaque appareil Android : **Options pour les développeurs** activées, avec le **Débogage USB** activé.
  *(Paramètres → À propos → appuyer 7 fois sur « Numéro de build », puis Options pour les développeurs → Débogage USB.)*

## Installation

1. Télécharger ce dépôt (bouton **Code → Download ZIP**, ou `git clone`) et le placer dans un dossier, par exemple `C:\scrcpy-launcher`.
2. Télécharger **`scrcpy-win64-vX.Y.zip`** depuis les [releases de scrcpy](https://github.com/Genymobile/scrcpy/releases) (testé avec scrcpy 5.0.1).
3. Dézipper son contenu **directement dans le dossier du launcher** : `scrcpy.exe`, `adb.exe`, `scrcpy-server` et les `.dll` doivent se trouver à côté de `main.js`.
4. Ouvrir un terminal dans ce dossier et installer Electron :
   ```
   npm install
   ```
5. Double-cliquer sur **`lance.bat`**. Tu peux créer un raccourci vers ce fichier sur le Bureau.

## Utilisation

### Connecter un appareil pour la première fois

**En USB, puis en Wi-Fi (le plus simple)**
1. Brancher l'appareil au PC en USB.
2. Accepter la fenêtre « Autoriser le débogage USB ? » sur l'appareil (cocher « Toujours autoriser »).
3. L'appareil apparaît dans la liste. Cliquer sur **📶 Wi-Fi** à côté de lui.
4. Quand il apparaît avec son adresse IP, le câble peut être débranché.

**Directement en Wi-Fi**
Si l'appareil accepte déjà ADB sur le port 5555 (cas de beaucoup de box Android TV), taper son adresse IP dans le champ de connexion (`192.168.1.50` ou `192.168.1.50:5555`), ou cliquer sur **Scan réseau**.

> Le « Débogage sans fil » d'Android 11+ (appairage par code, port aléatoire) n'est pas géré. Passer par l'USB une fois, comme ci-dessus.

Une fois connecté, l'appareil est mémorisé et reconnecté automatiquement les fois suivantes.

### Lancer une session

1. Cliquer sur un appareil dans la liste.
2. Régler les options (voir ci-dessous) puis cliquer sur **▶ Lancer Scrcpy**.
3. **💾 Sauvegarder profil** garde ces réglages pour ce modèle d'appareil.

### Options

| Option | Effet |
|---|---|
| Résolution max | Limite la taille de l'image (utile en Wi-Fi lent) |
| Bitrate | Qualité vidéo ; baisser si l'image saccade |
| 🔊 Son | **Sur le PC** : le son passe sur le PC et l'appareil devient muet (comportement normal de scrcpy).<br>**Sur le PC et l'appareil** : le son sort des deux côtés (Android 13 ou plus ; certaines applis refusent d'envoyer leur son au PC).<br>**Sur l'appareil seulement** : rien sur le PC. |
| Display ID | Afficher un autre écran de l'appareil (liste avec **ℹ️ Écrans**) |
| Args supplémentaires | Toute autre [option de scrcpy](https://github.com/Genymobile/scrcpy#user-documentation), séparées par des espaces |
| Plein écran | Ouvre la fenêtre en plein écran |
| Garder actif | Empêche l'écran de l'appareil de s'éteindre pendant la session |
| Affichage virtuel | Crée un second écran sur l'appareil, redimensionnable avec la fenêtre (mode bureau, DeX…) |

Le son se choisit au lancement : scrcpy ne permet pas de le changer pendant une session. Pour changer, fermer la fenêtre et relancer.

### Boutons

- **Scanner** : reconnecte tout de suite les appareils déjà connus.
- **Scan réseau** : cherche de nouveaux appareils sur le réseau local.
- **Tout déconnecter** : coupe toutes les connexions Wi-Fi et met en pause la reconnexion automatique (jusqu'au prochain Scanner).
- Cliquer sur un appareil **grisé** (hors ligne) tente de le reconnecter.

## Dépannage

| Message | Solution |
|---|---|
| *accepte la demande d'autorisation sur l'appareil* | Regarder l'écran de l'appareil et accepter le débogage USB |
| *aucune réponse (appareil éteint ou ADB Wi-Fi désactivé)* | Allumer l'appareil, vérifier qu'il est sur le même réseau, ou refaire le passage USB → Wi-Fi (le mode Wi-Fi d'ADB se désactive souvent au redémarrage du téléphone) |
| L'appareil reste grisé « hors ligne » | Il est réinitialisé automatiquement ; sinon cliquer dessus |
| La fenêtre scrcpy ne s'ouvre pas | Le message d'erreur de scrcpy s'affiche dans le terminal intégré et dans `sessions.log` |

## Fichiers créés par le launcher

Ces fichiers restent sur ton PC et ne sont pas dans ce dépôt :

- `known-devices.json` : adresses Wi-Fi des appareils déjà connectés
- `profiles.json` : réglages enregistrés par modèle
- `sessions.log` : journal

## Fonctionnement technique

- **Electron** : `main.js` (processus principal : ADB, scrcpy, fichiers), `renderer.js` + `index.html` (interface), `preload.js` (pont entre les deux).
- La liste des appareils vient du flux **`host:track-devices`** du serveur ADB (port 5037) : ADB envoie chaque changement, aucun sondage en boucle. Le décodage de ce flux est dans `track.js`, avec un auto-test : `node track.js`.
- Avant chaque `adb connect`, une **sonde TCP de 400 ms** vérifie que l'appareil répond : sans elle, `adb connect` vers une adresse éteinte bloque environ 20 secondes sous Windows.
- scrcpy est lancé en processus détaché. Son code de sortie déclenche la relance automatique : `2` signifie « appareil déconnecté pendant la session ».

## Mettre à jour scrcpy

Télécharger la nouvelle version de scrcpy et remplacer ses fichiers dans le dossier du launcher. Supprimer aussi les anciennes `.dll` dont le nom a changé (par exemple `avcodec-62.dll` remplacé par `avcodec-63.dll`). Le launcher n'a pas besoin d'être modifié.

## Licence

[MIT](LICENSE). scrcpy est développé par Genymobile sous licence Apache 2.0 et n'est pas inclus dans ce dépôt.
