// Shared definition of the Permissions admin grid: which actions exist,
// what each action means in plain English, and which feature/action cells
// don't apply to a given feature (the "N/A matrix"). Both the Role
// Permissions tab and the User Overrides tab read from this module so
// that adding a feature only requires updating the matrix in one place.
//
// The server mirrors the N/A matrix in
// `artifacts/api-server/src/lib/permissionsMatrix.ts` to enforce the
// same rules on writes — keep them in sync.

export const ACTIONS = [
  "view",
  "add",
  "edit",
  "delete",
  "assign",
  "export",
  "approve",
  "manage",
] as const;

export type Action = (typeof ACTIONS)[number];

export const ACTION_DESCRIPTIONS: Record<Action, string> = {
  view: "See the feature and read its records.",
  add: "Create new records in this feature.",
  edit: "Change existing records.",
  delete: "Remove or archive records.",
  assign: "Hand a record off to a person, team, or client (e.g. assign a ticket, assign an asset).",
  export: "Download the data as a file (CSV/PDF).",
  approve: "Approve or reject something that was submitted for review (e.g. PTO requests).",
  manage: "Full administrative control of the feature, including its settings.",
};

// Feature key -> set of action names that don't apply to that feature.
// Cells listed here render as a non-interactive "X" in the grid, are
// skipped on save, and are rejected by the server PUT endpoints.
export const NA_MATRIX: Record<string, ReadonlyArray<Action>> = {
  admin:         ["add", "delete", "assign", "export", "approve"],
  permissions:   ["add", "delete", "assign", "export", "approve"],
  users:         ["assign", "approve"],
  announcements: ["assign", "approve"],
  sops:          ["assign", "approve"],
  clients:       ["approve"],
  billing:       ["assign", "approve"],
  reports:       ["add", "edit", "delete", "assign", "approve"],
  pto:           ["assign"],
  schedule:      ["approve", "export"],
  timeclock:     ["assign"],
  assets:        ["approve"],
  checklists:    ["assign", "approve", "export"],
  leaderboards:  ["add", "edit", "delete", "assign", "export", "approve", "manage"],
  tasks:         ["approve"],
  vault:         ["assign", "approve", "export"],
  tickets:       ["approve"],
};

export function isNaCell(featureKey: string, action: string): boolean {
  const list = NA_MATRIX[featureKey];
  if (!list) return false;
  return (list as readonly string[]).includes(action);
}

export function naReason(featureKey: string, action: string): string {
  return `${actionLabel(action)} doesn't apply to ${featureLabel(featureKey)}.`;
}

function actionLabel(a: string): string {
  return a.charAt(0).toUpperCase() + a.slice(1);
}

function featureLabel(key: string): string {
  // Best-effort title-case of the feature key for the tooltip; the grid
  // also has the proper feature name from the backend, but the tooltip
  // attaches to the static cell where the row name isn't easily reachable.
  return key
    .split(/[_-]/)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}
