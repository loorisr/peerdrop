# peerdrop

**→ [loorisr.github.io/peerdrop](https://loorisr.github.io/peerdrop/)**

Transfert de fichiers directement d'un navigateur à l'autre, avec un code de 8 lettres et un mot de passe facultatif.
Site 100 % statique : pas de compte, pas de serveur à héberger, pas d'étape de build.

1. Ouvrez la page sur les deux appareils.
2. Saisissez sur l'un le code affiché sur l'autre (ou scannez le QR code, ou envoyez le lien).
3. Déposez des fichiers, dans les deux sens.

Un transfert coupé reprend où il en était tant que les deux pages restent ouvertes. Vitesse et temps restant s'affichent des deux côtés, par fichier et pour l'ensemble, et la progression dans le titre de l'onglet. L'appareil qui reçoit accepte une fois ; les fichiers suivants de la même connexion arrivent sans redemander.

L'interface est en français ou en anglais selon la langue du navigateur.

## Héberger sa propre copie

Copiez le dépôt, puis changez `APP_ID` dans `js/config.js` et le lien « Code source » dans `index.html`. Dans **Settings → Pages**, choisir *Deploy from a branch*, puis la branche `main` et le dossier `/ (root)`.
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
| `js/speed.js` | Vitesse et détection des blocages |
| `js/app.js` | Interface |
| `js/i18n.js` | Textes en français et en anglais |

## Limites

- **Certains réseaux bloquent le P2P** (4G/5G, entreprises, hôtels). Sans serveur relais TURN, la connexion y est impossible ; la page le signale. Deux appareils sur le même Wi-Fi se connectent presque toujours.
- **Les deux pages doivent rester ouvertes.** Sur mobile, changer d'application peut mettre le transfert en pause.
- **Gros fichiers** : ils sont écrits sur disque pendant la réception, sauf en navigation privée et sur Safari avant la version 26, où ils restent en mémoire ou sont limités en taille. Il faut temporairement deux fois la place du fichier : la copie du navigateur, puis celle enregistrée.
- **Deux appareils par code**, et pas de dossiers (à compresser en `.zip`).

## Sécurité

Convient aux échanges courants entre appareils ou avec des proches. Pour un contenu sensible, **ajoutez un mot de passe**. Le code n'a pas été audité par un tiers : pour un secret dont la fuite serait grave, chiffrez le fichier avant de l'envoyer.

| Qui | Sans mot de passe | Avec mot de passe |
| --- | --- | --- |
| Relais, STUN, réseau Wi-Fi | Ne voient ni le code, ni les fichiers, ni leurs noms | Idem |
| Quelqu'un qui a le code | **Peut se connecter à la place du destinataire**, ou s'intercaler entre les deux | Ne peut rien recevoir ni envoyer |
| Troisième appareil | Refusé une fois les deux autres connectés | Idem |

### Le code

Il donne accès au transfert : ne le partagez qu'avec le destinataire, et vérifiez que le nom d'appareil affiché est plausible (il est déclaré par l'autre page, ce n'est pas une preuve).

Il compte environ 36 bits. Les relais ne voient qu'un identifiant qui en est dérivé par PBKDF2 (1 million d'itérations). Calculer cet identifiant pour tous les codes possibles demanderait de l'ordre de cent jours à une carte graphique haut de gamme de 2022, une seule fois pour tous les codes : hors de portée d'un curieux, pas d'un attaquant motivé qui exploiterait un relais. Le mot de passe protège aussi de ce cas.

### Le mot de passe

L'appareil qui affiche le code peut en ajouter un, demandé à l'autre avant toute connexion :

- le contenu et les noms des fichiers sont chiffrés en AES-256-GCM, en plus du chiffrement de WebRTC, avec une clé tirée du mot de passe (PBKDF2, 1 million d'itérations) et propre à chaque connexion ;
- il n'est jamais envoyé, même haché : chaque page prouve à l'autre qu'elle le connaît, avec une valeur qui change à chaque connexion ;
- après cinq erreurs, le code est remplacé.

Donnez-le par un autre moyen que le lien, et choisissez une phrase plutôt qu'un mot court : quelqu'un qui a le code et se fait passer pour l'appareil d'en face pourrait enregistrer une tentative de connexion, puis essayer des mots de passe hors ligne. [pTransfer](https://github.com/andrewtheguy/ptransfer) utilise un échange (SPAKE2) qui empêche aussi cela.

### Bon à savoir

- **Adresse IP** : les deux appareils voient celle de l'autre, comme dans toute connexion directe. Les relais et serveurs STUN voient celle de leurs visiteurs.
- **Accord avant réception** : rien n'est reçu avant un clic sur « Accepter », ni placé dans vos téléchargements avant « Enregistrer ». L'accord vaut pour toute la connexion ; il est redemandé si l'autre page est rechargée.
- **Ordinateur partagé** : un fichier reçu reste dans le stockage interne du navigateur, non chiffré, jusqu'à la prochaine ouverture de peerdrop. Utilisez une fenêtre de navigation privée, qui efface tout à la fermeture.
- **Mot de passe en mémoire** : la page qui affiche le code le garde en clair dans son onglet (`sessionStorage`), pour survivre à un rechargement, jusqu'à la fermeture de l'onglet.
- **Liens inconnus** : un lien peerdrop connecte aussitôt à celui qui l'a créé. Pour envoyer un fichier, ouvrez la page vous-même.
- **Autres sites** : intégrée dans un autre site, la page refuse de se connecter.
- **Hébergement** : qui contrôle le compte GitHub contrôle le code servi. Les autres sites publiés sous le même `….github.io` partagent aussi le stockage du navigateur.

Les bibliothèques sont incluses dans le dépôt, à version fixe : la page ne charge aucun script d'un autre site.

## Développement

```sh
npm install
npm start        # http://localhost:8080
npm test         # Chromium, relais simulé (npx playwright install chromium la première fois)
npm run vendor   # régénère vendor/ après une mise à jour de Trystero
```
