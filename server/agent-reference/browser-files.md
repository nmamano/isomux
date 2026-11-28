# Browser files

Part of the `browser` page: files between the server and a tab.

`upload` needs one file-input `selector` and an absolute server `path`. It accepts one regular non-sensitive file up to 100 MiB, replaces that input's file selection, and does not submit a form. An upload can take up to 90 s for 100 MiB, and the tab's next action waits for it. Inspect after upload because selection can start a site upload. The result adds `uploaded:{name,mimeType,size}`.

`download` saves the file the tab shows (a PDF too), or optional `url` (relative to the page; http, https, blob or data), to a new absolute server `path` in an existing folder. The page fetches it with its cookies, up to 100 MiB. A `url` on another site fails without CORS: open it in the tab and download from there. A `goto` or `click` that opens a PDF can report that the debugger detached; the tab still shows the PDF, so call `download` next. The result adds `downloaded:{path,size,mimeType}`.
