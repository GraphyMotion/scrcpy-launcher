# scrcpy launcher

Une interface graphique Windows pour [scrcpy](https://github.com/Genymobile/scrcpy), l'outil qui affiche et contrôle un appareil Android (téléphone, tablette, box TV) depuis le PC.

> Projet indépendant et non officiel, sans lien avec Genymobile ni avec l'équipe de scrcpy. Ce dépôt ne contient ni scrcpy ni adb : chacun les télécharge depuis leurs sources officielles.

scrcpy s'utilise normalement en ligne de commande. Ce launcher évite de taper des commandes : il trouve tes appareils, les connecte en Wi-Fi, retient tes réglages pour chaque appareil, et ouvre scrcpy en un clic.

## Fonctionnalités

- **Liste des appareils en direct** : un appareil branché, débranché ou qui change d'état apparaît immédiatement, avec sa version d'Android.
- **Lancement en un clic** depuis la liste, avec les réglages de cet appareil.
- **Réglages retenus automatiquement** par modèle : résolution, débit vidéo, son, plein écran, écran virtuel… conservés même si l'adresse IP change.
- **Changement de réglages en cours de session** : dès qu'un réglage change, « Relancer avec ces réglages » rouvre scrcpy avec le nouveau son, la nouvelle résolution, etc.
- **Trois façons d'ajouter un appareil** : câble USB puis passage en Wi-Fi en un clic, recherche sur le réseau, ou code d'association (« Débogage sans fil » d'Android 11+, sans câble).
- **Reconnexion automatique** des appareils connus dès qu'ils se rallument (vérification toutes les 15 s).
- **Relance automatique** : si un appareil décroche pendant une session, scrcpy repart quand il revient dans les 3 minutes.
- **Choix du son** : sur le PC, sur l'appareil, ou sur les deux en même temps.
- **Capture d'écran** (fichier et presse-papiers), **enregistrement vidéo** de la session, **installation d'APK**.
- **Journal** des connexions, sessions et erreurs dans `sessions.log`.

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

### Ajouter un appareil

Le bouton **Ajouter un appareil** propose trois méthodes.

**Avec un câble USB**
1. Brancher l'appareil et accepter la fenêtre « Autoriser le débogage USB ? » (cocher « Toujours autoriser »).
2. Il apparaît dans la liste. Cliquer sur **Passer en Wi-Fi**.
3. Quand il apparaît avec son adresse IP, le câble peut être débranché.

**Déjà sur le réseau** (box Android TV, ou appareil déjà passé en Wi-Fi) : **Chercher sur le réseau**, ou saisir son adresse IP.

**Sans câble, avec un code** (Android 11 et plus) : sur l'appareil, *Options pour les développeurs → Débogage sans fil → Associer l'appareil avec un code*, puis recopier l'adresse et le code. Ce mode change de port à chaque activation : cliquer ensuite sur **Passer en Wi-Fi** pour que l'appareil soit retrouvé automatiquement.

### Lancer une session

Cliquer sur **Lancer** dans la liste, ou sur l'appareil pour voir et changer ses réglages d'abord. Tout changement est retenu pour ce modèle ; **Réinitialiser** revient aux réglages par défaut.

### Réglages

| Réglage | Effet |
|---|---|
| Résolution max | Limite la taille de l'image (utile en Wi-Fi lent) |
| Débit vidéo | Qualité de l'image ; baisser si elle saccade |
| Son | **PC** : l'appareil devient muet (comportement normal de scrcpy).<br>**Les deux** : Android 13 ou plus ; certaines applis refusent d'envoyer leur son au PC.<br>**Appareil** : rien sur le PC. |
| Plein écran | Ouvre la fenêtre en plein écran |
| Garder l'appareil éveillé | Empêche sa mise en veille pendant la session |
| Éteindre l'écran de l'appareil | L'image continue sur le PC |
| Affichage virtuel | Crée un second écran, redimensionnable avec la fenêtre |
| Enregistrer la session | Vidéo `.mkv` dans `Vidéos\scrcpy`, pour un seul lancement |
| Avancé → Écran à afficher | Pour les appareils qui en ont plusieurs (**Détecter**) |
| Avancé → Options supplémentaires | Toute autre [option de scrcpy](https://github.com/Genymobile/scrcpy#user-documentation) ; guillemets acceptés |

### Autres boutons

- **Actualiser** : reconnecte tout de suite les appareils connus.
- **Tout déconnecter** : coupe les connexions Wi-Fi et met la reconnexion automatique en pause, jusqu'à Actualiser.
- **Connus, éteints ou hors réseau** : cliquer sur un nom pour essayer de le connecter, **Oublier** pour le retirer.

## Dépannage

| Message | Solution |
|---|---|
| *Accepte la demande d'autorisation sur l'appareil* | Regarder l'écran de l'appareil et accepter le débogage USB |
| *ne répond pas — appareil éteint ou ADB Wi-Fi désactivé* | Allumer l'appareil, vérifier qu'il est sur le même réseau, ou refaire le passage USB → Wi-Fi (le mode Wi-Fi d'ADB se désactive souvent au redémarrage du téléphone) |
| L'appareil reste grisé « hors ligne » | Il est réinitialisé automatiquement ; sinon cliquer dessus |
| La fenêtre scrcpy ne s'ouvre pas | Le message d'erreur de scrcpy s'affiche dans **Activité** et dans le **Journal complet** |
| *la capture d'écran a planté sur l'appareil* | Le serveur scrcpy ne fonctionne pas sur cette version d'Android : essayer une autre version de scrcpy |
| *cet appareil refuse à adb l'accès à son écran* | Android d'une box mal configuré par son fabricant. Si la box est rootée, le launcher le contourne tout seul en lançant le serveur scrcpy avec le compte `system` (`adb-system.cmd`), sans rien modifier sur l'appareil |
| *Les menus s'affichent, mais les vidéos sont noires* | Sur certaines box, la vidéo est envoyée directement à la télé sans passer par l'écran d'Android : aucune capture ne peut la voir. La télécommande depuis le PC fonctionne quand même |

## Fichiers créés par le launcher

Ces fichiers restent sur ton PC et ne sont pas dans ce dépôt :

- `known-devices.json` : adresses Wi-Fi des appareils déjà connectés
- `profiles.json` : réglages enregistrés par modèle
- `sessions.log` : journal

## Fonctionnement technique

- **Electron** : `main.js` (processus principal : ADB, scrcpy, fichiers), `renderer.js` + `index.html` (interface), `preload.js` (pont entre les deux).
- La liste des appareils vient du flux **`host:track-devices`** du serveur ADB (port 5037) : ADB envoie chaque changement, aucun sondage en boucle. Le décodage de ce flux est dans `track.js`, avec un auto-test : `node track.js`. Les options passées à scrcpy sont construites dans `opts.js` (`node opts.js`).
- Au démarrage, une seule requête externe : la dernière version de scrcpy sur l'API GitHub, pour signaler une mise à jour.
- Avant chaque `adb connect`, une **sonde TCP de 400 ms** vérifie que l'appareil répond : sans elle, `adb connect` vers une adresse éteinte bloque environ 20 secondes sous Windows.
- scrcpy est lancé en processus détaché. Son code de sortie déclenche la relance automatique : `2` signifie « appareil déconnecté pendant la session ».

## Mettre à jour scrcpy

Télécharger la nouvelle version de scrcpy et remplacer ses fichiers dans le dossier du launcher. Supprimer aussi les anciennes `.dll` dont le nom a changé (par exemple `avcodec-62.dll` remplacé par `avcodec-63.dll`). Le launcher n'a pas besoin d'être modifié.

## Licence

[MIT](LICENSE). scrcpy est développé par Genymobile sous licence Apache 2.0 et n'est pas inclus dans ce dépôt.
