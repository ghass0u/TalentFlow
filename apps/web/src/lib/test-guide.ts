import type { DemoAccountKey } from './demo-accounts';

/**
 * Guide de test de l'espace de démo « Lumen Studio » (page /app/tests).
 * À compléter à chaque nouvelle fonctionnalité visible, avec les données du seed
 * (apps/api/src/scripts/seed.ts) : voir CLAUDE.md, « Données de démo ».
 */
export type GuideAccount = DemoAccountKey | 'public';

export interface GuideFeature {
  id: string;
  title: string;
  /** Page où commencer (chemin de l'application ou URL externe). */
  href: string;
  hrefLabel: string;
  /** Compte avec lequel tester ; « public » = sans connexion. */
  account: GuideAccount;
  steps: string[];
  expected: string;
  /** Vérifications complémentaires (droits, cas limites). */
  checks?: string[];
}

export interface GuideSection {
  id: string;
  title: string;
  lot: string;
  description: string;
  features: GuideFeature[];
}

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'acces',
    title: 'Accès, espace et équipe',
    lot: 'Lot 0',
    description: 'Création d’un espace, connexion, invitations et rôles.',
    features: [
      {
        id: 'signup',
        title: 'Créer un nouvel espace',
        href: '/signup',
        hrefLabel: 'Inscription',
        account: 'public',
        steps: [
          'Déconnectez-vous, puis ouvrez la page d’inscription.',
          'Saisissez un nom d’organisation, un identifiant (slug) et une adresse inventée.',
          'Ouvrez Mailpit (http://localhost:8025) et cliquez sur le lien de confirmation.',
        ],
        expected: 'Un nouvel espace vide est créé et vous en êtes l’Admin. Un slug déjà pris est refusé sans dévoiler l’autre espace.',
      },
      {
        id: 'login',
        title: 'Connexion rapide aux comptes de démo',
        href: '/login',
        hrefLabel: 'Connexion',
        account: 'public',
        steps: ['Ouvrez /login.', 'Cliquez sur l’un des quatre comptes de démo (en bas du formulaire).'],
        expected: 'Vous arrivez sur la vue d’ensemble avec le rôle choisi. Le menu s’adapte au rôle. En Admin, vous pouvez aussi changer de compte depuis cette page.',
      },
      {
        id: 'members',
        title: 'Inviter un membre et gérer les rôles',
        href: '/app/settings/members',
        hrefLabel: 'Paramètres → Membres',
        account: 'admin',
        steps: [
          'Cliquez sur « Inviter un membre », saisissez une adresse et un rôle.',
          'Ouvrez Mailpit et suivez le lien d’invitation (dans une fenêtre privée).',
          'De retour sur Membres, changez le rôle d’un membre ou désactivez-le.',
        ],
        expected: 'Le membre rejoint l’espace avec le rôle choisi. Chaque action apparaît dans le journal d’audit.',
        checks: ['Avec Karim (Recruteur), la liste est consultable mais l’invitation est absente.'],
      },
      {
        id: 'organization',
        title: 'Réglages de l’organisation',
        href: '/app/settings/organization',
        hrefLabel: 'Paramètres → Organisation',
        account: 'admin',
        steps: ['Modifiez le nom, le fuseau horaire ou la langue, puis enregistrez.'],
        expected: 'Les réglages sont enregistrés. Karim les voit en lecture seule.',
      },
    ],
  },
  {
    id: 'ats',
    title: 'Offres, page carrière et pipeline',
    lot: 'Lot 1',
    description: 'Cœur de l’ATS : offres, candidatures, candidats et Kanban.',
    features: [
      {
        id: 'job-create',
        title: 'Créer et publier une offre',
        href: '/app/jobs/new',
        hrefLabel: 'Offres → Nouvelle offre',
        account: 'recruiter',
        steps: [
          'Remplissez l’intitulé et le type de contrat, puis enregistrez en brouillon.',
          'Sur l’offre, essayez « Publier » : les champs manquants sont listés.',
          'Complétez l’offre (description, lieu, rémunération…), puis publiez.',
        ],
        expected: 'L’offre passe « Ouverte » et apparaît sur la page carrière. « Suspendre » la retire de la page carrière sans la fermer.',
      },
      {
        id: 'careers',
        title: 'Postuler depuis la page carrière',
        href: '/careers/demo',
        hrefLabel: 'Page carrière publique',
        account: 'public',
        steps: [
          'Ouvrez une offre, remplissez le formulaire et joignez un CV PDF.',
          'Recommencez avec la même adresse : aucun doublon n’est créé.',
        ],
        expected: 'Message de confirmation et email d’accusé de réception (Mailpit). La candidature arrive dans « Nouvelles candidatures » de l’offre.',
        checks: ['L’offre « Chargé·e de communication » (suspendue) n’accepte pas de candidature.', 'Un fichier qui n’est pas un PDF ou un document Word est refusé.'],
      },
      {
        id: 'candidate-new',
        title: 'Ajouter un candidat à la main',
        href: '/app/candidates/new',
        hrefLabel: 'Candidats → Ajouter',
        account: 'recruiter',
        steps: ['Saisissez le nom, une source et éventuellement une offre et un CV.', 'Indiquez si le candidat a été informé du traitement de ses données.'],
        expected: 'La fiche est créée. Sans information du candidat, une échéance d’information apparaît dans Données personnelles.',
      },
      {
        id: 'candidates-search',
        title: 'Rechercher, étiqueter et fusionner',
        href: '/app/candidates?q=lea',
        hrefLabel: 'Candidats',
        account: 'recruiter',
        steps: [
          'Recherchez « lea » : Léa Fontaine est trouvée (les accents ne comptent pas). Filtrez ensuite par offre, source ou étiquette.',
          'Sur une fiche, ajoutez ou retirez une étiquette.',
          'Ajoutez à la main un candidat avec le même nom, puis, sur sa fiche, utilisez « Fusionner un doublon ».',
        ],
        expected: 'La recherche et les filtres se combinent. La fusion conserve candidatures, documents et historique sur une seule fiche.',
      },
      {
        id: 'kanban',
        title: 'Déplacer une candidature dans le pipeline',
        href: '/app/jobs',
        hrefLabel: 'Offres → Développeur·se Full-stack',
        account: 'recruiter',
        steps: [
          'Ouvrez l’offre « Développeur·se Full-stack », onglet Pipeline.',
          'Glissez une carte vers une autre colonne, ou utilisez le menu « Déplacer vers… » (alternative au clavier).',
          'Déplacez une candidature vers « Refusée » : un motif est demandé.',
        ],
        expected: 'La carte change de colonne et l’historique de la candidature garde la trace du passage. « Embauché·e » n’est possible que depuis « Offre ».',
      },
      {
        id: 'hm-scope',
        title: 'Vue restreinte du Hiring Manager',
        href: '/app/jobs',
        hrefLabel: 'Offres',
        account: 'hiring_manager',
        steps: ['Connectez-vous avec Julie et ouvrez la liste des offres et des candidats.'],
        expected: 'Julie ne voit que « Développeur·se Full-stack » et ses candidats, sans email ni téléphone. Elle ne peut pas déplacer les cartes.',
      },
    ],
  },
  {
    id: 'collaboration',
    title: 'Entretiens, évaluations et communication',
    lot: 'Lot 2',
    description: 'Équipe de recrutement, planification, scorecards et emails aux candidats.',
    features: [
      {
        id: 'team',
        title: 'Équipe et grille d’évaluation',
        href: '/app/jobs',
        hrefLabel: 'Offre → Équipe et évaluation',
        account: 'recruiter',
        steps: ['Sur une offre, onglet « Équipe et évaluation », ajoutez un membre.', 'Modifiez la grille (critères, éléments attendus, étape) et enregistrez.'],
        expected: 'Le membre reçoit un email. La grille passe à une nouvelle version, et les évaluations déjà soumises gardent la leur.',
      },
      {
        id: 'schedule',
        title: 'Planifier un entretien',
        href: '/app/candidates?q=hugo',
        hrefLabel: 'Candidature de Hugo Lambert',
        account: 'recruiter',
        steps: [
          'Ouvrez la candidature de Hugo Lambert et cliquez sur « Planifier un entretien ».',
          'Choisissez demain à 14:30 et cochez Karim comme participant.',
          'Choisissez ensuite le créneau de l’entretien de Nicolas (demain 10:30).',
        ],
        expected: 'Les disponibilités signalent Karim occupé (agenda connecté). Un chevauchement avec un autre entretien est signalé, sans bloquer.',
        checks: ['Les participants sans agenda connecté reçoivent une invitation .ics dans Mailpit.'],
      },
      {
        id: 'scorecard',
        title: 'Remplir et soumettre son évaluation',
        href: '/app/interviews',
        hrefLabel: 'Entretiens',
        account: 'interviewer',
        steps: [
          'Thomas ouvre l’entretien de Julien Mercier (évaluation en retard).',
          'Il note chaque critère, donne un avis global et soumet.',
          'Il ouvre l’entretien de Nicolas (demain) : son brouillon est conservé, la soumission n’est pas encore possible.',
        ],
        expected: 'Après soumission, l’évaluation est verrouillée et les évaluations des autres deviennent visibles. Thomas ne voit que ses propres entretiens.',
      },
      {
        id: 'emails',
        title: 'Écrire à un candidat',
        href: '/app/candidates?q=nicolas',
        hrefLabel: 'Candidature de Nicolas Faure',
        account: 'recruiter',
        steps: ['Sur une candidature, cliquez sur « Envoyer un email ».', 'Choisissez un modèle, vérifiez l’aperçu des variables, puis envoyez.'],
        expected: 'L’email apparaît « En file » puis « Envoyé » dans l’historique, et arrive dans Mailpit.',
        checks: ['Dans l’historique, l’email à Nicolas est « Remis » et celui à Antoine Blanc « Non distribué ».'],
      },
      {
        id: 'comments',
        title: 'Commentaires d’équipe et notes privées',
        href: '/app/candidates?q=julien',
        hrefLabel: 'Candidature de Julien Mercier',
        account: 'recruiter',
        steps: ['Dans l’onglet Activité, publiez un commentaire pour l’équipe, puis une note privée.'],
        expected: 'Julie voit le commentaire mais pas la note privée.',
      },
    ],
  },
  {
    id: 'pilotage',
    title: 'Pilotage, automatisations et RGPD',
    lot: 'Lot 3',
    description: 'Tableau de bord, exports, règles simples et conformité.',
    features: [
      {
        id: 'analytics',
        title: 'Tableau de bord et export CSV',
        href: '/app/analytics',
        hrefLabel: 'Analytics',
        account: 'recruiter',
        steps: ['Changez la période et l’offre.', 'Cliquez sur « Exporter en CSV », avec ou sans coordonnées.'],
        expected: 'Funnel, délais et sources s’affichent. Les taux sur un trop petit échantillon sont masqués. Le fichier est téléchargeable pendant une heure.',
        checks: ['Julie ne voit que les chiffres de son offre et ne peut pas exporter.'],
      },
      {
        id: 'automations',
        title: 'Règles d’automatisation',
        href: '/app/settings/automations',
        hrefLabel: 'Paramètres → Automatisations',
        account: 'recruiter',
        steps: ['Ouvrez la règle « Prévenir le manager des nouvelles candidatures » et consultez ses exécutions.', 'Créez une règle (déclencheur, condition, action), testez-la puis activez-la.'],
        expected: 'Seules les actions « notifier », « envoyer un email » et « ajouter une étiquette » sont proposées. Chaque exécution est journalisée.',
      },
      {
        id: 'notifications',
        title: 'Notifications',
        href: '/app/notifications',
        hrefLabel: 'Notifications',
        account: 'interviewer',
        steps: ['Connectez-vous avec Thomas et ouvrez Notifications.'],
        expected: 'Rappel d’évaluation en retard et alerte « agenda à reconnecter ». Les liens mènent à la bonne page.',
      },
      {
        id: 'privacy',
        title: 'Notice, conservation et échéances',
        href: '/app/settings/privacy',
        hrefLabel: 'Paramètres → Données personnelles',
        account: 'admin',
        steps: [
          'Onglet Notice : consultez la version publiée et ses versions précédentes.',
          'Onglet Échéances : traitez celle de Bastien Noël (anonymiser ou prolonger).',
          'Essayez d’anonymiser Rayan Michel : le gel légal l’empêche.',
        ],
        expected: 'L’anonymisation efface les données identifiantes et garde des statistiques anonymes. Tout est tracé dans le journal d’audit.',
      },
      {
        id: 'rights',
        title: 'Demandes de droits et archive',
        href: '/app/settings/privacy',
        hrefLabel: 'Données personnelles → Demandes / Archives',
        account: 'admin',
        steps: [
          'Onglet Demandes de droits : traitez la demande d’effacement d’Antoine Blanc.',
          'Consultez la demande d’accès de Paul Muller, déjà traitée.',
          'Onglet Archives : ouvrez le dossier de Paul Muller en indiquant un motif.',
        ],
        expected: 'Chaque étape a une échéance visible. L’ouverture d’une archive exige un motif, qui est journalisé.',
      },
      {
        id: 'audit',
        title: 'Journal d’audit',
        href: '/app/settings/audit',
        hrefLabel: 'Paramètres → Journal d’audit',
        account: 'admin',
        steps: ['Filtrez par action ou par personne.'],
        expected: 'Toutes les actions sensibles y figurent, sans email, CV ni montant. Le journal ne peut pas être modifié.',
      },
    ],
  },
  {
    id: 'copilot',
    title: 'Copilot IA',
    lot: 'Copilot',
    description: 'Lecture assistée des dossiers, sans score ni décision (fournisseur simulé).',
    features: [
      {
        id: 'copilot-review',
        title: 'Revoir une analyse',
        href: '/app/candidates?q=julien',
        hrefLabel: 'Candidature de Julien Mercier → Copilot IA',
        account: 'recruiter',
        steps: ['Onglet « Copilot IA » : pour chaque critère, confirmez, corrigez ou ignorez l’observation.', 'Cliquez sur une citation pour ouvrir le passage du CV.'],
        expected: 'Aucun score ni classement. « Non trouvé » ne signifie pas « absent ». Chaque revue est conservée.',
        checks: ['Chloé Roux : l’analyse est marquée périmée car son CV a changé.', 'Maxime Girard : CV scanné, catégorie « dossier incomplet ».'],
      },
      {
        id: 'copilot-run',
        title: 'Lancer une analyse',
        href: '/app/candidates?q=lea',
        hrefLabel: 'Candidature de Léa Fontaine → Copilot IA',
        account: 'recruiter',
        steps: ['Cliquez sur « Lancer l’analyse », puis patientez quelques secondes.'],
        expected: 'L’analyse apparaît avec des citations vérifiées. Sur le Kanban, la barre Copilot met en évidence les catégories sans masquer de carte.',
      },
      {
        id: 'copilot-guide',
        title: 'Guide d’entretien partagé',
        href: '/app/interviews',
        hrefLabel: 'Entretien de Nicolas Faure',
        account: 'interviewer',
        steps: ['Thomas ouvre l’entretien de Nicolas (demain).'],
        expected: 'Le guide v2, partagé par Karim, s’affiche au-dessus de l’évaluation.',
      },
      {
        id: 'copilot-rejection',
        title: 'Brouillon de refus',
        href: '/app/candidates?q=rayan',
        hrefLabel: 'Candidature de Rayan Michel → Copilot IA',
        account: 'recruiter',
        steps: ['Relisez le brouillon, modifiez-le, approuvez-le, puis envoyez-le.'],
        expected: 'L’approbation et l’envoi sont deux actions distinctes. L’email arrive dans Mailpit.',
      },
      {
        id: 'copilot-settings',
        title: 'Réglages et journal IA',
        href: '/app/settings/ai',
        hrefLabel: 'Paramètres → Copilot IA',
        account: 'admin',
        steps: ['Consultez le modèle approuvé, la politique de notice et le journal des appels.'],
        expected: 'Le journal indique modèle, version de prompt et de grille, jamais le contenu des dossiers.',
      },
    ],
  },
  {
    id: 'connecteurs',
    title: 'Connecteurs',
    lot: 'Lot 4',
    description: 'Agendas, Slack, suivi des emails et diffusion (fournisseurs simulés, aucun compte réel).',
    features: [
      {
        id: 'calendar-connect',
        title: 'Connecter son agenda',
        href: '/app/settings/integrations',
        hrefLabel: 'Paramètres → Intégrations',
        account: 'hiring_manager',
        steps: [
          'Julie clique sur « Connecter Google Agenda ».',
          'Sur l’écran du fournisseur simulé, elle consulte les droits demandés puis clique sur « Autoriser ».',
        ],
        expected: 'Retour sur Intégrations avec « Connexion établie ». Ses entretiens à venir sont ajoutés à son agenda, sans le nom du candidat.',
        checks: ['« Refuser » sur l’écran du fournisseur : rien n’est connecté.', 'Un seul agenda à la fois : déconnectez-le pour passer à Microsoft 365.'],
      },
      {
        id: 'calendar-sync',
        title: 'Synchronisation et reconnexion',
        href: '/app/settings/integrations',
        hrefLabel: 'Paramètres → Intégrations',
        account: 'interviewer',
        steps: [
          'Thomas voit son agenda Microsoft 365 « À reconnecter ».',
          'Il ouvre l’entretien de Nicolas : la carte « Agendas » indique « À resynchroniser ».',
          'Il clique sur « Reconnecter », autorise, puis revient sur l’entretien.',
        ],
        expected: 'L’entretien passe « Dans l’agenda ». Le panneau « Fournisseur simulé : tester une panne » permet de rejouer d’autres incidents.',
      },
      {
        id: 'slack',
        title: 'Notifications Slack',
        href: '/app/settings/integrations',
        hrefLabel: 'Paramètres → Intégrations → Slack',
        account: 'admin',
        steps: ['Changez le canal ou les événements, puis enregistrez.', 'Cliquez sur « Envoyer une notification de test ».', 'Simulez « Canal supprimé », puis renvoyez un test.'],
        expected: 'Le journal d’envois montre le texte exact : l’offre et un lien, jamais de nom ni d’email. L’échec est expliqué.',
        checks: ['Avec Karim, la carte Slack n’apparaît pas (réservée à l’Admin).'],
      },
      {
        id: 'distribution',
        title: 'Diffusion de l’offre (LinkedIn et job boards)',
        href: '/app/jobs',
        hrefLabel: 'Offre Full-stack → Diffusion',
        account: 'recruiter',
        steps: [
          'Onglet « Diffusion » : copiez le lien LinkedIn.',
          'Ouvrez-le dans une fenêtre privée et postulez.',
          'Revenez sur l’onglet Diffusion.',
        ],
        expected: 'Le compteur LinkedIn augmente, et la candidature a la source « LinkedIn (lien de diffusion) ». Le flux XML ne liste que les offres publiées.',
      },
    ],
  },
  {
    id: 'offres-embauche',
    title: 'Propositions d’embauche et clôture',
    lot: 'Lot 5',
    description: 'Proposition versionnée et validée, issue de la candidature, clôture avec décisions explicites.',
    features: [
      {
        id: 'offer-create',
        title: 'Préparer une proposition',
        href: '/app/candidates?q=sarah',
        hrefLabel: 'Candidature d’un candidat à l’étape « Offre »',
        account: 'recruiter',
        steps: [
          'Déplacez une candidature (par exemple Sarah Benali) à l’étape « Offre ».',
          'Onglet « Proposition » → « Préparer une proposition » : rémunération, devise, périodicité, contrat, dates.',
          'Soumettez-la à validation.',
        ],
        expected: 'Brouillon version 1 avec son PDF, puis « En validation ». Julie reçoit une notification.',
        checks: ['Avant l’étape « Offre », la création est refusée avec une explication.', 'Montant négatif ou date limite passée : erreur sur le champ.'],
      },
      {
        id: 'offer-approve',
        title: 'Valider ou demander des modifications',
        href: '/app/candidates?q=elodie',
        hrefLabel: 'Candidature d’Élodie Garnier → Proposition',
        account: 'admin',
        steps: ['Sophie ouvre la proposition d’Élodie (« En validation »).', 'Elle valide, ou demande des modifications avec un commentaire.'],
        expected: 'La proposition passe « Validée » (ou revient en brouillon avec le commentaire dans l’historique). Karim, auteur, ne peut pas la valider.',
      },
      {
        id: 'offer-outcome',
        title: 'Enregistrer la réponse du candidat',
        href: '/app/candidates?q=emilie',
        hrefLabel: 'Candidature d’Émilie Chevalier → Proposition',
        account: 'recruiter',
        steps: [
          'La version 2 est envoyée : consultez les versions et l’historique (modification demandée par Julie).',
          'Cliquez sur « Enregistrer la réponse » → Acceptée.',
        ],
        expected: 'Émilie passe à « Embauché·e » et l’offre affiche 1/2 poste pourvu. « Refusée » l’aurait passée à « Retirée » avec un motif.',
        checks: ['Modifier les conditions d’une proposition envoyée crée une version 3, à revalider puis renvoyer.', 'Julie voit la proposition ; Thomas n’a pas l’onglet.'],
      },
      {
        id: 'job-close',
        title: 'Clôturer un recrutement',
        href: '/app/jobs',
        hrefLabel: 'Offre Product Designer → Clôturer',
        account: 'recruiter',
        steps: [
          'Sur « Product Designer », cliquez sur « Clôturer » : la proposition d’Élodie en cours bloque la clôture.',
          'Retirez cette proposition (ou faites-la accepter), puis rouvrez l’assistant.',
          'Choisissez un motif, une action pour chaque candidature (refuser avec email ou garder en attente), puis vérifiez le récapitulatif et confirmez.',
        ],
        expected: 'Seules les candidatures choisies sont refusées et seuls les emails cochés partent (Mailpit). L’offre n’accepte plus de candidature.',
      },
      {
        id: 'job-reopen',
        title: 'Rouvrir un recrutement clôturé',
        href: '/app/jobs',
        hrefLabel: 'Offre Stage Data Analyst',
        account: 'recruiter',
        steps: ['Sur « Stage Data Analyst » (clôturée), consultez la proposition acceptée d’Adam Leroy.', 'Cliquez sur « Rouvrir le recrutement » et indiquez un motif.'],
        expected: 'L’offre repasse « Suspendue », à republier. Le motif est dans le journal d’audit.',
      },
    ],
  },
];

/** Inventaire des pages de l'application. */
export const GUIDE_PAGES: { path: string; title: string; who: string; description: string }[] = [
  { path: '/login', title: 'Connexion', who: 'Tous', description: 'Connexion, comptes de démo en développement.' },
  { path: '/signup', title: 'Inscription', who: 'Public', description: 'Création d’un espace, confirmation par email.' },
  { path: '/invitations/accept', title: 'Invitation', who: 'Personne invitée', description: 'Création du compte depuis le lien reçu.' },
  { path: '/app', title: 'Vue d’ensemble', who: 'Tous', description: 'Tâches du jour, entretiens à venir, évaluations à faire.' },
  { path: '/app/jobs', title: 'Offres', who: 'Admin, Recruteur, HM (ses offres)', description: 'Liste, création, pipeline, équipe, diffusion, clôture.' },
  { path: '/app/candidates', title: 'Candidats', who: 'Admin, Recruteur, HM (minimisé)', description: 'Recherche, fiche, documents, étiquettes, fusion, données personnelles.' },
  { path: '/app/applications/…', title: 'Candidature', who: 'Admin, Recruteur, HM', description: 'Activité, évaluations, Copilot IA, proposition d’embauche.' },
  { path: '/app/interviews', title: 'Entretiens', who: 'Tous (Interviewer : les siens)', description: 'Liste, fiche entretien, évaluation, guide, agendas.' },
  { path: '/app/analytics', title: 'Analytics', who: 'Admin, Recruteur, HM', description: 'Funnel, délais, sources, export CSV.' },
  { path: '/app/notifications', title: 'Notifications', who: 'Tous', description: 'Rappels, validations, alertes d’intégration.' },
  { path: '/app/tests', title: 'Tests et fonctionnalités', who: 'Admin', description: 'Cette page : ce qu’il faut tester et comment.' },
  { path: '/app/settings/organization', title: 'Organisation', who: 'Admin (Recruteur en lecture)', description: 'Nom, fuseau, langue.' },
  { path: '/app/settings/members', title: 'Membres', who: 'Admin, Recruteur (lecture)', description: 'Invitations, rôles, désactivation.' },
  { path: '/app/settings/email-templates', title: 'Modèles d’email', who: 'Admin, Recruteur', description: 'Modèles et variables.' },
  { path: '/app/settings/automations', title: 'Automatisations', who: 'Admin, Recruteur', description: 'Règles, rappels d’évaluation, exécutions.' },
  { path: '/app/settings/privacy', title: 'Données personnelles', who: 'Admin, Recruteur (lecture)', description: 'Notice, conservation, échéances, demandes, archives.' },
  { path: '/app/settings/ai', title: 'Copilot IA', who: 'Admin, Recruteur', description: 'Activation, modèle, journal IA.' },
  { path: '/app/settings/integrations', title: 'Intégrations', who: 'Tous (Slack : Admin)', description: 'Agenda personnel, Slack, diffusion.' },
  { path: '/app/settings/audit', title: 'Journal d’audit', who: 'Admin', description: 'Toutes les actions sensibles.' },
  { path: '/careers/demo', title: 'Page carrière', who: 'Public', description: 'Offres publiées et formulaire de candidature.' },
  { path: '/simulated-provider/authorize', title: 'Fournisseur simulé', who: 'Pendant une connexion', description: 'Écran d’autorisation local (agendas, Slack).' },
];
