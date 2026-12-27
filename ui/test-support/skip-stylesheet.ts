// A drawn formula links KaTeX's stylesheet, which happy-dom would fetch: let the
// link load as if it had. The settings are the file's own DOM window's.
export function skipStylesheetFetch() {
  const settings = (
    window as unknown as {
      happyDOM: {
        settings: {
          disableCSSFileLoading: boolean;
          handleDisabledFileLoadingAsSuccess: boolean;
        };
      };
    }
  ).happyDOM.settings;
  settings.disableCSSFileLoading = true;
  settings.handleDisabledFileLoadingAsSuccess = true;
}
