# AI Recruiting Copilot
## Spécification produit fonctionnelle et technique — Document autonome

**Version :** 1.0  
**Date :** 29 décembre 2026  
**Statut :** Proposition de spécification — à valider avec Product, Engineering, DPO et conseil juridique  
**Produit cible :** SaaS ATS B2B multi-tenant destiné aux équipes Talent Acquisition internes de startups et PME en France / Union européenne  
**Document :** Complément autonome du PRD ATS. Ce document ne modifie pas le PRD principal.

---

## 0. Synthèse exécutive

L’**AI Recruiting Copilot** est un module d’assistance intégré à l’ATS. Il aide le recruteur à traiter les candidatures, préparer les entretiens et rédiger les communications candidats. Il ne prend pas de décision de recrutement à la place d’une personne.

Le module couvre trois capacités :

1. **Smart Candidate Review** : extraire les éléments pertinents du dossier et les présenter sous forme de catégories opérationnelles et de preuves reliées aux critères du poste.
2. **AI Interview Assistant** : produire un guide d’entretien structuré, adapté au poste et aux éléments qu’il reste à clarifier.
3. **AI Rejection Draft** : rédiger un brouillon de réponse négative à partir de motifs explicitement choisis et confirmés par le recruteur.

### Décisions de conception non négociables

- Aucun rejet, changement de statut, classement final ou envoi de message n’est déclenché par l’IA.
- Aucun score global de « fit », score de personnalité, classement prédictif ou ordre de priorité calculé par l’IA n’est affiché.
- Les catégories décrivent l’état des informations du dossier, pas la valeur du candidat.
- Toute observation produite par l’IA doit être reliée à une source du dossier. « Non trouvé dans le CV » ne signifie jamais « compétence absente ».
- Les candidatures restent toutes visibles dans l’ATS. L’IA ne masque, n’archive et ne supprime aucune candidature.
- Le recruteur doit pouvoir consulter le CV original, comprendre les éléments cités, corriger la sortie et décider librement.
- Les motifs d’un refus sont sélectionnés et validés par un humain. L’IA peut améliorer la formulation, jamais inventer la raison.
- Les CV et autres données candidats ne sont pas utilisés pour entraîner un modèle fournisseur ou un modèle mutualisé.

### Hypothèses de cadrage

| Sujet | Hypothèse retenue |
|---|---|
| Utilisateur principal | Recruteur / TA Manager |
| Utilisateurs secondaires | Hiring Manager et Interviewer selon droits |
| Marché initial | France et Union européenne |
| Langues initiales | Français et anglais pour l’interface et les contenus générés |
| Entrées | CV PDF/DOCX, formulaire de candidature, description de poste, critères validés, notes explicitement saisies dans l’ATS |
| Sorties | Catégories opérationnelles, extraits sourcés, guide d’entretien, brouillon de message |
| Décision finale | Toujours humaine |
| Déploiement | Activation par organisation et paramétrage par offre |

---

## 1. Vision produit et objectifs

### 1.1 Proposition de valeur

Réduire le temps passé à lire et reformuler les mêmes informations, tout en améliorant la traçabilité et la cohérence du processus de recrutement.

| Problème utilisateur | Réponse du Copilot | Résultat attendu |
|---|---|---|
| Les CV sont hétérogènes et difficiles à comparer | Extraction d’éléments factuels reliés aux critères du poste | Lecture et vérification plus rapides |
| Les recruteurs doivent identifier les sujets à approfondir | Questions générées à partir des critères et informations manquantes | Entretiens mieux préparés et plus cohérents |
| Les refus sont répétitifs et prennent du temps | Brouillon rédigé à partir d’un motif validé | Communication plus rapide et homogène |
| Les décisions sont parfois mal documentées | Traçabilité de la version du modèle, des critères, des preuves et de la revue humaine | Auditabilité et meilleure gouvernance |

### 1.2 Objectifs produit

- Diminuer le temps médian de préparation d’une première lecture de candidature.
- Réduire le temps de préparation d’un guide d’entretien.
- Réduire le temps de rédaction des communications de refus.
- Augmenter la part des commentaires de présélection qui citent des éléments vérifiables du dossier.
- Permettre de mesurer la qualité des sorties IA et les corrections humaines sans transformer ces corrections en décisions automatiques.

### 1.3 Indicateurs de succès

| KPI | Définition | Cible initiale à confirmer après pilote |
|---|---|---:|
| Temps de revue | Temps médian entre l’ouverture d’un dossier et la fin de sa revue humaine | -25 % vs baseline |
| Temps de préparation entretien | Temps médian entre lancement et validation du guide | -40 % vs baseline |
| Temps de rédaction refus | Temps médian entre choix du motif et validation du brouillon | -50 % vs baseline |
| Traçabilité | Part des observations IA avec source exploitable | ≥ 98 % |
| Revue humaine | Part des sorties screening examinées avant toute action de pipeline | 100 % |
| Envoi automatisé | Messages de refus envoyés sans approbation humaine explicite | 0 |
| Défaut de sécurité | Fuite inter-tenant ou exposition de données candidates | 0 |

Les gains de temps sont des hypothèses à valider pendant un pilote. Ils ne doivent pas conduire à réduire le niveau de revue humaine.

### 1.4 Hors périmètre

- Rejet automatique ou modification automatique du statut d’une candidature.
- Classement des candidats par score, probabilité de réussite ou « fit culturel ».
- Déduction de personnalité, émotions, motivation, loyauté, intelligence ou potentiel à partir du visage, de la voix, du style d’écriture ou d’autres signaux indirects.
- Analyse d’enregistrements vidéo ou audio pour évaluer un candidat.
- Scraping de réseaux sociaux ou enrichissement de données provenant de sources non fournies dans le cadre du recrutement.
- Recommandation automatique d’une rémunération ou d’une décision d’embauche.
- Génération d’une décision ou d’un motif de refus non confirmé par un humain.
- Entraînement d’un modèle mutualisé sur les CV, notes ou communications des clients.

---

## 2. Parcours utilisateur end-to-end

1. **Paramétrage de l’offre** : le recruteur définit les critères pertinents, leur nature (obligatoire / souhaitable) et les éléments attendus. Les critères sont validés avant l’analyse.
2. **Information du candidat** : le candidat reçoit l’information applicable sur le traitement de ses données et l’usage éventuel d’un système d’IA dans le processus.
3. **Réception du dossier** : l’ATS stocke le CV et les documents. Le service d’extraction prépare le texte et les références aux pages / zones du document.
4. **Analyse IA** : le moteur identifie les éléments documentés, non trouvés, ambigus ou contradictoires. Il produit une catégorie opérationnelle et une liste de preuves.
5. **Revue humaine** : le recruteur consulte l’analyse et le CV original, confirme, corrige ou ignore chaque observation utile. Aucune action de pipeline n’est déclenchée par l’analyse seule.
6. **Préparation de l’entretien** : à partir des critères et des points restant à clarifier, l’IA propose des questions, une durée et une grille d’évaluation.
7. **Décision humaine** : les membres de l’équipe réalisent l’entretien et saisissent leurs évaluations. La décision de poursuivre ou non appartient aux personnes habilitées.
8. **Communication** : en cas de refus, le recruteur sélectionne un motif factuel confirmé. L’IA propose un brouillon. Le recruteur relit, modifie et approuve l’envoi.
9. **Traçabilité et conservation** : les versions d’analyse et les actions humaines sont journalisées selon une politique de conservation définie par le client.

---

## 3. Module A — Smart Candidate Review

### 3.1 Objectif

Transformer un dossier hétérogène en une synthèse factuelle, vérifiable et structurée par rapport aux critères de l’offre, sans produire de décision de sélection.

### 3.2 Configuration des critères de poste

Chaque offre peut contenir des critères définis par le recruteur ou le Hiring Manager.

| Champ | Type | Règle |
|---|---|---|
| `criterion_id` | UUID | Identifiant stable |
| `label` | Texte | Formulation claire et liée au poste |
| `description` | Texte | Définition observable du critère |
| `criterion_type` | Enum | `required` ou `preferred` |
| `evidence_examples` | Texte / liste | Exemples de preuves acceptables |
| `evaluation_stage` | Enum | Screening, entretien ou les deux |
| `active` | Booléen | Un critère inactif n’est pas évalué |
| `version` | Entier | Incrémentée à chaque modification publiée |

Règles :

- Un critère doit être directement lié aux missions, compétences ou exigences objectives du poste.
- Un critère obligatoire doit être explicite, proportionné et validé par le Hiring Manager.
- « Culture fit », « bonne énergie », « présentation », « personnalité », « jeune/dynamique », « natif » ou toute formulation subjective / discriminatoire ne sont pas des critères acceptés.
- Les critères ne peuvent pas être générés silencieusement à partir des profils de candidats précédemment embauchés.
- Toute modification des critères crée une nouvelle version et rend les analyses précédentes « à actualiser ».

### 3.3 États d’observation par critère

Chaque critère analysé reçoit l’un des états suivants :

| État | Définition | Formulation UI |
|---|---|---|
| `documented` | Une preuve explicite est présente dans le dossier | « Élément documenté » |
| `not_found` | Aucune preuve n’a été trouvée dans les documents analysés | « Non trouvé dans les documents » |
| `ambiguous` | Une mention existe mais ne permet pas de conclure | « À clarifier » |
| `contradictory` | Plusieurs éléments du dossier semblent incompatibles | « Informations contradictoires — vérification requise » |
| `not_applicable` | Critère non pertinent pour ce dossier ou cette étape | « Non applicable » |

**Règle essentielle :** `not_found` n’est jamais converti en `not_met`. Le système ne peut pas déduire qu’une personne ne possède pas une compétence parce que son CV ne la mentionne pas.

### 3.4 Catégories opérationnelles

Une seule catégorie principale peut être affichée à titre de repère de traitement. Elle ne représente pas un score de qualité ou une probabilité de réussite.

| Catégorie | Logique indicative | Action suggérée |
|---|---|---|
| Éléments documentés | Plusieurs éléments utiles ont été trouvés et sourcés | Consulter les preuves et effectuer la revue humaine |
| À clarifier | Des critères utiles sont ambigus ou non documentés | Préparer une demande de précision ou des questions |
| Dossier incomplet | Document illisible, manquant ou extraction impossible | Ouvrir le dossier original et compléter manuellement |
| Vérification humaine requise | Contradiction, extraction incertaine ou source insuffisante | Examiner le document avant toute interprétation |

Les catégories ne doivent jamais être nommées « excellent », « faible », « rejet », « top candidat » ou « mauvais fit ».

### 3.5 Contenu de l’analyse

Pour chaque candidature, afficher :

- la catégorie opérationnelle et sa définition ;
- la version des critères de l’offre ;
- la date de l’analyse et la version du modèle / prompt ;
- la liste des critères et leur état ;
- une synthèse courte et factuelle ;
- les extraits exacts du document source, la page et le document concernés ;
- les limites de l’analyse et les points nécessitant une vérification ;
- les actions humaines précédentes (confirmé, corrigé, ignoré, commentaire).

Aucune sortie ne doit présenter une probabilité de succès, une note globale, un rang ou une comparaison directe entre personnes.

### 3.6 Règles d’affichage dans le pipeline

- Ordre par défaut de la liste : date de réception de candidature, jamais score IA.
- Toute candidature reste visible dans la vue « Toutes les candidatures ».
- Un filtre sur une catégorie ne doit pas masquer définitivement les autres candidatures ni créer un tri de mérite par défaut.
- Un compteur visible indique le nombre de dossiers non encore examinés humainement.
- L’interface ne propose pas de bouton « Rejeter tous les dossiers de cette catégorie ».
- L’IA ne déplace aucune carte Kanban et ne déclenche aucun email.
- Les actions possibles après revue sont les actions standards de l’ATS, accessibles uniquement aux rôles autorisés.

### 3.7 Revue humaine

Le recruteur dispose de trois actions par observation :

- **Confirmer** : l’élément est correctement extrait et interprété.
- **Corriger** : l’utilisateur remplace ou reformule l’observation et peut préciser la source.
- **Ignorer** : l’observation n’est pas utile ou n’est pas pertinente.

Le Copilot doit toujours présenter un lien vers le CV original. Pour passer à une décision de pipeline, le recruteur doit accéder au dossier, consulter les éléments cités et confirmer explicitement son action. La simple apparition d’une catégorie ne vaut pas revue humaine.

### 3.8 États d’exécution

`not_started` → `queued` → `processing` → `ready_for_review` → `reviewed`  
États alternatifs : `failed`, `stale`, `blocked_by_policy`.

Une analyse devient `stale` si le CV, les critères publiés ou une donnée source pertinente change. L’ancienne analyse reste identifiée dans l’historique ; elle n’est pas présentée comme actuelle.

---

## 4. Module B — AI Interview Assistant

### 4.1 Objectif

Préparer un guide d’entretien cohérent avec le poste et les critères à évaluer, en aidant le recruteur à approfondir les éléments insuffisamment documentés.

### 4.2 Données d’entrée autorisées

- description de poste et critères validés ;
- expériences et compétences déclarées dans le dossier ;
- observations IA confirmées ou modifiées par un humain ;
- étape du processus et durée prévue ;
- grille d’évaluation de l’entreprise ;
- langue de l’entretien.

Les notes subjectives non vérifiées et les informations personnelles sans rapport avec le poste ne sont pas utilisées comme source de génération.

### 4.3 Structure du guide généré

| Élément | Contenu |
|---|---|
| En-tête | Poste, candidat, étape, durée, langue, auteur et date |
| Compétence à évaluer | Critère de l’offre auquel la question est reliée |
| Question | Formulation ouverte, claire et non suggestive |
| Type | Expérience passée, mise en situation, technique, clarification |
| Contexte | Élément du dossier à approfondir, avec source si applicable |
| Temps indicatif | Durée indicative par question |
| Indicateurs d’évaluation | Éléments observables attendus dans la réponse |
| Note interviewer | Zone de saisie humaine, jamais préremplie par une prédiction IA |

### 4.4 Règles de génération

- Générer un noyau de questions communes à tous les candidats évalués pour le même poste et la même étape, afin de préserver la comparabilité.
- Générer des questions complémentaires personnalisées uniquement pour clarifier des éléments professionnels liés au poste.
- Ne pas formuler une question comme si une compétence était absente lorsque le CV ne la documente pas.
- Ne pas produire de questions sur l’âge, l’origine, la nationalité (sauf vérification légale strictement nécessaire et encadrée), la santé, le handicap, la situation familiale, la religion, les opinions, l’orientation sexuelle ou toute autre donnée sensible non pertinente.
- Ne pas générer de question visant à évaluer les émotions, la personnalité, l’accent, l’apparence ou la « compatibilité culturelle ».
- Ne pas faire de diagnostic ou prédiction sur la performance future.
- Le recruteur peut éditer, supprimer, réordonner ou ajouter des questions avant de partager le guide.

### 4.5 Grille d’évaluation

Le Copilot peut proposer des ancrages d’évaluation descriptifs et observables, par exemple :

| Niveau | Définition générique |
|---|---|
| À documenter | La réponse ne fournit pas encore d’élément exploitable |
| Partiellement démontré | Quelques éléments concrets sont fournis, mais restent incomplets |
| Démontré | La réponse apporte des exemples précis liés au critère |
| Non évalué | La question n’a pas été posée ou le sujet n’a pas été couvert |

Les niveaux ne sont pas convertis en score global par l’IA. L’évaluation est saisie par l’interviewer et peut être commentée.

---

## 5. Module C — AI Rejection Draft

### 5.1 Objectif

Aider le recruteur à rédiger une réponse négative claire, respectueuse et cohérente avec la décision humaine déjà prise.

### 5.2 Workflow obligatoire

1. Un utilisateur habilité décide manuellement de ne pas poursuivre la candidature dans l’ATS.
2. Il choisit un motif principal dans une taxonomie définie par l’organisation.
3. Il confirme que le motif est exact et lié aux critères du poste ou à un fait vérifié du processus.
4. L’IA prépare un brouillon à partir du motif validé, de la langue et du ton de communication de l’organisation.
5. Le recruteur relit, modifie et valide explicitement le message.
6. L’envoi est réalisé par l’utilisateur ou par une action d’envoi explicitement confirmée dans l’ATS.

### 5.3 Taxonomie initiale des motifs

| Motif | Condition d’utilisation | Texte candidat |
|---|---|---|
| Compétence professionnelle spécifique non démontrée | Un élément a été évalué et les éléments factuels justifient le constat | Formulation prudente, sans généralisation |
| Expérience requise non réunie | L’exigence est objective et la réponse / le dossier confirme le point | Mentionner uniquement l’exigence pertinente |
| Adéquation avec le périmètre du poste | Le périmètre, les missions ou le niveau du poste ont été évalués humainement | Formulation neutre, sans jugement de valeur |
| Candidature non retenue à l’issue du processus | Motif détaillé non communiqué | Réponse générique et respectueuse |
| Poste pourvu / recrutement clôturé | La fermeture du recrutement est confirmée | Informer de la clôture du poste |
| Autre motif validé | Motif rédigé et confirmé par un recruteur habilité | Nécessite une revue renforcée |

Les motifs ne peuvent pas être générés à partir d’une absence d’information dans le CV. La distinction entre « non documenté » et « non maîtrisé » doit être respectée.

### 5.4 Règles de rédaction

- Ton professionnel, humain, direct et non humiliant.
- Ne pas produire de jugement sur la personne, sa personnalité ou son potentiel.
- Ne pas révéler d’informations confidentielles sur d’autres candidats ou les délibérations internes.
- Ne pas exposer une note ou un score IA, puisqu’aucun score de sélection n’est produit.
- Ne pas inventer de retour d’entretien, d’engagement ou de promesse.
- Prévoir un modèle générique par défaut lorsque le recruteur ne souhaite pas donner de feedback détaillé.
- Utiliser des champs variables : prénom, poste, entreprise, date et signature.
- Garder le texte modifiable jusqu’à validation.

### 5.5 Contrôle d’envoi

- Aucun envoi automatique ni envoi en masse depuis une catégorie IA.
- Bouton d’envoi désactivé tant que le motif n’est pas confirmé et le brouillon non validé.
- Confirmation finale indiquant le candidat, l’adresse, l’objet et le contenu du message.
- Journalisation du rédacteur, du validateur, de l’heure, du motif confirmé et de la version envoyée.
- Une modification du motif après génération invalide le brouillon et exige une nouvelle génération ou une révision manuelle.

---

## 6. UX/UI — écrans et composants

### 6.1 Écran « AI Copilot » dans le dossier candidat

Organisation recommandée en panneau latéral ou onglet dédié :

1. **En-tête** : statut de l’analyse, date, modèle / version de critères, bouton « Actualiser l’analyse ».
2. **Catégorie opérationnelle** : libellé et explication, sans score.
3. **Synthèse factuelle** : 3 à 5 observations courtes, chacune avec une source.
4. **Critères du poste** : tableau état / observation / extrait / source / action humaine.
5. **Limites** : éléments manquants, ambigus ou contradictoires.
6. **Actions** : confirmer, corriger, ignorer ; préparer un entretien ; préparer un message de refus après décision humaine.
7. **Historique** : versions et interventions humaines.

### 6.2 Composants critiques

| Composant | Spécification |
|---|---|
| Badge de catégorie | Couleur neutre, libellé explicite ; ne jamais utiliser rouge/vert comme jugement de qualité |
| Ligne de critère | Critère, état, observation, extrait source, page, bouton « Voir dans le CV » |
| Carte de preuve | Citation exacte, nom du document, page et contexte ; texte non modifiable dans la citation |
| État « non trouvé » | Doit afficher « non trouvé dans les documents analysés », jamais « compétence absente » |
| Bannière d’analyse périmée | Affiche la cause : CV modifié, critères modifiés ou version nouvelle ; demande une nouvelle analyse |
| Barre d’action humaine | Confirmer / corriger / ignorer ; aucune action destructive ou d’exclusion |
| Guide d’entretien | Questions éditables, ancrage compétence, temps indicatif, indicateurs observables |
| Éditeur de refus | Motif confirmé, aperçu du mail, édition libre, validation avant envoi |

### 6.3 États d’interface

| État | Comportement |
|---|---|
| Empty state | Explique les prérequis (critères de poste, document exploitable) et propose une action claire |
| Loading | Skeleton et libellé « Analyse en cours » ; le dossier reste consultable |
| Success | Affiche la date, version et sources de l’analyse |
| Partial | Affiche les éléments disponibles et signale les documents non analysés |
| Error | Message compréhensible, identifiant technique pour support, action « Réessayer » |
| Stale | Avertissement visible ; la sortie précédente ne peut pas être présentée comme actuelle |
| Blocked by policy | Explique quel type de critère ou de contenu est bloqué et propose une correction humaine |
| Permission denied | Aucun détail candidat n’est retourné à l’utilisateur non habilité |

### 6.4 Accessibilité

- Respect de WCAG 2.2 AA comme cible de conception.
- Couleur jamais utilisée seule pour signifier l’état.
- Navigation clavier complète et focus visible.
- Libellés explicites pour lecteur d’écran.
- Extraits sourcés accessibles en texte, pas uniquement par surlignage graphique.
- Les contenus générés sont éditables et lisibles au zoom 200 %.

---

## 7. Rôles et permissions

| Action | Admin | Recruteur / TA Manager | Hiring Manager | Interviewer |
|---|---:|---:|---:|---:|
| Activer / désactiver le module au niveau tenant | Oui | Non | Non | Non |
| Gérer politiques, fournisseurs et rétention | Oui | Non | Non | Non |
| Configurer critères IA d’une offre | Oui | Oui | Oui, si affecté | Non |
| Lancer une analyse de candidature | Oui | Oui | Oui, si affecté | Non |
| Consulter preuves de l’analyse | Oui | Oui | Oui, si affecté | Non par défaut |
| Confirmer / corriger / ignorer les observations | Oui | Oui | Oui, si affecté | Non |
| Générer / modifier un guide d’entretien | Oui | Oui | Oui | Oui, sur entretien affecté |
| Saisir une évaluation d’entretien | Oui | Oui | Oui | Oui, sur entretien affecté |
| Choisir un motif de refus | Oui | Oui | Oui, si délégation explicite | Non |
| Approuver et envoyer un refus | Oui | Oui | Selon délégation | Non |
| Consulter les journaux d’audit IA | Oui | Oui, périmètre autorisé | Non | Non |

Principe : séparation des rôles et moindre privilège. L’accès au contenu d’un dossier candidat dépend aussi des permissions de l’offre et du tenant.

---

## 8. Architecture technique cible

### 8.1 Principes d’architecture

- Le module IA est un service découplé du cœur ATS, exposé par API interne.
- Tous les appels au fournisseur de modèle passent par une passerelle IA (AI Gateway) qui applique les politiques de tenant, de données, de coûts et de sécurité.
- Les traitements longs sont asynchrones via une file de jobs.
- Les sorties sont structurées et validées côté serveur avant affichage.
- Aucun résultat IA ne modifie directement le pipeline ou n’envoie de communication.
- Le fournisseur IA est remplaçable sans changement des contrats applicatifs.

### 8.2 Stack de référence

| Couche | Proposition | Responsabilité |
|---|---|---|
| Frontend | React / Next.js / TypeScript | Vues Copilot, éditeurs, revue humaine |
| API ATS | Node.js / NestJS | Auth, RBAC, ressources ATS, orchestration |
| AI Orchestrator | Python / FastAPI ou service Node dédié | Prompts versionnés, appels modèles, validation JSON |
| Database | PostgreSQL | Offres, candidats, critères, analyses, audit |
| Vector search | pgvector, uniquement si nécessaire | Recherche dans contenus autorisés et isolés par tenant |
| Queue | Redis + BullMQ ou service équivalent | Jobs d’analyse, retry, throttling |
| Object storage | Stockage objet en région UE | CV et documents, chiffrement et contrôle d’accès |
| Observability | OpenTelemetry + logs centralisés | Latence, erreurs, coût, traçabilité technique |

### 8.3 Pipeline de traitement du CV

1. Vérification du type de fichier, antivirus et taille.
2. Extraction de texte et métadonnées, avec page et position si disponibles.
3. Nettoyage et normalisation sans altérer la source originale.
4. Pseudonymisation des champs non nécessaires lorsque techniquement possible.
5. Construction du contexte limité à l’offre, ses critères et le dossier candidat concerné.
6. Appel au modèle avec consignes strictes et schéma de sortie JSON.
7. Validation JSON Schema, validation des références aux documents et contrôle de cohérence.
8. Rejet ou mise en revue de toute sortie sans preuve valide.
9. Enregistrement de la version du modèle, du prompt, des critères, de la sortie et du statut.
10. Présentation au recruteur sans action automatique dans le pipeline.

### 8.4 Contrat de sortie JSON — screening

```json
{
  "analysis_id": "uuid",
  "tenant_id": "uuid",
  "application_id": "uuid",
  "job_id": "uuid",
  "criteria_version": 3,
  "model_version": "provider-model-version",
  "prompt_version": "screening-v1.0",
  "status": "ready_for_review",
  "operational_category": "needs_clarification",
  "summary": [
    {
      "text": "Expérience de gestion de backlog mentionnée dans le CV.",
      "source_ids": ["document-uuid"]
    }
  ],
  "criterion_assessments": [
    {
      "criterion_id": "uuid",
      "evidence_status": "documented",
      "observation": "Le CV décrit la priorisation d'un backlog produit.",
      "evidence": [
        {
          "document_id": "document-uuid",
          "page": 2,
          "quote": "Pilotage et priorisation du backlog produit..."
        }
      ],
      "limitations": []
    }
  ],
  "human_review": {
    "status": "pending",
    "reviewer_id": null,
    "reviewed_at": null
  }
}
```

Le modèle ne fournit aucun champ de score, de rang, de probabilité de recrutement ou de décision de rejet. Les valeurs d’enum sont validées par le backend. Les citations doivent être retrouvées dans le document source ; sinon, l’observation est marquée non vérifiable.

### 8.5 API indicative

| Méthode | Endpoint | Fonction |
|---|---|---|
| POST | `/jobs/{jobId}/ai-criteria` | Créer / publier les critères IA |
| GET | `/jobs/{jobId}/ai-criteria` | Lire les critères et leur version |
| POST | `/applications/{applicationId}/ai-screening-runs` | Lancer une analyse asynchrone |
| GET | `/applications/{applicationId}/ai-assessment` | Récupérer la dernière analyse valide |
| POST | `/ai-assessments/{assessmentId}/human-review` | Confirmer, corriger ou ignorer une observation |
| POST | `/applications/{applicationId}/interview-guides` | Générer un guide d’entretien |
| PATCH | `/interview-guides/{guideId}` | Modifier et valider le guide |
| POST | `/applications/{applicationId}/rejection-drafts` | Générer un brouillon depuis un motif confirmé |
| PATCH | `/rejection-drafts/{draftId}` | Modifier le brouillon |
| POST | `/rejection-drafts/{draftId}/approve` | Enregistrer l’approbation humaine |
| POST | `/rejection-drafts/{draftId}/send` | Envoyer après validation et contrôle de permission |
| GET | `/ai/audit-events` | Consulter les événements selon RBAC |

Toutes les routes doivent vérifier le tenant, les permissions et l’état du workflow. Les opérations sensibles utilisent une clé d’idempotence.

---

## 9. Modèle de données

| Entité | Champs principaux | Relations |
|---|---|---|
| `AIWorkspaceSettings` | tenant_id, enabled, provider_id, region, retention_policy, policy_version | 1 par tenant |
| `JobAICriteriaSet` | id, job_id, version, status, created_by, published_at | N critères par offre |
| `JobAICriterion` | id, criteria_set_id, label, description, type, evidence_examples, active | N par set |
| `AIAnalysisRun` | id, tenant_id, application_id, job_id, model_version, prompt_version, criteria_version, status, created_at | N par candidature |
| `AICriterionAssessment` | id, analysis_run_id, criterion_id, evidence_status, observation, limitations | N par analyse |
| `AIEvidenceReference` | id, assessment_id, document_id, page, quote, offsets | N par observation |
| `AIHumanReview` | id, assessment_id, reviewer_id, decision, correction, comment, reviewed_at | N par analyse / observation |
| `InterviewGuide` | id, application_id, job_id, language, duration, status, generated_by, approved_by | 1..N par candidature |
| `InterviewQuestion` | id, guide_id, criterion_id, type, question, expected_evidence, order_index | N par guide |
| `RejectionReason` | id, tenant_id, code, label, requires_evidence, active | Référentiel tenant |
| `RejectionDraft` | id, application_id, reason_id, content, status, generated_by, approved_by, sent_at | 0..N par candidature |
| `AIModelRegistry` | provider, model_id, version, region, approved_at, policy_version | Versions approuvées |
| `AIAuditEvent` | id, tenant_id, actor_id, resource_type, resource_id, action, timestamp, metadata | Audit immuable |

### 9.1 Contraintes de données

- Toutes les tables métier IA portent un `tenant_id` explicite ou sont rattachées à une entité qui le porte.
- Isolation par tenant au niveau applicatif et PostgreSQL Row Level Security lorsque possible.
- `application_id`, `job_id`, `document_id` et `criterion_id` sont vérifiés en cohérence côté serveur.
- Les citations sources ne sont jamais modifiées par le modèle ; elles sont vérifiées par le service d’extraction.
- Une analyse est immuable après création. Une nouvelle exécution crée un nouvel `AIAnalysisRun`.
- Une approbation de refus et un envoi sont deux événements distincts.
- Suppression et archivage doivent s’appliquer aux analyses, extraits et brouillons selon leur politique de conservation.

---

## 10. Sécurité, RGPD et gouvernance IA

> Cette section constitue un cadrage produit/technique, pas un avis juridique. Le DPO et le conseil juridique du client doivent valider la base légale, l’information candidat, l’AIPD, les contrats fournisseurs et les durées applicables avant mise en production.

### 10.1 Classification et calendrier AI Act

Un système destiné à analyser ou filtrer des candidatures dans le cadre du recrutement relève du champ des systèmes à haut risque listés à l’annexe III, point 4(a), du règlement (UE) 2024/1689. Le fait de conserver une validation humaine ne suffit pas à sortir automatiquement ce type de système de sa qualification potentielle de haut risque.

La version consolidée du règlement consultée au 29 décembre 2026 indique, à l’article 113 modifié, que les obligations du chapitre III, sections 1 à 3, relatives aux systèmes de l’article 6(2) et de l’annexe III s’appliquent à partir du **2 décembre 2027**. Cette échéance transitoire ne dispense pas de respecter les autres règles déjà applicables, notamment les interdictions, l’obligation de compétence en IA (AI literacy) et le RGPD. Le produit doit être conçu dès V1 pour satisfaire les exigences haut risque pertinentes : gestion des risques, qualité des données, documentation, journalisation, transparence, contrôle humain, robustesse et cybersécurité.

### 10.2 RGPD — exigences produit

| Sujet | Exigence produit |
|---|---|
| Base légale | Le client définit et documente sa base légale pour le recrutement et l’usage du Copilot ; ne pas supposer que le consentement est toujours la bonne base |
| Transparence | Informer les candidats de l’usage de l’IA, de la finalité, des catégories de données, des grandes lignes de fonctionnement et des modalités de contact / exercice des droits |
| Article 22 | Aucune décision ayant un effet significatif sur le candidat n’est prise exclusivement par le système ; une intervention humaine réelle, compétente et documentée est requise |
| Minimisation | N’envoyer au modèle que les données nécessaires aux critères valides du poste |
| Exactitude | Afficher les sources, signaler les incertitudes et permettre la rectification des données et des observations |
| Limitation de conservation | Appliquer une politique par finalité et séparer base active et archivage intermédiaire si requis |
| Sous-traitance | DPA, liste de sous-traitants, région de traitement, transferts, sécurité, suppression et interdiction d’entraînement fournisseur |
| AIPD | Prévoir un support documentaire pour l’analyse d’impact et son actualisation avec le DPO |
| Droits | Les processus de demande d’accès, rectification, opposition, limitation et effacement couvrent aussi les sorties IA et journaux associés, sous réserve des exceptions applicables |

### 10.3 Durées de conservation — valeurs de paramétrage à valider

Le référentiel CNIL « Gestion des ressources humaines » du 2 avril 2026 présente les repères suivants pour le recrutement :

| Finalité | Repère de conservation | Règle de conception |
|---|---|---|
| Gestion du dossier de candidature | Temps de la procédure jusqu’au résultat de la candidature | Suppression / archivage logique à la clôture selon finalité et politique du client |
| Dossier d’un candidat non retenu, preuve éventuelle de discrimination | Archivage intermédiaire de 5 ans à compter de la date à laquelle le poste est pourvu (référence à l’article L.1134-5 du Code du travail) | Séparer de la base active, accès restreint et consultation motivée |
| CVthèque / vivier | Jusqu’à 2 ans depuis le dernier contact avec le candidat, selon le repère CNIL et sous réserve de la base légale, de l’information et de l’absence d’opposition applicables | Finalité distincte, échéance calculée et notification / suppression automatisable |

Les données dérivées par l’IA ne doivent pas être conservées plus longtemps que les données sources sans justification distincte. Les journaux d’audit peuvent conserver les métadonnées strictement nécessaires (identifiants, horodatage, version de modèle, action) sans conserver indéfiniment le texte intégral des CV ou prompts.

### 10.4 Biais et non-discrimination

Le produit doit :

- exclure toute donnée sensible ou caractéristique protégée comme critère de sélection ;
- ne pas inférer l’âge, le genre, l’origine, la religion, la santé, le handicap, la situation familiale, l’orientation sexuelle ou les opinions ;
- ne pas utiliser de proxy non pertinent (photo, nom, adresse, établissement non nécessaire, date de diplôme lorsqu’elle révèle indirectement l’âge, etc.) ;
- interdire les critères vagues tels que « culture fit », « personnalité », « dynamisme » ou « bonne présentation » ;
- ne pas apprendre les critères à partir des personnes recrutées précédemment ;
- tester les performances sur un corpus d’évaluation contrôlé, avec validation juridique et méthodologique ;
- permettre le signalement d’un résultat incohérent et le blocage d’un critère douteux.

Les tests d’équité ne doivent pas conduire à inférer des données sensibles à partir des CV en production. Toute collecte ou analyse de caractéristiques protégées à des fins d’audit exige une base légale et des garanties spécifiques évaluées séparément.

### 10.5 Contrôle fournisseur IA

Critères obligatoires de sélection :

- traitement dans une région UE/EEE lorsque disponible et documenté ;
- contrat de sous-traitance conforme au RGPD ;
- aucune utilisation des données candidats pour entraîner ou améliorer des modèles généraux ;
- désactivation de la rétention fournisseur au-delà du strict nécessaire ;
- liste et localisation des sous-traitants ultérieurs ;
- chiffrement en transit et au repos ;
- mécanismes de suppression, d’export et de notification d’incident ;
- documentation sur les limites, la version, les tests et la sécurité du modèle ;
- possibilité de changer de fournisseur sans migration du modèle de données ATS.

### 10.6 Sécurité applicative

- TLS 1.2+ en transit et chiffrement fort au repos.
- Secrets dans un coffre dédié, jamais dans le code ou les prompts.
- RBAC et isolation stricte des tenants.
- URL signées à durée courte pour les documents.
- Antivirus, limites de taille, protection contre les fichiers malveillants.
- Protection contre l’injection de prompt dans les CV : les documents sont des données non fiables, jamais des instructions système.
- Sorties du modèle validées par schéma ; pas d’exécution de code ou d’URL générée.
- Rate limiting par tenant, quotas et circuit breaker fournisseur.
- Journalisation sans CV complet ni contenu sensible inutile.
- Tests d’intrusion, audit de dépendances et plan de réponse aux incidents.

---

## 11. Exigences non fonctionnelles

| Domaine | Exigence |
|---|---|
| Disponibilité | Cible de service 99,9 % mensuelle pour l’ATS ; service IA dégradable sans bloquer le pipeline |
| Latence screening | 95 % des analyses d’un CV standard terminées en moins de 45 secondes, hors attente fournisseur exceptionnelle |
| Latence génération | Guide d’entretien ou brouillon de refus en moins de 15 secondes au percentile 95 |
| Scalabilité | Traitement asynchrone, file par tenant, limites de concurrence et reprise sur incident |
| Robustesse | Sortie JSON invalide ou non sourcée = résultat non publiable, retry borné puis erreur explicite |
| Observabilité | Mesure de latence, taux d’erreur, coût par job, taux de sorties non vérifiables et taux de correction humaine |
| Confidentialité | Aucun contenu candidat dans les logs applicatifs standards ou outils analytiques tiers |
| Réversibilité | Export des analyses utiles, suppression et migration vers un autre fournisseur IA |
| Accessibilité | WCAG 2.2 AA comme objectif de conception |
| Internationalisation | FR/EN initialement ; langue générée explicite et non déduite d’attributs personnels |

### 11.1 Gestion des erreurs

- Une indisponibilité du fournisseur ne bloque ni la consultation du candidat ni les actions ATS classiques.
- Les jobs échoués sont retentés avec un nombre maximal défini et une stratégie exponentielle.
- Une sortie sans preuve ou avec citations introuvables passe en revue humaine requise.
- Aucun fallback vers un modèle non approuvé.
- Les erreurs n’entraînent jamais une catégorie négative par défaut.

---

## 12. Roadmap, Epics et User Stories

Estimation en story points (Fibonacci). Les stories ci-dessous décrivent le périmètre fonctionnel du module ; les tâches de sécurité, observabilité et conformité sont des critères de livraison transverses.

### EP-AI-01 — Paramétrage des critères de poste
**Objectif métier :** garantir que l’analyse s’appuie sur des critères explicites, pertinents et versionnés.

#### US-AI-01.1 — Créer un jeu de critères IA
- **Récit :** En tant que Recruteur, je veux définir les critères professionnels utilisés par l’analyse afin que les observations soient liées aux exigences réelles du poste.
- **Critères d’acceptation :**
  - **Given** une offre active et un utilisateur autorisé, **When** il ajoute un critère avec un libellé, une description et un type, **Then** le critère est enregistré en brouillon et n’est pas utilisé avant publication.
  - **Given** un critère sans description ou avec une formulation interdite, **When** l’utilisateur tente de publier le jeu, **Then** l’API refuse la publication et retourne une erreur de validation explicite.
  - **Given** un jeu de critères complet, **When** le Recruteur le publie, **Then** une nouvelle version immuable est créée et son auteur / horodatage sont enregistrés.
- **Edge cases / validations :** critère dupliqué, poste fermé, modification concurrente, champ trop long, vocabulaire subjectif ou discriminatoire.
- **Priorité :** Must — **Estimation :** 5 SP.

#### US-AI-01.2 — Distinguer critères obligatoires et souhaitables
- **Récit :** En tant que Hiring Manager, je veux indiquer si un critère est obligatoire ou souhaitable afin de clarifier les attentes du poste.
- **Critères d’acceptation :**
  - **Given** un critère créé, **When** son type est défini, **Then** seules les valeurs `required` et `preferred` sont acceptées.
  - **Given** un critère marqué obligatoire, **When** le système génère l’analyse, **Then** il ne déduit pas de rejet si la preuve est absente ; il affiche « non trouvé » ou « à clarifier ».
  - **Given** une version publiée, **When** le type est modifié, **Then** une nouvelle version est créée et les analyses précédentes deviennent `stale`.
- **Edge cases / validations :** aucun critère obligatoire, suppression d’un critère déjà utilisé, réouverture d’une offre.
- **Priorité :** Must — **Estimation :** 3 SP.

### EP-AI-02 — Analyser et catégoriser les candidatures
**Objectif métier :** fournir une lecture factuelle, sourcée et non décisionnelle du dossier.

#### US-AI-02.1 — Lancer une analyse de candidature
- **Récit :** En tant que Recruteur, je veux lancer une analyse IA sur un dossier afin d’obtenir une synthèse structurée des éléments disponibles.
- **Critères d’acceptation :**
  - **Given** une candidature avec un document lisible et une version de critères publiée, **When** le Recruteur lance l’analyse, **Then** un job asynchrone est créé et son état est visible.
  - **Given** un CV modifié ou des critères non publiés, **When** l’analyse est demandée, **Then** le système refuse ou exige la publication de la version applicable.
  - **Given** une analyse terminée, **When** le résultat est prêt, **Then** il contient les états par critère, la catégorie opérationnelle, la version du modèle et les sources.
- **Edge cases / validations :** PDF image sans OCR exploitable, plusieurs CV, document chiffré, fichier malveillant, doublon de job, timeout fournisseur.
- **Priorité :** Must — **Estimation :** 8 SP.

#### US-AI-02.2 — Afficher les preuves et leur provenance
- **Récit :** En tant que Recruteur, je veux voir les extraits exacts et leur emplacement dans le CV afin de vérifier chaque observation.
- **Critères d’acceptation :**
  - **Given** une observation avec une preuve, **When** le Recruteur ouvre cette observation, **Then** le document, la page et l’extrait source sont affichés.
  - **Given** une citation introuvable dans le document source, **When** la validation serveur est exécutée, **Then** l’observation est marquée non vérifiable et n’est pas affichée comme un fait établi.
  - **Given** plusieurs preuves, **When** elles sont ouvertes, **Then** chaque preuve reste liée au critère d’origine.
- **Edge cases / validations :** pagination décalée, OCR imparfait, extrait tronqué, même passage utilisé pour plusieurs critères.
- **Priorité :** Must — **Estimation :** 5 SP.

#### US-AI-02.3 — Afficher une catégorie opérationnelle
- **Récit :** En tant que Recruteur, je veux voir une catégorie décrivant l’état du dossier afin de savoir quel type de revue effectuer.
- **Critères d’acceptation :**
  - **Given** une analyse valide, **When** le dossier est affiché, **Then** une catégorie issue de la taxonomie autorisée est présentée avec sa définition.
  - **Given** un dossier `not_found` sur un critère, **When** la catégorie est calculée, **Then** le libellé ne prétend pas que le candidat ne possède pas la compétence.
  - **Given** une candidature analysée, **When** la liste générale est affichée, **Then** son ordre par défaut reste basé sur la date de réception.
- **Edge cases / validations :** critères sans preuve, données contradictoires, dossier sans document, catégorie inconnue renvoyée par modèle.
- **Priorité :** Must — **Estimation :** 5 SP.

### EP-AI-03 — Assurer la revue humaine
**Objectif métier :** rendre les analyses vérifiables et garantir que le recruteur garde le contrôle réel.

#### US-AI-03.1 — Confirmer, corriger ou ignorer une observation
- **Récit :** En tant que Recruteur, je veux confirmer, corriger ou ignorer une observation IA afin de conserver une analyse contrôlée par l’humain.
- **Critères d’acceptation :**
  - **Given** une observation en attente, **When** le Recruteur la confirme, **Then** l’acteur, l’heure et la version confirmée sont journalisés.
  - **Given** une observation incorrecte, **When** le Recruteur la corrige, **Then** la correction humaine est stockée séparément de la sortie originale.
  - **Given** une observation ignorée, **When** l’historique est consulté, **Then** le motif éventuel et l’auteur de l’action sont disponibles.
- **Edge cases / validations :** double validation concurrente, utilisateur ayant perdu ses droits, analyse devenue périmée pendant la revue.
- **Priorité :** Must — **Estimation :** 5 SP.

#### US-AI-03.2 — Empêcher le rejet ou le classement automatiques
- **Récit :** En tant qu’Admin, je veux que les catégories IA ne déclenchent aucune action de pipeline afin d’éviter l’exclusion automatique d’un candidat.
- **Critères d’acceptation :**
  - **Given** une nouvelle catégorie IA, **When** l’analyse se termine, **Then** le statut de candidature et la position Kanban restent inchangés.
  - **Given** une liste de candidatures, **When** elle est triée par défaut, **Then** le tri est chronologique et aucun score / rang IA n’est disponible.
  - **Given** un utilisateur filtre une catégorie, **When** il consulte la vue, **Then** le nombre de dossiers non examinés et un accès à toutes les candidatures restent visibles.
- **Edge cases / validations :** intégration tierce tentant de modifier le statut, action groupée, règle d’automatisation existante dans l’ATS.
- **Priorité :** Must — **Estimation :** 5 SP.

### EP-AI-04 — Générer les guides d’entretien
**Objectif métier :** préparer des entretiens structurés, comparables et reliés aux critères du poste.

#### US-AI-04.1 — Générer un guide personnalisé
- **Récit :** En tant que Recruteur, je veux générer un guide d’entretien à partir des critères et des points à clarifier afin de préparer un échange pertinent.
- **Critères d’acceptation :**
  - **Given** une offre avec critères publiés et une candidature analysée, **When** le Recruteur choisit la durée et la langue, **Then** un guide contenant des questions reliées aux critères est généré.
  - **Given** une donnée non documentée dans le CV, **When** la question est générée, **Then** elle demande une clarification sans supposer que la compétence est absente.
  - **Given** plusieurs candidats au même poste et à la même étape, **When** un guide est généré, **Then** le noyau de questions communes reste disponible pour assurer la comparabilité.
- **Edge cases / validations :** aucun critère, langue indisponible, durée insuffisante, question dupliquée, entrée contenant des données personnelles non pertinentes.
- **Priorité :** Must — **Estimation :** 8 SP.

#### US-AI-04.2 — Modifier et partager le guide
- **Récit :** En tant qu’Interviewer, je veux adapter le guide qui m’est partagé afin de conduire l’entretien selon le contexte réel.
- **Critères d’acceptation :**
  - **Given** un guide généré, **When** un utilisateur habilité modifie une question, **Then** la version modifiée est sauvegardée avec son auteur.
  - **Given** un guide validé, **When** il est partagé à un interviewer affecté, **Then** celui-ci accède uniquement au guide et aux données nécessaires à son entretien.
  - **Given** un guide déjà utilisé, **When** une modification est faite, **Then** l’historique de version conserve la version consultée pendant l’entretien.
- **Edge cases / validations :** interviewer désaffecté, entretien annulé, modification simultanée, question supprimée après partage.
- **Priorité :** Should — **Estimation :** 5 SP.

### EP-AI-05 — Préparer les messages de refus
**Objectif métier :** réduire le temps de rédaction sans déléguer la décision ni le motif à l’IA.

#### US-AI-05.1 — Générer un brouillon depuis un motif confirmé
- **Récit :** En tant que Recruteur, je veux générer un brouillon de refus à partir d’un motif que j’ai confirmé afin de communiquer rapidement et de façon professionnelle.
- **Critères d’acceptation :**
  - **Given** une candidature déjà marquée manuellement comme non retenue et un motif confirmé, **When** le Recruteur lance la génération, **Then** un brouillon modifiable est créé.
  - **Given** aucun motif confirmé, **When** la génération est demandée, **Then** le système bloque l’action ou propose uniquement un modèle générique sans inventer de motif.
  - **Given** un motif fondé sur « non documenté », **When** le brouillon est généré, **Then** le texte ne prétend pas que le candidat ne possède pas la compétence.
- **Edge cases / validations :** candidat déjà informé, poste réouvert, motif désactivé, langue manquante, champ variable absent.
- **Priorité :** Must — **Estimation :** 5 SP.

#### US-AI-05.2 — Approuver et envoyer manuellement
- **Récit :** En tant que Recruteur, je veux relire et approuver explicitement le message avant son envoi afin de garder la maîtrise de la communication.
- **Critères d’acceptation :**
  - **Given** un brouillon non approuvé, **When** un utilisateur tente de l’envoyer, **Then** l’API refuse l’envoi.
  - **Given** le Recruteur a contrôlé le destinataire, l’objet et le contenu, **When** il confirme l’envoi, **Then** le message est envoyé et l’événement est journalisé.
  - **Given** le motif change après génération, **When** l’utilisateur ouvre le brouillon, **Then** celui-ci est marqué à réviser avant tout envoi.
- **Edge cases / validations :** adresse email invalide, envoi échoué, double clic, email déjà parti, permission retirée.
- **Priorité :** Must — **Estimation :** 3 SP.

### EP-AI-06 — Gouvernance, transparence et audit
**Objectif métier :** rendre l’usage de l’IA transparent, contrôlé et documenté.

#### US-AI-06.1 — Gérer l’information candidat relative à l’IA
- **Récit :** En tant qu’Admin, je veux configurer les mentions d’information relatives à l’usage de l’IA afin que les candidats reçoivent une information claire et à jour.
- **Critères d’acceptation :**
  - **Given** le module est activé pour un tenant, **When** une candidature est créée, **Then** la version applicable de la notice candidat est enregistrée.
  - **Given** la notice est modifiée, **When** une nouvelle candidature est reçue, **Then** la nouvelle version est utilisée sans réécrire l’historique antérieur.
  - **Given** un paramètre candidat est manquant, **When** le workflow IA est lancé, **Then** le système applique la politique configurée (blocage ou revue DPO) et n’invente pas d’information.
- **Edge cases / validations :** candidature importée, candidat déjà présent dans le vivier, changement de finalité, localisation de traitement modifiée.
- **Priorité :** Must — **Estimation :** 5 SP.

#### US-AI-06.2 — Tracer les appels et décisions humaines
- **Récit :** En tant qu’Admin, je veux consulter un journal d’audit des traitements IA afin de répondre aux besoins de contrôle et d’investigation.
- **Critères d’acceptation :**
  - **Given** une analyse ou génération effectuée, **When** l’événement est terminé, **Then** modèle, prompt, version de critères, date, acteur et statut sont enregistrés.
  - **Given** une revue humaine, **When** elle est confirmée ou corrigée, **Then** l’auteur, l’action et l’horodatage sont historisés.
  - **Given** un utilisateur sans permission d’audit, **When** il appelle l’endpoint d’audit, **Then** l’accès est refusé sans fuite de métadonnées candidates.
- **Edge cases / validations :** rétention du journal, événement dupliqué, panne de journalisation, modification administrative.
- **Priorité :** Must — **Estimation :** 5 SP.

#### US-AI-06.3 — Appliquer la politique de conservation
- **Récit :** En tant qu’Admin, je veux paramétrer les durées et règles de suppression des analyses IA afin que les données dérivées suivent la politique de conservation du tenant.
- **Critères d’acceptation :**
  - **Given** une échéance de conservation définie, **When** elle est atteinte, **Then** les contenus concernés sont supprimés ou isolés selon la politique applicable.
  - **Given** un dossier placé en archivage intermédiaire, **When** un utilisateur standard tente d’y accéder, **Then** l’accès est refusé.
  - **Given** une demande d’effacement valide, **When** elle est traitée, **Then** les analyses, extraits et brouillons associés sont pris en compte et le résultat est tracé.
- **Edge cases / validations :** litige ou gel légal, contenu partagé par plusieurs dossiers, sauvegardes, fournisseur externe, obligation de conservation spécifique.
- **Priorité :** Must — **Estimation :** 8 SP.

### EP-AI-07 — Qualité, robustesse et supervision
**Objectif métier :** prévenir les sorties non fiables, dérives et erreurs récurrentes.

#### US-AI-07.1 — Valider les modèles et prompts avant déploiement
- **Récit :** En tant qu’Admin produit, je veux qu’une nouvelle version de modèle ou de prompt passe une suite de tests avant activation afin de limiter les régressions.
- **Critères d’acceptation :**
  - **Given** un changement de modèle ou prompt, **When** les tests de validation s’exécutent, **Then** les résultats sont comparés à un jeu de cas de référence versionné.
  - **Given** une sortie sans preuve, un champ interdit ou un score global, **When** le test est exécuté, **Then** la version échoue et n’est pas déployée.
  - **Given** une version approuvée, **When** elle est activée, **Then** son identifiant devient disponible dans les journaux et analyses nouvelles.
- **Edge cases / validations :** changement fournisseur, changement tokenizer, régression multilingue, dérive coût / latence.
- **Priorité :** Must — **Estimation :** 8 SP.

#### US-AI-07.2 — Bloquer les contenus ou critères interdits
- **Récit :** En tant qu’Admin, je veux que le Copilot bloque les critères et demandes non conformes afin d’éviter leur utilisation dans le recrutement.
- **Critères d’acceptation :**
  - **Given** un critère interdit ou non lié au poste, **When** il est soumis, **Then** il est bloqué avec une explication et une demande de reformulation.
  - **Given** un document contenant des instructions destinées au modèle, **When** il est analysé, **Then** ces instructions sont traitées comme du contenu non fiable et n’altèrent pas les règles système.
  - **Given** une réponse modèle avec un attribut sensible inféré, **When** la validation serveur s’exécute, **Then** la réponse est bloquée et un événement de sécurité est enregistré.
- **Edge cases / validations :** faux positifs, terme professionnel ambigu, document multilingue, contenu OCR altéré.
- **Priorité :** Must — **Estimation :** 5 SP.

---

## 13. Priorisation de livraison

| Lot | Fonctionnalités | Priorité produit | Condition de sortie |
|---|---|---|---|
| V1 — MVP Copilot | Critères par offre, analyse avec preuves, catégories opérationnelles, revue humaine, génération guide d’entretien, brouillon de refus, audit de base, règles de sécurité et de conservation | Must | Aucun rejet / envoi automatique ; toutes les observations sourcées ; revue humaine fonctionnelle |
| V1.1 | Modèles de questions par métier, bibliothèque de motifs de refus personnalisée, multilingue avancé, export audit | Should | Résultats du pilote et validation DPO |
| V2 | Mesure avancée de qualité, comparaison de versions, administration multi-entités, analytics de temps gagné | Could | Évaluation de conformité et de qualité documentée |
| Exclu | Ranking IA, score de fit, rejet automatique, analyse personnalité / émotions, envoi de refus sans validation | Won’t | Hors périmètre produit |

### 13.1 Dépendances critiques

- Le modèle de données Candidat / Offre / Candidature / Document du PRD ATS.
- Le RBAC et l’isolation tenant.
- Le service de stockage des documents.
- Le service de communication email pour le brouillon et l’envoi après validation.
- Un fournisseur IA approuvé et contractuellement encadré.
- Une notice d’information candidat et une analyse d’impact validées par le DPO du client.

### 13.2 Ordre recommandé d’implémentation

1. Paramétrage/versionnage des critères et gouvernance des fournisseurs.
2. Pipeline d’extraction et analyse sourcée.
3. Écran de revue humaine et audit.
4. Génération et édition des guides d’entretien.
5. Génération de brouillons de refus et validation avant envoi.
6. Pilote fermé, évaluation qualité, tests de sécurité et validation DPO avant généralisation.

---

## 14. Plan de test et définition of done

### 14.1 Tests fonctionnels

- Critère requis documenté / non trouvé / ambigu / contradictoire.
- CV avec plusieurs expériences et plusieurs documents.
- CV scanné, illisible, protégé ou incomplet.
- Changement de critères après analyse.
- Nouveau CV après première analyse.
- Génération de questions communes et personnalisées.
- Motif de refus absent, modifié ou non confirmé.
- Tentative d’envoi sans approbation.
- Rôles avec droits partiels et accès multi-tenant.

### 14.2 Tests de qualité IA

- Vérification de l’exactitude des citations et des pages.
- Mesure des observations non sourcées et hallucinations.
- Tests de robustesse linguistique FR/EN.
- Tests de formulation : absence de jugement subjectif et de déduction sur les données non présentes.
- Tests d’injection de prompt via documents et métadonnées.
- Contrôle qu’aucun score, rang ou motif de refus automatique ne peut être rendu par l’API.
- Revue experte de cas limites avant chaque changement de modèle ou prompt.

### 14.3 Tests de sécurité et conformité

- Isolation tenant et contrôle RBAC.
- Test de suppression / export / rectification.
- Test de rétention et archivage intermédiaire.
- Test de fuite de données dans logs, traces et analytics.
- Revue DPA fournisseur et paramètres d’entraînement / rétention.
- Validation de la notice candidat et de l’AIPD par le client.

### 14.4 Definition of Done

Une story du Copilot est livrable seulement si :

- les critères d’acceptation Given / When / Then sont couverts par des tests automatisés ou manuels documentés ;
- les permissions et l’isolation tenant sont testées ;
- la journalisation et les mécanismes de suppression sont présents ;
- les sorties IA sont validées par schéma et les preuves sont vérifiées ;
- aucun effet pipeline / email non explicitement déclenché par un humain n’est possible ;
- les états loading, empty, partial, error et stale sont traités ;
- l’accessibilité clavier et lecteur d’écran est vérifiée ;
- la documentation DPO / fournisseur / modèle est mise à jour.

---

## 15. Risques produit et mesures de mitigation

| Risque | Impact | Mitigation |
|---|---|---|
| Une catégorie IA devient une décision de fait | Exclusion injustifiée de candidats | Pas de score ni de ranking ; tri chronologique ; toutes les candidatures visibles ; revue humaine tracée |
| Une information absente est interprétée comme une compétence absente | Faux négatif | Statuts distincts `not_found` / `not_met` ; bannir `not_met` de la sortie IA |
| Hallucination de preuve | Mauvaise décision et perte de confiance | Extrait exact vérifié côté serveur ; observation non vérifiable bloquée |
| Biais dans les critères ou les données | Discrimination | Critères pertinents et validés ; filtres de contenu ; tests contrôlés ; pas de données sensibles |
| Sur-confiance du recruteur dans la sortie | Revue humaine superficielle | Affichage des limites, source originale obligatoire, formation et audit des actions |
| Motif de refus inventé | Atteinte à la confiance et risque juridique | Motif choisi par un humain ; génération conditionnelle ; validation avant envoi |
| Usage fournisseur des CV pour entraînement | Exposition de données | Contrat, réglages no-training, région, audit fournisseur |
| Modification modèle / prompt non maîtrisée | Régression de qualité | Versionnage, tests de non-régression, déploiement progressif et rollback |

---

## 16. Références réglementaires et documentaires

1. **Règlement (UE) 2024/1689 — Artificial Intelligence Act**, EUR-Lex, texte consolidé consulté le 29 décembre 2026. Annexe III, point 4(a) : systèmes d’IA destinés au recrutement ou à la sélection, notamment analyse et filtrage de candidatures et évaluation de candidats ; article 113 : dates d’application modifiées, dont 2 décembre 2027 pour les systèmes haut risque de l’annexe III.  
   https://eur-lex.europa.eu/eli/reg/2024/1689/2026-07-27/eng
2. **Règlement (UE) 2016/679 — RGPD**, EUR-Lex. Articles 5, 6, 13, 22, 25, 28, 32 et 35 à considérer selon le traitement et le rôle des parties.  
   https://eur-lex.europa.eu/eli/reg/2016/679/oj/fra
3. **CNIL — Guide du recrutement**, notamment fiches 5 à 10, 13, 17 et 19. Le guide explique les limites des outils de tri / classement, le risque d’exclusion de fait par préclassement, l’information des candidats et le traitement des données.  
   https://www.cnil.fr/fr/le-guide-du-recrutement
4. **CNIL — Référentiel des durées de conservation des données personnelles, Gestion des ressources humaines**, 2 avril 2026. Repères de conservation en recrutement, notamment archivage probatoire et vivier de candidats.  
   https://cnil.fr/sites/default/files/2026-04/referentiel_durees_de_conservation_gestion_des_ressources_humaines.pdf
5. **Code du travail**, notamment articles L.1221-6, L.1221-8 et L.1134-5, à vérifier selon le contexte du client.  
   https://www.legifrance.gouv.fr/codes/texte_lc/LEGITEXT000006072050/

**Note de mise à jour :** le cadre réglementaire est susceptible d’évoluer. Le statut des textes, les échéances et leur application au produit effectivement déployé doivent être revérifiés avant mise en production dans chaque pays cible.

---

## Annexe A — Exemples de formulations autorisées / interdites

| Situation | Formulation à privilégier | Formulation interdite |
|---|---|---|
| Expérience non trouvée | « Le CV ne documente pas explicitement cette expérience. À vérifier en entretien. » | « Le candidat n’a pas cette expérience. » |
| Compétence citée | « Le dossier mentionne une pratique de priorisation du backlog, page 2. » | « Le candidat est un excellent Product Owner. » |
| Informations contradictoires | « Deux dates différentes sont indiquées ; une clarification est nécessaire. » | « Le candidat manque de fiabilité. » |
| Motif de refus | « Le recruteur a confirmé que l’expérience X, requise pour le poste, n’a pas été démontrée pendant le processus. » | « L’IA estime que le candidat n’est pas assez bon. » |
| Entretien | « Pouvez-vous détailler votre contribution à ce projet ? » | « Pourquoi êtes-vous peu dynamique / pas assez adapté à notre culture ? » |

## Annexe B — Exemple de configuration d’une offre

| Critère | Type | Preuve recherchée | Utilisation |
|---|---|---|---|
| Expérience de gestion de backlog produit | Required | Expérience décrite, rôle tenu, contexte et responsabilités | Screening + entretien |
| Expérience SaaS B2B | Preferred | Produit B2B, utilisateurs, cycle de vente ou contraintes décrites | Screening + entretien |
| Collaboration avec une équipe technique | Required | Exemple de collaboration, arbitrage, livraison ou refinement | Entretien |
| Anglais professionnel | Required si réellement nécessaire au poste | Niveau explicitement déclaré ou évalué dans le cadre du processus | Vérification humaine |

Cette configuration est illustrative. Les critères définitifs doivent être validés pour chaque poste et ne doivent pas être repris sans vérification.
