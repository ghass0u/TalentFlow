"""Monte l'étude de cas TalentFlow dans le template Slidesgo « Tech Startup ».

Usage : python build_case_study.py <template.pptx> <dossier case-study> <sortie.pptx>
Le template n'est pas modifié : on part d'une copie en mémoire, on garde les
slides utiles, on remplace leurs textes et on ajoute les captures.
"""
import copy
import sys
from pathlib import Path

from lxml import etree
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.opc.package import Part
from pptx.opc.packuri import PackURI
from pptx.util import Emu, Inches, Pt

TPL, CS, OUT = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
CAP, ASSETS = CS / 'captures', CS / 'assets'
NS = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
      'p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
MUTED = RGBColor(0xC9, 0xCC, 0xEA)   # texte secondaire, contraste AA sur le fond sombre
ACCENT = RGBColor(0x2E, 0xF2, 0xE6)  # cyan du template

prs = Presentation(TPL)
src = list(prs.slides)


# ---------- structure : garder, dupliquer, réordonner ----------
def duplicate(slide, layout=None):
    """Copie une slide qui ne contient que des formes (pas d'image ni de graphique)."""
    new = prs.slides.add_slide(layout or slide.slide_layout)
    for sh in list(new.shapes):
        sh._element.getparent().remove(sh._element)
    for el in slide.shapes._spTree.iterchildren():
        if el.tag.endswith('}nvGrpSpPr') or el.tag.endswith('}grpSpPr'):
            continue
        new.shapes._spTree.append(copy.deepcopy(el))
    return new


refus = duplicate(src[7])
# Page de profil : les formes de la slide « Thanks! », sur une mise en page sans
# le bloc de crédits Slidesgo (la slide « Thanks! » elle-même est supprimée).
plain = next(l for l in prs.slide_layouts if l.name == 'CUSTOM_10_1')
profil = duplicate(src[14], plain)

# Annexe : une page par fonctionnalité, 4 à 6 captures chacune (fichiers dans captures/annexe).
ANNEX = [
    ('Accès et équipe', [
        ('a01-connexion', 'Connexion, comptes de démo en un clic'), ('a01-inscription', 'Création d’un espace'),
        ('a01-membres', 'Membres et rôles (admin)'), ('a01-organisation', 'Réglages de l’organisation')]),
    ('Offres et pipeline', [
        ('a02-offres', 'Liste des offres'), ('a02-nouvelle-offre', 'Nouvelle offre'),
        ('a02-pipeline', 'Onglet Pipeline'), ('a02-liste', 'Onglet Liste'),
        ('a02-equipe-evaluation', 'Onglet Équipe et évaluation'), ('a02-diffusion', 'Onglet Diffusion')]),
    ('Détail de l’offre et page carrière', [
        ('a03-details', 'Onglet Détails'), ('a03-modifier-offre', 'Modifier l’offre'),
        ('a03-offre-suspendue', 'Offre suspendue'), ('a03-page-carriere', 'Page carrière publique'),
        ('a03-offre-publique', 'Offre publique et formulaire')]),
    ('Candidats', [
        ('a04-candidats', 'Liste des candidats'), ('a04-recherche', 'Recherche sans accents'),
        ('a04-fiche-candidat', 'Fiche candidat'), ('a04-nouveau-candidat', 'Ajouter un candidat')]),
    ('Candidature', [
        ('a05-activite', 'Onglet Activité, vue recruteur'), ('a05-vue-manager', 'Onglet Activité, vue hiring manager'),
        ('a05-evaluations', 'Onglet Évaluations, vue recruteur'), ('a05-evaluations-manager', 'Onglet Évaluations, vue hiring manager')]),
    ('Entretiens et évaluations', [
        ('a06-entretiens', 'Entretiens, vue recruteur'), ('a06-entretiens-interviewer', 'Entretiens, vue interviewer'),
        ('a06-grille-interviewer', 'Grille d’évaluation à remplir'), ('a06-entretien-recruteur', 'Fiche d’entretien, vue recruteur')]),
    ('Copilot IA (réponses simulées)', [
        ('a07-parametres-copilot', 'Paramètres du Copilot'), ('a07-reperes-pipeline', 'Repères « À clarifier » dans le pipeline'),
        ('a07-analyse', 'Onglet Copilot IA : lecture du dossier'), ('a07-refus', 'Brouillon de refus'),
        ('a07-guide', 'Guide d’entretien')]),
    ('Proposition d’embauche et clôture', [
        ('a08-proposition', 'Onglet Proposition : envoyée'), ('a08-validation', 'Proposition à valider (admin)'),
        ('a08-proposition-acceptee', 'Proposition acceptée'), ('a08-cloture', 'Clôture : une décision par candidature'),
        ('a08-offre-cloturee', 'Offre clôturée')]),
    ('Pilotage', [
        ('a09-vue-ensemble', 'Vue d’ensemble'), ('a09-analytics', 'Analytics'), ('a09-notifications', 'Notifications'),
        ('a09-automatisations', 'Automatisations'), ('a09-modeles-email', 'Modèles d’email')]),
    ('Données personnelles et audit', [
        ('a10-donnees-personnelles', 'Onglet Vue d’ensemble'), ('a10-taches', 'Onglet Échéances'),
        ('a10-demandes', 'Onglet Demandes de droits'), ('a10-archive', 'Onglet Archives'),
        ('a10-conservation', 'Onglet Conservation'), ('a10-journal-audit', 'Journal d’audit')]),
    ('Intégrations et guide de test', [
        ('a11-integrations-admin', 'Slack et agendas simulés, vue admin'), ('a11-integrations-interviewer', 'Agenda Microsoft 365 à reconnecter'),
        ('a11-integrations-recruteur', 'Agenda Google connecté'), ('a11-tests', 'Tests et fonctionnalités (admin)'),
        ('a11-tests-pages', 'Inventaire des pages')]),
]
title_only = next(l for l in prs.slide_layouts if l.name == 'TITLE_ONLY_1_1_1')
annex_slides = [prs.slides.add_slide(title_only) for _ in ANNEX]
# Ordre final : couverture, sommaire, point de départ, rôles, parcours, Copilot,
# refus, méthode, itérations, état du projet, profil.
order = [src[0], src[2], src[5], src[8], src[11], src[3], refus, src[6], src[7], src[9], src[4], *annex_slides, profil]
sld_id_lst = prs.slides._sldIdLst
by_rid = {}
for sld_id in list(sld_id_lst):
    by_rid[sld_id.rId] = sld_id
    sld_id_lst.remove(sld_id)
part_to_rid = {prs.part.related_part(rid): rid for rid in by_rid}
for s in order:
    sld_id_lst.append(by_rid[part_to_rid[s.part]])
for rid, sld_id in by_rid.items():
    if sld_id.getparent() is None:
        prs.part.drop_rel(rid)
S = order
# Les sections du template pointent vers des slides supprimées : on les retire.
for sect in prs.part._element.xpath('.//*[local-name()="sectionLst"]'):
    ext = sect.getparent()
    ext.getparent().remove(ext)


# ---------- helpers texte ----------
def shape(slide, shape_id):
    for sh in slide.shapes:
        if sh.shape_id == shape_id:
            return sh
    raise KeyError(shape_id)


def remove(slide, *ids):
    for i in ids:
        el = shape(slide, i)._element
        el.getparent().remove(el)


def set_text(sh, paras, size=None, bold=None, color=None, space_after=None, align=None):
    """Remplace le texte en gardant le style du premier paragraphe et du premier run.

    paras : liste de paragraphes ; un paragraphe est une chaîne ou une liste de
    (texte, gras) pour mélanger des runs.
    """
    tf = sh.text_frame
    p0 = tf.paragraphs[0]._p
    ppr = p0.find('a:pPr', NS)
    r0 = p0.find('a:r', NS)
    rpr = r0.find('a:rPr', NS) if r0 is not None else None
    end = p0.find('a:endParaRPr', NS)
    txBody = tf._txBody
    for p in txBody.findall('a:p', NS):
        txBody.remove(p)
    for para in paras:
        runs = [(para, None)] if isinstance(para, str) else para
        p = etree.SubElement(txBody, f'{{{NS["a"]}}}p')
        if ppr is not None:
            p.append(copy.deepcopy(ppr))
        for text, b in runs:
            r = etree.SubElement(p, f'{{{NS["a"]}}}r')
            if rpr is not None:
                r.append(copy.deepcopy(rpr))
            else:
                etree.SubElement(r, f'{{{NS["a"]}}}rPr', lang='fr-FR')
            etree.SubElement(r, f'{{{NS["a"]}}}t').text = text
            if b is not None:
                r.find('a:rPr', NS).set('b', '1' if b else '0')
        if end is not None:
            p.append(copy.deepcopy(end))
    for p in tf.paragraphs:
        if align is not None:
            p.alignment = align
        p.space_before = Pt(0)
        if space_after is not None:
            p.space_after = Pt(space_after)
        for r in p.runs:
            r.font.language_id = None
            r._r.get_or_add_rPr().set('lang', 'fr-FR')
            if size:
                r.font.size = Pt(size)
            if bold is not None and r._r.find('a:rPr', NS).get('b') is None:
                r.font.bold = bold
            if color is not None:
                r.font.color.rgb = color


def move(sh, x, y, w, h):
    sh.left, sh.top, sh.width, sh.height = Inches(x), Inches(y), Inches(w), Inches(h)


def textbox(slide, x, y, w, h, paras, size=10, color=MUTED, italic=False, font='Albert Sans', name=None):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    for i, para in enumerate(paras):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        runs = [(para, False)] if isinstance(para, str) else para
        for text, b in runs:
            r = p.add_run()
            r.text = text
            r.font.size, r.font.name, r.font.italic, r.font.bold = Pt(size), font, italic, b
            r.font.color.rgb = color
            r._r.get_or_add_rPr().set('lang', 'fr-FR')
        p.space_after = Pt(4)
    if name:
        tb.name = name
    return tb


def picture(slide, path, x, y, w=None, h=None, alt='', name=None, outline=True):
    pic = slide.shapes.add_picture(str(path), Inches(x), Inches(y),
                                   Inches(w) if w else None, Inches(h) if h else None)
    pic._element.nvPicPr.cNvPr.set('descr', alt)
    if name:
        pic.name = name
    if outline:
        pic.line.color.rgb = RGBColor(0x4B, 0x4F, 0x9E)
        pic.line.width = Pt(0.75)
    return pic


def svg_logo(slide, png, svg, x, y, h, alt):
    """Logo SVG d'origine, avec le PNG comme rendu de secours (PowerPoint 2016+ affiche le SVG)."""
    pic = picture(slide, png, x, y, h=h, alt=alt, name='Logo TalentFlow', outline=False)
    part = Part(PackURI('/ppt/media/talentflow-logo-white.svg'), 'image/svg+xml', prs.part.package, svg.read_bytes())
    rid = slide.part.relate_to(part, RT.IMAGE)
    blip = pic._element.find('.//a:blip', NS)
    ext_lst = etree.SubElement(blip, f'{{{NS["a"]}}}extLst')
    ext = etree.SubElement(ext_lst, f'{{{NS["a"]}}}ext', uri='{96DAC541-7B7A-43D3-8B79-37D633B846F1}')
    svg_blip = etree.SubElement(ext, '{http://schemas.microsoft.com/office/drawing/2016/SVG/main}svgBlip')
    svg_blip.set(f'{{{NS["r"]}}}embed', rid)
    return pic


def footer(slide, shape_id, text='TalentFlow · étude de cas'):
    sh = shape(slide, shape_id)
    set_text(sh, [text])
    sh.width = Inches(2.3)
    line = None
    for cand in slide.shapes:
        if cand.shape_type == 9 and abs(cand.top - sh.top - Inches(0.22)) < Inches(0.05):
            line = cand
    if line is not None:
        line.left = Inches(2.55)
        line.width = Inches(10 - 2.55 + 0.6)


# ---------- 1. Couverture ----------
s = S[0]
svg_logo(s, ASSETS / 'talentflow-logo-horizontal-white.png', ASSETS / 'talentflow-logo-horizontal-white.svg',
         0.78, 0.5, 0.36, 'Logo TalentFlow')
t = shape(s, 128)
set_text(t, ['Une IA de recrutement qui n’a pas le droit de noter les candidats'], size=26)
move(t, 0.78, 1.15, 4.6, 2.0)
sub = shape(s, 127)
set_text(sub, ['Projet personnel · 4 jours', 'Conçu et développé avec Claude Code'], size=13, align=1)
move(sub, 0.78, 3.35, 4.4, 0.7)
footer(s, 129)
picture(s, CAP / '01-pipeline.png', 5.3, 0.62, w=4.1,
        alt='Pipeline Kanban de l’offre Développeur·se Full-stack dans TalentFlow, vu par le recruteur, avec la barre du Copilot IA et les colonnes Nouvelles candidatures, Présélection, Entretien RH et Entretien manager.')
textbox(s, 5.3, 3.45, 4.1, 0.5, ['Le pipeline de l’offre « Développeur·se Full-stack », vu par le recruteur. Prototype, données fictives.'], size=9)

# ---------- 2. Sommaire ----------
s = S[1]
set_text(shape(s, 144), ['Sommaire'])
for sid, txt in zip([149, 150, 151, 152], ['Le point de départ', 'Rôles et parcours', 'Le Copilot et ses limites', 'Méthode, suite et annexe']):
    set_text(shape(s, sid), [txt])

# ---------- 3. Le point de départ ----------
s = S[2]
set_text(shape(s, 172), ['Le point de départ'])
body = shape(s, 173)
set_text(body, [
    'Dans une PME, un recrutement se perd vite entre les mails, un tableur, l’agenda et les avis des managers.',
    'J’ai imaginé un ATS pour les entreprises de 50 à 500 salariés, où tout le monde travaille sur le même dossier.',
    [('Je suis parti de ma compréhension du sujet, de ma vision produit et d’une recherche documentaire. ', False),
     ('Ce sont donc des hypothèses.', True)],
], size=13, space_after=9)
move(body, 3.48, 2.0, 5.7, 2.9)

# ---------- 4. Quatre rôles ----------
s = S[3]
set_text(shape(s, 198), ['Quatre rôles, quatre niveaux d’accès'])
remove(s, 205, 206, 207, 210)
roles = [
    (203, 199, 'Admin', 'Gère l’espace, les membres et les données personnelles.'),
    (204, 200, 'Recruteur', 'Pilote les offres et les candidatures.'),
    (208, 201, 'Hiring manager', 'Voit ses offres et celles de son équipe, sans l’email ni le téléphone des candidats.'),
    (209, 202, 'Interviewer', 'Voit ses entretiens. Les avis des autres s’affichent une fois le sien envoyé.'),
]
for i, (hid, bid, head, txt) in enumerate(roles):
    y = 1.35 + i * 0.95
    h, b = shape(s, hid), shape(s, bid)
    set_text(h, [head], size=13)
    move(h, 0.79, y, 3.6, 0.3)
    h.text_frame.vertical_anchor = 1
    set_text(b, [txt], size=11)
    move(b, 0.79, y + 0.3, 3.6, 0.55)
    b.text_frame.vertical_anchor = 1
picture(s, CAP / '02-vue-manager.png', 4.75, 1.35, w=4.45,
        alt='La même offre vue par Julie Moreau, hiring manager : menu réduit à ses pages et mention « Vue en lecture seule : l’équipe recrutement fait avancer les candidatures ».')
textbox(s, 4.75, 4.2, 4.45, 0.5, ['La même offre vue par Julie, hiring manager : menu réduit et pipeline en lecture seule.'], size=9)

# ---------- 5. Le parcours ----------
s = S[4]
set_text(shape(s, 233), ['Le parcours, de l’offre à la clôture'])
steps = [
    (243, 242, '01 Créer', 'L’offre, sa grille d’évaluation et son équipe.'),
    (245, 244, '02 Publier', 'La page carrière reçoit les candidatures.'),
    (248, 247, '03 Trier', 'Les candidatures avancent dans le pipeline.'),
    (251, 250, '04 Évaluer', 'Entretiens planifiés, une grille par personne.'),
    (254, 253, '05 Proposer', 'La proposition d’embauche est validée, puis envoyée.'),
    (257, 256, '06 Clôturer', 'Chaque candidature restante demande une décision.'),
]
for hid, bid, head, txt in steps:
    hs = shape(s, hid)
    set_text(hs, [head], size=14)
    if hid in (245, 251, 257):  # étapes du bas, alignées à droite contre leur trait
        hs.left = hs.left + hs.width - Inches(1.5)
    hs.width = Inches(1.5)
    b = shape(s, bid)
    set_text(b, [txt], size=10)
    b.width, b.height = Inches(1.62), Inches(0.75)

# ---------- 6. Le Copilot ----------
s = S[5]
set_text(shape(s, 158), ['Le Copilot relit, il ne note pas'])
ph = shape(s, 157)
ph._element.getparent().remove(ph._element)
picture(s, CAP / '06-analyse-julien.png', 0.79, 1.45, h=3.5,
        alt='Analyse du dossier de Julien Mercier par le Copilot : chaque critère du poste avec son statut, une citation du CV avec sa page, et le critère Tests automatisés marqué « Non trouvé dans les documents analysés ».')
body = shape(s, 159)
set_text(body, [
    'Il relit un dossier au regard des critères du poste, prépare un guide d’entretien et rédige un brouillon de refus.',
    [('Il ne donne aucun score et ne déplace aucune candidature.', True)],
    'Chaque élément relevé cite le passage du CV. Si une compétence n’apparaît pas, il écrit « non trouvé », jamais « absent ».',
], size=12, space_after=8)
move(body, 5.25, 1.45, 3.95, 2.6)
textbox(s, 5.25, 4.25, 3.95, 0.6, ['Analyse du dossier de Julien Mercier. Les réponses de l’IA sont simulées dans ce prototype.'], size=9)

# ---------- 7. Le refus ----------
s = S[6]
set_text(shape(s, 187), ['Le refus reste une décision humaine'])
remove(s, 192, 193)
blocks = [
    (188, 190, 'Le recruteur décide', 'Il refuse la candidature dans le pipeline et choisit le motif.'),
    (189, 191, 'Le Copilot rédige', 'Il propose un brouillon à partir de ce motif. Le recruteur relit, approuve, puis envoie.'),
]
for i, (hid, bid, head, txt) in enumerate(blocks):
    h, b = shape(s, hid), shape(s, bid)
    set_text(h, [head], size=14)
    move(h, 0.79, 1.45 + i * 1.5, 4.2, 0.4)
    set_text(b, [txt], size=12)
    move(b, 0.79, 1.9 + i * 1.5, 4.2, 0.9)
picture(s, CAP / '07-refus-rayan.png', 5.55, 1.3, h=3.75,
        alt='Brouillon de message de refus pour Rayan Michel : motif confirmé par le recruteur, objet et message modifiables, case de relecture et bouton Approuver le message.')
textbox(s, 0.79, 4.45, 4.2, 0.5, ['Brouillon de refus de Rayan Michel : le motif est confirmé par Karim, recruteur, avant toute rédaction.'], size=9)

# ---------- 8. Méthode ----------
s = S[7]
t = shape(s, 180)
set_text(t, ['Ma façon de travailler avec Claude Code'], size=22)
move(t, 0.79, 3.6, 3.6, 1.4)
for hid, bid, y, head, txt in [
    (182, 178, 0.7, 'Le cadrage',
     'J’ai apporté l’idée, les personas, les pages et les droits d’accès. L’IA a challengé mes specs, fait la recherche documentaire et rédigé les user stories qui ont guidé le développement. J’ai essayé plusieurs kits de marque avant d’en retenir un.'),
    (179, 181, 2.85, 'Les itérations',
     'J’ai testé les fonctionnalités une par une et relancé une itération dès qu’il manquait quelque chose. J’ai surtout passé du temps sur le Copilot, sur les retours que chaque membre de l’équipe écrit après un entretien, et sur les connexions à Slack et Microsoft 365.'),
]:
    h, b = shape(s, hid), shape(s, bid)
    set_text(h, [head], size=14)
    move(h, 4.9, y, 4.3, 0.4)
    set_text(b, [txt], size=11)
    move(b, 4.9, y + 0.42, 4.3, 1.55)

# ---------- 9. Itérations ----------
s = S[8]
set_text(shape(s, 187), ['Deux itérations'])
remove(s, 192, 193)
its = [
    (188, 190, 'Réserver la page de tests à l’admin', [
        [('Testé : ', True), ('la nouvelle page « Tests et fonctionnalités ».', False)],
        [('Manquait : ', True), ('tous les rôles la voyaient.', False)],
        [('Demandé : ', True), ('« la page tests doit être visible qu’à l’admin ».', False)],
        [('Changé : ', True), ('une permission dédiée, le menu masqué pour les autres rôles et un message de refus.', False)],
        [('Source : ', True), ('commit 14ea30f.', False)],
    ]),
    (189, 191, 'Une seule source de critères', [
        [('Constat : ', True), ('ma spec Copilot avait ses propres critères et motifs de refus, en doublon des grilles d’entretien.', False)],
        [('Demandé : ', True), ('que l’IA me repose les questions de cadrage du Copilot.', False)],
        [('Décidé : ', True), ('une seule source.', False)],
        [('Changé : ', True), ('la grille de l’offre sert à l’analyse du dossier, aux guides d’entretien et aux motifs de refus.', False)],
        [('Source : ', True), ('commit 9e1c32e.', False)],
    ]),
]
for i, (hid, bid, head, paras) in enumerate(its):
    x = 0.79 + i * 4.3
    h, b = shape(s, hid), shape(s, bid)
    set_text(h, [head], size=14)
    move(h, x, 1.4, 3.95, 0.6)
    set_text(b, paras, size=11, space_after=5)
    move(b, x, 2.05, 3.95, 2.9)

# ---------- 10. Où en est le projet ----------
s = S[9]
t = shape(s, 215)
set_text(t, ['35'])
move(t, 0.78, 0.5, 2.2, 1.1)
sub = shape(s, 216)
set_text(sub, ['fonctionnalités dans le prototype, chacune avec son guide de test'], size=13, align=1)
move(sub, 0.78, 1.6, 3.4, 0.7)
footer(s, 217)
textbox(s, 4.75, 0.7, 4.45, 3.9, [
    [('Ce qui est simulé', True)],
    'Pour rester sans budget, les réponses de l’IA sont simulées. Les agendas et Slack passent par un fournisseur simulé, qui permet de rejouer des pannes, comme un canal Slack supprimé. Les données sont fictives.',
    '',
    [('La suite', True)],
    'Mettre le prototype en ligne, brancher un vrai modèle et confronter mes hypothèses à des recruteurs.',
], size=12, color=RGBColor(0xFF, 0xFF, 0xFF), name='Où en est le projet')
link = textbox(s, 0.78, 3.0, 3.6, 0.6, [[('Code source', True)], 'github.com/ghass0u/TalentFlow'], size=12,
               color=ACCENT, name='Lien vers le dépôt GitHub')
link.text_frame.paragraphs[1].runs[0].hyperlink.address = 'https://github.com/ghass0u/TalentFlow'

# ---------- 11. Annexe ----------
s = S[10]
set_text(shape(s, 165), ['05'])
t = shape(s, 164)
set_text(t, ['Annexe : les écrans'])
footer(s, 166)
textbox(s, 0.78, 1.55, 4.2, 0.8, ['Toutes les pages du prototype, regroupées par fonctionnalité. Captures réelles, données fictives.'],
        size=12, color=RGBColor(0xFF, 0xFF, 0xFF))

ANNEX_DIR = CAP / 'annexe' / 'diapo'
TW, TH, GX, GY = 2.7, 2.7 * 900 / 1440, 0.17, 0.42
for k, ((group, items), s) in enumerate(zip(ANNEX, annex_slides)):
    title = s.shapes.title
    set_text(title, [f'Annexe {k + 1} · {group}'], size=20)
    rows = [items[:3], items[3:]] if len(items) > 4 else [items[:2], items[2:]]
    for r, row in enumerate(rows):
        x0 = 0.78 + (8.44 - (len(row) * TW + (len(row) - 1) * GX)) / 2
        y = 1.25 + r * (TH + GY)
        for c, (name, caption) in enumerate(row):
            x = x0 + c * (TW + GX)
            picture(s, ANNEX_DIR / f'{name}.png', x, y, w=TW, alt=f'{group} : {caption}. Capture du prototype TalentFlow, données fictives.')
            textbox(s, x, y + TH + 0.05, TW, 0.3, [caption], size=9)

# ---------- 12. Profil ----------
s = S[-1]
remove(s, 303, 307, 311, 312)
t = shape(s, 301)
set_text(t, ['Ghassen Mechergui'], size=30)
move(t, 0.78, 1.2, 4.6, 0.9)
sub = shape(s, 302)
set_text(sub, ['Product Manager · Lyon', 'ghassen.mechergui@etik.com', 'linkedin.com/in/ghassen-mechergui'], size=13, space_after=6)
move(sub, 0.78, 2.2, 4.6, 1.3)
footer(s, 313)
photo = picture(s, ASSETS / 'photo.jpg', 6.0, 1.0, w=2.9, h=2.9, alt='Photo de Ghassen Mechergui', outline=False)
photo.auto_shape_type = MSO_SHAPE.OVAL
credit = textbox(s, 4.7, 4.3, 4.5, 0.5, [
    'Modèle de présentation créé par Slidesgo (slidesgo.com),',
    'avec des icônes de Flaticon et des images de Freepik.'],
    size=9, name='Crédit du template')
for para in credit.text_frame.paragraphs:
    para.alignment = PP_ALIGN.RIGHT
    para.space_after = Pt(0)

# ---------- nettoyage ----------
for s in S:
    if s.has_notes_slide:
        s.notes_slide.notes_text_frame.text = ''
prs.core_properties.title = 'TalentFlow · étude de cas'
prs.core_properties.author = 'Ghassen Mechergui'
prs.core_properties.language = 'fr-FR'
prs.save(OUT)
print('ok', OUT, len(prs.slides._sldIdLst), 'slides')
