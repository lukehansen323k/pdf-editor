# Paperweight

A PDF editor that runs entirely in your browser. Open a PDF, rearrange and rotate its pages, mark it up, then download or print it.

**Live app:** https://lukehansen323k.github.io/pdf-editor/

Files never leave your device. There is no server; everything happens in the page.

## What it does

- **Open and combine.** Open a PDF, or drop several onto the page. *Add file* appends more PDFs (or PNG/JPG images as pages) to the end.
- **View.** Continuous scrolling, zoom (buttons, `Ctrl` + scroll, or pinch on a trackpad), fit to width or to the whole page.
- **Arrange.** Drag thumbnails to reorder pages. *Arrange* lays every page out in a grid for bigger reshuffles. `Ctrl`/`⌘`-click or `Shift`-click to pick several pages at once.
- **Page tools.** Rotate left or right, duplicate, insert a blank page, delete, or download just the selected pages.
- **Mark up.** Text (sans, serif or mono, any size and color), pen, highlighter, box, ellipse, arrow, white cover-up, and pictures or signature images. Everything can be selected, moved, resized, recolored and deleted afterwards.
- **Undo and redo** for everything, page changes included.
- **Print** with the Print button or `Ctrl+P` / `⌘P`. Each page prints at its own size and orientation.
- **Download** the edited PDF with the Download button or `Ctrl+S` / `⌘S`.

The white cover-up hides what's underneath, but the original content is still in the file. Don't rely on it to remove private information.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+O` | Open a PDF |
| `Ctrl+P` | Print |
| `Ctrl+S` | Download |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `V` `T` `P` `H` | Select, Text, Pen, Highlight |
| `R` `O` `A` `W` `I` | Box, Ellipse, Arrow, White cover, Insert image |
| `[` / `]` | Rotate the page left / right |
| `Delete` | Delete the selected markup (or selected pages, when the page list has focus) |
| Arrow keys | Nudge the selected markup (hold `Shift` for bigger steps) |
| `Ctrl` + `=` / `-` / `0` | Zoom in / out / fit width |
| `Esc` | Finish typing, deselect, or go back to the Select tool |

On a Mac, use `⌘` in place of `Ctrl`.

## How it works

- [pdf.js](https://mozilla.github.io/pdf.js/) (Apache 2.0) renders the pages.
- [pdf-lib](https://pdf-lib.js.org/) (MIT) writes the edited file. Original pages are copied over unchanged, so text stays selectable and sharp; markups are drawn on top as real PDF content.
- Password-protected PDFs can be opened with their password. Because their contents are encrypted, those pages are saved back out as high-resolution images.

Both libraries are vendored in `vendor/`, so the site has no build step and doesn't depend on a CDN. To run it locally, serve the folder with any static web server, for example `python3 -m http.server`, and open http://localhost:8000.
