// Textes de l'interface. La langue suit celle du navigateur ; l'anglais sert de
// repli pour toutes les autres.
export const MESSAGES = {
  fr: {
    tagline: "Vos fichiers, d'un navigateur à l'autre.",
    footer: "Les fichiers passent directement d'un appareil à l'autre, chiffrés. Gardez les deux pages ouvertes pendant le transfert.",
    source: 'Code source',

    yourCode: 'Votre code',
    codeHelp: "À saisir sur l'autre appareil, ou scannez le QR code.",
    qrLabel: 'QR code du lien',
    copyLink: 'Copier le lien',
    linkCopied: 'Lien copié',
    share: 'Partager',
    haveCode: 'Vous avez reçu un code ?',
    codeLength: 'Un code comporte {length} lettres.',
    ownCode: "C'est le code de cette page : saisissez-le sur l'autre appareil.",

    protect: 'Protéger par un mot de passe',
    protectHelp: "Il sera demandé à l'autre appareil. Donnez-le à part : il n'est pas dans le lien.",
    password: 'Mot de passe',
    passwordMissing: "Choisissez un mot de passe : sans lui, l'autre appareil ne pourra pas se connecter.",
    unlock: 'Valider',
    unlocking: 'Vérification…',
    wrongPassword: 'Mot de passe incorrect.',
    tooManyAttempts: 'Trop de mots de passe incorrects : le code a été remplacé.',
    protected: 'Les fichiers et leurs noms sont chiffrés avec le mot de passe.',

    waiting: "En attente de l'autre appareil…",
    joining: 'Connexion en cours',
    locked: 'Mot de passe demandé par',
    connected: 'Connecté à',
    lost: 'Connexion perdue',
    lostHelp: "Si l'autre appareil revient avec ce code, les transferts reprendront.",
    slow: "Pas de réponse. Vérifiez le code, et que la page est toujours ouverte sur l'autre appareil.",
    device: '{browser} sur {system}',
    unknownDevice: 'un navigateur',
    cancel: 'Annuler',
    disconnect: 'Déconnecter',
    newCode: 'Nouveau code',
    confirmLeave: 'Interrompre les transferts en cours ?',
    outdated: "Les deux appareils n'ont pas la même version de peerdrop. Rechargez la page sur chacun.",
    framed: "Par sécurité, peerdrop ne fonctionne pas à l'intérieur d'un autre site.",
    openPage: 'Ouvrir peerdrop',

    request: 'Recevoir {count} fichiers ({size}) ?',
    requestOne: 'Recevoir un fichier ({size}) ?',
    requestHelp: 'Les suivants arriveront sans redemander, tant que cette connexion dure.',
    requestTitle: 'À accepter',
    accept: 'Accepter',
    refuse: 'Refuser',

    'relay-failed': 'Impossible de joindre les relais de mise en relation. Vérifiez votre connexion à Internet, puis rechargez la page.',
    'peer-connect-failed': "L'autre appareil a été trouvé, mais un des deux réseaux bloque la connexion directe. Essayez avec les deux appareils sur le même Wi-Fi.",
    'room-full': 'Deux appareils utilisent déjà ce code. Créez-en un nouveau.',
    'setup-failed': 'Ce navigateur ne permet pas la connexion directe. Essayez avec une version récente de Firefox, Chrome ou Safari.',

    drop: 'Déposez vos fichiers ici',
    dropEarly: "Déposez vos fichiers ici, ils partiront dès que l'autre appareil sera là",
    pick: 'Choisir des fichiers',
    noFolders: 'Les dossiers ne peuvent pas être envoyés tels quels : compressez-les en .zip.',

    files: 'Fichiers',
    saveAll: 'Tout enregistrer',
    save: 'Enregistrer',
    progress: 'Progression de {name}',
    sent: 'envoyé',
    received: 'reçu',
    saved: 'enregistré',
    cancelled: 'annulé',
    queued: 'en attente',
    toAccept: "à accepter sur l'autre appareil",
    partial: '{done} sur {total}',
    remaining: '{time} restantes',
    remainingOne: '{time} restante',
    stalled: 'en attente du réseau',
    'total-out': 'Envoi du fichier {index} sur {count}',
    'total-in': 'Réception du fichier {index} sur {count}',
    units: 'o Ko Mo Go To',
    'failed-read': 'Lecture impossible : le fichier a été modifié ou déplacé',
    'failed-write': "Écriture impossible sur l'appareil qui reçoit",
    'failed-quota': "Pas assez de place dans le navigateur qui reçoit. S'il est en navigation privée, essayez une fenêtre normale",
    'failed-too-big': 'Trop gros pour le navigateur qui reçoit',
    'failed-gone': "Interrompu : l'autre page a été rechargée",
    'failed-refused': "Refusé par l'autre appareil",
    failed: 'Échec du transfert'
  },
  en: {
    tagline: 'Your files, from one browser to another.',
    footer: 'Files go straight from one device to the other, encrypted. Keep both pages open during the transfer.',
    source: 'Source code',

    yourCode: 'Your code',
    codeHelp: 'Enter it on the other device, or scan the QR code.',
    qrLabel: 'QR code for the link',
    copyLink: 'Copy link',
    linkCopied: 'Link copied',
    share: 'Share',
    haveCode: 'Got a code?',
    codeLength: 'A code is {length} letters long.',
    ownCode: "That's this page's own code: enter it on the other device.",

    protect: 'Protect with a password',
    protectHelp: "The other device will be asked for it. Share it separately: it isn't in the link.",
    password: 'Password',
    passwordMissing: "Choose a password: without it, the other device can't connect.",
    unlock: 'Continue',
    unlocking: 'Checking…',
    wrongPassword: 'Wrong password.',
    tooManyAttempts: 'Too many wrong passwords: the code has been replaced.',
    protected: 'Files and their names are encrypted with the password.',

    waiting: 'Waiting for the other device…',
    joining: 'Connecting',
    locked: 'Password required by',
    connected: 'Connected to',
    lost: 'Connection lost',
    lostHelp: 'If the other device comes back with this code, transfers will resume.',
    slow: 'No answer. Check the code, and that the page is still open on the other device.',
    device: '{browser} on {system}',
    unknownDevice: 'a browser',
    cancel: 'Cancel',
    disconnect: 'Disconnect',
    newCode: 'New code',
    confirmLeave: 'Stop the transfers in progress?',
    outdated: 'The two devices have different versions of peerdrop. Reload the page on both.',
    framed: "For your safety, peerdrop doesn't work inside another site.",
    openPage: 'Open peerdrop',

    request: 'Receive {count} files ({size})?',
    requestOne: 'Receive a file ({size})?',
    requestHelp: 'Later ones will arrive without asking, for as long as this connection lasts.',
    requestTitle: 'Accept files?',
    accept: 'Accept',
    refuse: 'Decline',

    'relay-failed': "Can't reach the relays that introduce the two devices. Check your Internet connection, then reload the page.",
    'peer-connect-failed': 'The other device was found, but one of the two networks blocks direct connections. Try with both devices on the same Wi-Fi.',
    'room-full': 'Two devices are already using this code. Create a new one.',
    'setup-failed': "This browser doesn't support direct connections. Try a recent version of Firefox, Chrome or Safari.",

    drop: 'Drop your files here',
    dropEarly: "Drop your files here, they'll be sent as soon as the other device connects",
    pick: 'Choose files',
    noFolders: "Folders can't be sent as they are: compress them into a .zip first.",

    files: 'Files',
    saveAll: 'Save all',
    save: 'Save',
    progress: 'Progress of {name}',
    sent: 'sent',
    received: 'received',
    saved: 'saved',
    cancelled: 'cancelled',
    queued: 'waiting',
    toAccept: 'waiting for the other device to accept',
    partial: '{done} of {total}',
    remaining: '{time} left',
    remainingOne: '{time} left',
    stalled: 'waiting for the network',
    'total-out': 'Sending file {index} of {count}',
    'total-in': 'Receiving file {index} of {count}',
    units: 'B KB MB GB TB',
    'failed-read': "Can't read the file: it was changed or moved",
    'failed-write': "The receiving device couldn't write the file",
    'failed-quota': "Not enough room in the receiving browser. If it's in private browsing, try a normal window",
    'failed-too-big': 'Too big for the receiving browser',
    'failed-gone': 'Interrupted: the other page was reloaded',
    'failed-refused': 'Declined by the other device',
    failed: 'Transfer failed'
  }
}

export const pickLocale = languages =>
  languages.map(tag => tag.toLowerCase().split('-')[0]).find(language => language in MESSAGES) ?? 'en'

export const locale = pickLocale(navigator.languages ?? [navigator.language])

export const t = (key, values = {}) =>
  MESSAGES[locale][key].replace(/\{(\w+)\}/g, (_, name) => values[name])

/** Remplit les éléments `data-i18n="clé"` de la page. */
export const translatePage = () => {
  document.documentElement.lang = locale
  for (const element of document.querySelectorAll('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n)
  }
}
