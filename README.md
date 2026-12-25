# peerdrop

Transfert de fichiers directement d'un navigateur à l'autre, avec un code de 8 lettres.
Site 100 % statique : pas de compte, pas de serveur à héberger, pas d'étape de build.

1. Ouvrez la page sur les deux appareils.
2. Saisissez sur l'un le code affiché sur l'autre (ou scannez le QR code, ou envoyez le lien).
3. Déposez des fichiers, dans les deux sens.

Un transfert coupé reprend où il en était tant que les deux pages restent ouvertes.

L'interface est en français ou en anglais selon la langue du navigateur.

## Mise en ligne

Dans **Settings → Pages**, choisir *Deploy from a branch*, puis la branche `main` et le dossier `/ (root)`.
Avec un compte GitHub gratuit, le dépôt doit être public.

## Fonctionnement

| Étape | Par où ça passe |
| --- | --- |
| Mise en relation | Relais [Nostr](https://nostr.com) publics, via [Trystero](https://github.com/dmotz/trystero) : quelques Ko chiffrés |
| Découverte de l'adresse publique | STUN de Cloudflare et Google |
| Fichiers | Directement entre les deux navigateurs (WebRTC, chiffré) |

Les relais et serveurs STUN se changent dans [`js/config.js`](js/config.js).

| Fichier | Rôle |
| --- | --- |
| `js/code.js` | Génération du code et dérivation du salon |
| `js/link.js` | Connexion et reconnexion des deux pages |
| `js/lock.js` | Mot de passe facultatif : clés et canal chiffré |
| `js/transfer.js` | Protocole de transfert : reprise, annulation, contrôle de flux |
| `js/storage.js` | Écriture sur disque pendant la réception |
| `js/app.js` | Interface |
| `js/i18n.js` | Textes en français et en anglais |

## Limites

- **Certains réseaux bloquent le P2P** (4G/5G, entreprises, hôtels). Sans serveur relais TURN, la connexion y est impossible ; la page le signale. Deux appareils sur le même Wi-Fi se connectent presque toujours.
- **Les deux pages doivent rester ouvertes.** Sur mobile, changer d'application peut mettre le transfert en pause.
- **Gros fichiers** : ils sont écrits sur disque pendant la réception, sauf en navigation privée et sur Safari avant la version 26, où ils restent en mémoire ou sont limités en taille. Il faut temporairement deux fois la place du fichier : la copie du navigateur, puis celle enregistrée.
- **Deux appareils par code**, et pas de dossiers (à compresser en `.zip`).

## Sécurité

Qui connaît le code peut se connecter : ne le partagez qu'avec le destinataire. Une fois deux appareils connectés, un troisième est refusé.

Le code (environ 36 bits) n'est jamais publié. Les relais ne voient qu'un identifiant qui en est dérivé par PBKDF2 (1 million d'itérations), ce qui rend la recherche par force brute coûteuse, mais pas impossible pour un attaquant très motivé qui surveillerait les relais.

### Mot de passe

L'appareil qui affiche le code peut ajouter un mot de passe, demandé à l'autre avant toute connexion. Il protège les fichiers même si quelqu'un d'autre a obtenu le code :

- le contenu et les noms des fichiers sont chiffrés en AES-256-GCM, en plus du chiffrement de WebRTC, avec une clé tirée du mot de passe (PBKDF2, 1 million d'itérations) et propre à chaque connexion ;
- chaque page prouve à l'autre qu'elle le connaît, sans l'envoyer ;
- après cinq erreurs, le code est remplacé.

Donnez-le par un autre moyen que le lien. Choisissez une phrase plutôt qu'un mot court : quelqu'un qui a le code et se fait passer pour l'appareil d'en face pourrait enregistrer une tentative de connexion, puis essayer des mots de passe hors ligne. [pTransfer](https://github.com/andrewtheguy/ptransfer) utilise un échange (SPAKE2) qui empêche aussi cela.

Le mot de passe protège le trajet, pas le fichier une fois reçu : il est enregistré en clair chez le destinataire.

## Développement

```sh
npm install
npm start        # http://localhost:8080
npm test         # Chromium, relais simulé (npx playwright install chromium la première fois)
npm run vendor   # régénère vendor/ après une mise à jour de Trystero
```
