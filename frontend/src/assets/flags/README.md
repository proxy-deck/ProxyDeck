# Bundled flag emoji fonts

Windows' emoji font (Segoe UI Emoji) has no glyphs for country flag sequences
(regional indicators `U+1F1E6`–`U+1F1FF`), so Chromium/WebView2 renders them as
two-letter codes such as `AE`. These flags-only woff2 subsets are bundled and
declared in `src/index.css` with a `unicode-range`, so each only applies to flag
sequences and never overrides other characters. Users pick one in Settings →
外观与主题 → 节点旗帜字体 (`flagFont` setting).

Selecting `system` ("跟随系统") uses the OS native emoji font without loading
any bundled subset. `system` is the default on macOS (where these subsets are
optional), while `twemoji` is the default on Windows and other platforms.

| id | file | family | source | license |
| --- | --- | --- | --- | --- |
| `twemoji` | `twemoji.woff2` (78 KB) | `PD Flags Twemoji` | Twemoji Country Flags subset of Twemoji Mozilla, from `country-flag-emoji-polyfill@0.1.10` | Artwork CC-BY 4.0 (`LICENSE-Twemoji-CC-BY-4.0.txt`); polyfill code MIT (`LICENSE-CountryFlagEmojiPolyfill-MIT.md`) |
| `noto` | `noto.woff2` (703 KB) | `PD Flags Noto` | Noto Color Emoji flags-only COLRv1 subset, from `@infolektuell/noto-color-emoji@0.2.0` (`files/0.woff2`) | SIL OFL 1.1 (`LICENSE-NotoColorEmoji-OFL.txt`), © 2022 Google LLC |
| `openmoji` | `openmoji.woff2` (55 KB) | `PD Flags OpenMoji` | OpenMoji 17.0.0 Color COLRv0 font, subset to flag codepoints with `pyftsubset` | CC BY-SA 4.0 (`LICENSE-OpenMoji-CC-BY-SA-4.0.txt`), © HfG Schwäbisch Gmünd |

To regenerate the OpenMoji subset:

```sh
python -m fontTools.subset OpenMoji-color-glyf_colr_0.woff2 \
  --unicodes="U+1F1E6-1F1FF,U+1F3F4" --flavor=woff2 --notdef-outline --name-IDs='*' \
  --output-file=openmoji.woff2
```
