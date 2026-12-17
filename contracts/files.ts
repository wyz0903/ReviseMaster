export const editable = (f: string) =>
  /\.(tex|ltx|bib|sty|cls|bst|txt|md|csv|tikz|pgf|cfg|clo|dtx|bbx|cbx|def|ins|blx|ist|lua|toml|json|xml|dat|latexmkrc)$/i.test(
    f,
  ) || /(^|\/)latexmkrc$/.test(f);
export const tex = (f: string) => /\.(tex|ltx)$/i.test(f);
export const asset = (f: string) =>
  /\.(png|jpe?g|webp|gif|pdf|eps|svg|tiff?)$/i.test(f);
export const inputs = (f: string) =>
  /\.(tex|ltx|bib|sty|cls|bst|csv|tikz|pgf|clo|bbx|cbx|def|ist|dat|otf|ttf|woff2?)$/i.test(
    f,
  ) || asset(f);
