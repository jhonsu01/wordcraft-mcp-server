# Changelog

## [1.0.5] - 2026-12-05
### Fixed
- `run_wordcraft_commands`: a save, export or print command aimed at a file that already exists is refused unless `overwrite: true` (files written earlier in the same job can still be saved again). Folders are refused as command inputs. The other tools already checked their own targets.
### Verified
- WordCraft 0.20.1 on Windows 11 and Debian 12 (Docker): 35/35 end-to-end checks each; 18 unit tests.

## [1.0.4] - 2026-12-05
### Fixed
- `WORDCRAFT_DIR` naming a folder called like the app (e.g. `D:\Tools\WordCraft`) was taken for the macOS executable and
  the folder above it was searched, so `wordcraft-cli` was not found. Now that only happens when the folder does not
  hold the CLI.
### Added
- WordCraft is also found in `C:\Program Files\ArtCraft\WordCraft`, where the ArtCraft Launcher installs the Craft apps.
### Verified
- Windows 11: unit tests (new install-detection tests fail on 1.0.3) and every end-to-end check pass.

## [1.0.3] - 2026-12-04
### Fixed
- `create_document` / `edit_document`: with both a `footer` and `page_numbers: "bottom"` (or a `header` and
  `page_numbers: "top"`), the page number was lost, because inserting the text replaced the area. The text now comes
  first and the page number follows as its own centred paragraph.
- A `page_break` gets a plain paragraph of its own. It used to go into the paragraph of the next block, often a heading
  (keep with next), and WordCraft laid the reopened docx out with a blank page after it (2 pages when created, 3 when
  opened again).
### Verified
- WordCraft 0.20.1 on Windows 11 and Debian 12 (Docker): 32/32 end-to-end checks each (new: footer text with page
  numbers, header text with page numbers, the same page count after reopening; the last two fail on 1.0.2).

## [1.0.2] - 2026-12-04
### Fixed
- Works with WordCraft 0.20, whose engine refuses to start without `--automation-read-root` and
  `--automation-write-root` (every tool failed with "WordCraft engine exited (code 1)"). Each job now gives its own
  temporary folder as both roots: the files a tool reads are copied in, the files it writes are written there and moved
  to the requested path when the command succeeds, so the engine only ever touches that folder. Results show the paths
  as you gave them. The roots exist since WordCraft 0.6.1, so older versions keep working.
- `live=true`: WordCraft 0.20 turned agent control of the open app off for now (storytold/wordcraft#3695). The tools
  now say so and point to the headless way, instead of a bare "engine exited" error. WordCraft 0.19 and earlier still
  work live.
### Verified
- WordCraft 0.20.1 on Windows 11 and Debian 12 (Docker): 29/29 end-to-end checks each, plus the live check.

## [1.0.1] - 2026-10-14
### Fixed
- `create_document` / `edit_document`: a block's `align` no longer carries over to the blocks after it (a centred
  paragraph used to centre every heading, list and paragraph that followed).
- A table `caption` no longer leaves an empty paragraph between the table and the next block.
- Footnotes: the mark now stays at the end of the block it follows (it used to move to the start of the next
  paragraph), a footnote right after a table goes in its last cell, and the text after a footnote no longer takes
  the mark's small character style.
### Added
- `get_document_info` (`include_structure`) reports each paragraph's alignment and footnote marks.
### Verified
- Windows 11 and Debian 12 (Docker): 29/29 end-to-end checks each (new: alignment, caption placement, footnote
  placement; all three fail on 1.0.0); a two-page report with a table of contents checked page by page.

## [1.0.0] - 2026-10-13
### Added
- First release: 11 tools over WordCraft's headless engine (`wordcraft-cli mcp`) for Windows, macOS and Linux:
  `create_document`, `edit_document`, `mail_merge`, `convert_document`, `get_document_info`, `extract_text`,
  `render_pages`, `list_wordcraft_catalog`, `run_wordcraft_commands`, `open_in_wordcraft` and `get_wordcraft_status`.
- Documents built from blocks: headings, styled and formatted paragraphs, bullet and numbered lists, tables with
  captions, images with captions, page breaks, a table of contents and footnotes; page size, margins, headers, footers,
  page numbers and properties.
- Editing: find / replace (match case, whole word, wildcards), comments, tracked changes, accept / reject all
  revisions, appended content and removal of personal information, always saved as a new copy.
- Mail merge from CSV, TSV, XLSX or ODS with a template or a body using `{{Field}}` placeholders (unknown columns are
  reported).
- Output to DOCX (optionally with a password), PDF, ODT, RTF, HTML, Markdown, LaTeX, TXT, WordCraft JSON and PNG pages,
  with optional Print Markup; `files_markdown` links to every output.
- Packages: `wordcraft-mcp-server.mcpb` (Claude Desktop, Sunsam Code) and `wordcraft-mcp-server-<version>-codex.zip`
  (Codex and DeepSeek Harness, also published in the Craft Bridges marketplace).
### Verified
- WordCraft 0.6.1 on Windows 11 (26 end-to-end checks plus 2 driving the live app) and on Debian 12 in Docker,
  headless (26/26); the `.mcpb` tested unpacked. macOS is supported by the path logic but not yet tested on a Mac.
