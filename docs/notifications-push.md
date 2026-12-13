# Notifications web push

Chaque utilisateur (hors compte TV) peut activer la cloche dans l'en-tête sur chaque appareil et donner la permission au navigateur. Une notification test peut être envoyée depuis le menu de la cloche. Les notifications utilisent le son par défaut du système quand il est autorisé : le mode silencieux, Ne pas déranger, les permissions et le navigateur restent prioritaires. Aucun son personnalisé n'est forcé.

Sur iPhone/iPad, Web Push nécessite une version compatible d'iOS/iPadOS et une application ajoutée à l'écran d'accueil puis ouverte depuis son icône ; l'utilisateur doit autoriser les notifications. Les navigateurs ou versions incompatibles ne peuvent pas être pris en charge par le site.

Les notifications couvrent actuellement des événements choisis : panne signalée/résolue, certains arrêts, création/validation/refus d'OF, publication de document BE, publication du planning et consigne atelier. Les alertes sont filtrées par rôle ; pour les consignes, les opérateurs notifiés sont ceux affectés à une opération de l'OF concerné. Les textes restent génériques sur l'écran verrouillé. L'auteur ne reçoit pas sa propre alerte. Ce n'est pas un journal exhaustif de toutes les actions.

Les abonnements sont liés au compte et à l'appareil. La déconnexion tente de retirer l'abonnement de cet appareil ; lors d'un changement de compte, le même abonnement est réattribué au compte connecté. Les clés Web Push et abonnements sont dans SQLite : si la base est perdue sur un hébergement éphémère, ils le sont aussi et les utilisateurs devront réactiver les notifications. La sauvegarde GitHub n'est pas activée automatiquement.

Le serveur transmet les notifications aux services des navigateurs ; les livraisons ne sont pas garanties (connectivité, serveur endormi ou arrêté, quotas fournisseur, expiration, réglages du téléphone). Les tests automatiques utilisent un service push simulé et ne remplacent pas un essai sur un appareil réel. Les événements annulés dans une transaction ne doivent pas être envoyés. Les données de connexion et la clé privée Web Push ne sont jamais incluses dans le texte des notifications.
