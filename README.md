# Inoreader TTS Helper

Extension Chrome (Manifest V3) pour Inoreader.
*Chrome extension (Manifest V3) for Inoreader — English summary at the bottom.*

## Ce qu'elle fait

| Action | Bouton | Raccourci par défaut |
|---|---|---|
| Charge le contenu complet, ajoute l'article à la file TTS d'Inoreader (« Add to playlist with text-to-speech »), retire « À lire plus tard », passe à l'article suivant | `+ File TTS` | `Alt+Shift+Q` (Mac : `Option+Shift+Q`) |
| Charge le contenu complet, lance la lecture TTS d'Inoreader, retire « À lire plus tard » | `▶ Écouter` | `Alt+Shift+L` |
| Lit le résumé IA avec une voix de Chrome, sans le nom du prompt (rappuyer pour arrêter) | `▶ Résumé` | `Alt+Shift+S` |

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
- `Alt+Shift+L`: load full content and listen now with Inoreader's TTS, remove from "Read later".
- `Alt+Shift+S`: read the AI summary aloud with a Chrome voice (press again to stop).

Install: `chrome://extensions` → Developer mode → Load unpacked → select the `extension` folder.
