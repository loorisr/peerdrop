# peerdrop

Transfert de fichiers directement d'un navigateur à l'autre, avec un code de 8 lettres.
Site 100 % statique : pas de compte, pas de serveur à héberger, pas d'étape de build.

1. Ouvrez la page sur les deux appareils.
2. Saisissez sur l'un le code affiché sur l'autre (ou scannez le QR code, ou envoyez le lien).
3. Déposez des fichiers, dans les deux sens.

Un transfert coupé reprend où il en était tant que les deux pages restent ouvertes.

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
| `js/transfer.js` | Protocole de transfert : reprise, annulation, contrôle de flux |
| `js/storage.js` | Écriture sur disque pendant la réception |
| `js/app.js` | Interface |

## Limites

- **Certains réseaux bloquent le P2P** (4G/5G, entreprises, hôtels). Sans serveur relais TURN, la connexion y est impossible ; la page le signale. Deux appareils sur le même Wi-Fi se connectent presque toujours.
- **Les deux pages doivent rester ouvertes.** Sur mobile, changer d'application peut mettre le transfert en pause.
- **Gros fichiers** : ils sont écrits sur disque pendant la réception, sauf en navigation privée et sur Safari avant la version 26, où ils restent en mémoire ou sont limités en taille. Il faut temporairement deux fois la place du fichier : la copie du navigateur, puis celle enregistrée.
- **Deux appareils par code**, et pas de dossiers (à compresser en `.zip`).

## Sécurité

Qui connaît le code peut se connecter : ne le partagez qu'avec le destinataire. Une fois deux appareils connectés, un troisième est refusé.

Le code (environ 36 bits) n'est jamais publié. Les relais ne voient qu'un identifiant qui en est dérivé par PBKDF2 (1 million d'itérations), ce qui rend la recherche par force brute coûteuse, mais pas impossible pour un attaquant très motivé qui surveillerait les relais. Pour des données très sensibles, chiffrez le fichier avant de l'envoyer, ou utilisez un outil à échange authentifié comme [pTransfer](https://github.com/andrewtheguy/ptransfer).

## Développement

```sh
npm install
npm start        # http://localhost:8080
npm test         # Chromium, relais simulé (npx playwright install chromium la première fois)
npm run vendor   # régénère vendor/ après une mise à jour de Trystero
```
