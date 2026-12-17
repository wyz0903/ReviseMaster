export type Engine = "pdflatex" | "xelatex" | "lualatex";
export type Location = { file: string; line: number; quote: string };
export type Anchor = {
  file?: string;
  line?: number;
  quote: string;
  page?: number;
  x?: number;
  y?: number;
  candidates?: Location[];
  [key: string]: unknown;
};
export type Diagnostic = {
  type: "error" | "warning";
  message: string;
  file?: string;
  line?: number;
};
export type Ref = Location & { key: string; title: string; doi: string };
export type Index = {
  entries: string[];
  outline: (Location & { level: number })[];
  refs: Ref[];
  labels: Location[];
  missing: string[];
  unused: string[];
  duplicates: string[];
  textFiles: string[];
  macros: Location[];
};
export type Call = (action: string, data?: any) => Promise<any>;
export type Workspace = {
  id: string;
  root: string;
  name: string;
  files: string[];
  index: Index;
  entry: string;
  engine: Engine;
  strictWarnings: boolean;
  bibliography: string;
  trusted: boolean;
  auto: boolean;
  rc: string[];
  trustRc: boolean;
  shellEscape: boolean;
  stale: boolean;
  compiling: boolean;
  buildId?: string;
  diagnostics: Diagnostic[];
  log: string;
  trial?: boolean;
  rev: number;
  page: number;
  agentAllowed: boolean;
};
export type UpdateAsset = {
  name: string;
  downloadUrl: string;
  size: number;
  contentType?: string;
};
export type UpdateCheckResult = {
  tool: "ReviseMaster";
  repo: "wyz0903/ReviseMaster";
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  publishedAt: string | null;
  notes: string;
  assets: UpdateAsset[];
  error?: string;
};
export type UpdateDownloadResult = {
  filePath: string;
  fileName: string;
  size: number;
  sha256: string;
  verified: boolean;
};
export type State = {
  project: Workspace | null;
  recent: string[];
  agent: {
    client?: string;
    sessionId?: string;
    waiting: boolean;
    lastSeen?: number;
    pending: number;
    version: number;
  };
  script: string;
  pm: string;
  version?: string;
  busy?: string;
};
export type Response = { ok: boolean; value?: any; error?: string };
export type Native = (op: string, params?: any) => Promise<any>;
