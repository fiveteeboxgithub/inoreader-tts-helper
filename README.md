# Inoreader TTS Helper

Extension Chrome (Manifest V3) pour Inoreader.
*Chrome extension (Manifest V3) for Inoreader — English summary at the bottom.*

## Ce qu'elle fait

| Action | Bouton | Raccourci par défaut |
|---|---|---|
| Charge le contenu complet, ajoute l'article à la file TTS d'Inoreader (« Add to playlist with text-to-speech »), retire « À lire plus tard », passe à l'article suivant | `+ File TTS` | `Alt+Shift+Q` (Mac : `Option+Shift+Q`) |
| Pareil, mais traduit d'abord l'article en français avec le bouton « Traduire l'article » d'Inoreader s'il est dans une autre langue (rien n'est ajouté si la traduction échoue) | `+ File (FR)` | `Alt+Shift+T` |
| Charge le contenu complet, lance la lecture TTS d'Inoreader, retire « À lire plus tard » | `▶ Écouter` | `Alt+Shift+L` |
| Lit le résumé IA avec une voix de Chrome, sans le nom du prompt (rappuyer pour arrêter) | `▶ Résumé` | `Alt+Shift+S` |

- Sur les listes en cartes (pages « Enregistré », fil d'actualité, recherche), les boutons `+ File TTS`, `+ File (FR)` et `▶ Écouter` apparaissent au survol de chaque ligne. L'article s'ouvre, le contenu complet se charge, l'action s'exécute, puis la liste revient (sauf avec `▶ Écouter`).
- Inoreader réutilise l'audio créé la première fois pour un article : un article déjà ajouté avec son seul résumé garde cet audio court, même retiré puis rajouté.
- Pendant la lecture du résumé, une barre en bas de la page propose **⏮ phrase précédente**, **⏸/▶ pause / reprise** (la phrase reprend au début), **⏭ phrase suivante** et **■ arrêter**. Les trois premières sont aussi dans le popup, et en raccourcis à choisir dans `chrome://extensions/shortcuts` (aucune touche par défaut : Chrome en limite le nombre à 4).
- La lecture est **surlignée en jaune** dans le résumé. Le mode se choisit dans les options :
  - **mot par mot** (par défaut) : le mot prononcé est surligné, et sa phrase en plus clair. Il faut une voix qui indique à Chrome le mot prononcé, marquée « mot à mot » dans la liste des voix. Avec les autres voix, c'est la phrase qui est surlignée ;
  - **phrase par phrase**, **puce ou paragraphe**, ou **aucun**.
- Au survol, une phrase se souligne : un clic la lit, puis la suite (marche aussi en pause).
- Vitesse du résumé : boutons **−/+** du popup, ou options de l'extension. Elle est multipliée par la vitesse du lecteur audio d'Inoreader (0.75× à 2×), sauf si la case est décochée. Un changement s'applique dès la phrase suivante.
- Les raccourcis se changent dans `chrome://extensions/shortcuts`.
- Les réglages (article suivant, voix, langue, sélecteurs CSS…) sont dans les options de l'extension.

## Installation

1. Télécharger le dépôt (bouton **Code → Download ZIP**) et le décompresser.
2. Ouvrir `chrome://extensions`, activer le **Mode développeur**.
3. **Charger l'extension non empaquetée** → choisir le dossier `extension`.
4. Recharger l'onglet Inoreader.

## Si un bouton n'est pas trouvé

Popup de l'extension → **Diagnostic** → **Copier**.
Le texte liste les boutons de la page (libellés, classes), pas le texte des articles.

## Structure

| Dossier | Contenu |
|---|---|
| `extension/` | L'extension (à charger dans Chrome) |
| `tests/` | Fausses pages Inoreader et tests Playwright |
| `tools/` | Génération des icônes et des traductions (`_locales`) |

## Tests

```bash
npm install
npm test
```

Les tests chargent l'extension dans Chromium et l'utilisent sur deux fausses pages Inoreader (vue « article déplié » et vue « fenêtre »).
Si Playwright ne trouve pas son navigateur : `npx playwright install chromium`, ou `IRT_CHROMIUM="<chemin d'un autre Chromium>" npm test`.
Ils ne remplacent pas un essai sur le vrai Inoreader.

## Outils

```bash
python3 tools/gen_locales.py extension
```

```bash
python3 tools/gen_icons.py extension
```

---

## English

Adds buttons and keyboard shortcuts to Inoreader articles:

- `Alt+Shift+Q`: load full content, add to Inoreader's text-to-speech playlist, remove from "Read later", go to the next article.
- `Alt+Shift+T`: same as `Alt+Shift+Q`, but first translates the article into French with Inoreader's "Translate article" button when it is in another language.
- `Alt+Shift+L`: load full content and listen now with Inoreader's TTS, remove from "Read later".
- `Alt+Shift+S`: read the AI summary aloud with a Chrome voice (press again to stop). Speed: −/+ in the popup or in the options, multiplied by the speed of Inoreader's audio player. While reading, a bar at the bottom of the page offers previous sentence, pause / resume, next sentence and stop (also in the popup, and as shortcuts to assign in `chrome://extensions/shortcuts`). The reading is highlighted in the summary: word by word (with voices that send word events, marked "word by word" in the options; otherwise the sentence), sentence, bullet or none. Click a sentence to read from there.

Install: `chrome://extensions` → Developer mode → Load unpacked → select the `extension` folder.
