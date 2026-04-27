import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type PDFImage } from "pdf-lib";

// ---------- Types ----------

export type ReportType =
  | "public_profile"
  | "internal_manager"
  | "time_tracking"
  | "ticket_performance"
  | "asset_assignment"
  | "badges"
  | "full_performance";

export interface ReportFilters {
  dateFrom?: string | null;
  dateTo?: string | null;
  includeTickets?: boolean;
  includeTime?: boolean;
  includeAssets?: boolean;
  includeBadges?: boolean;
  includeManagerNotes?: boolean;
}

export interface ReportProfile {
  id: string;
  name: string;
  role: string;
  department: string | null;
  jobTitle: string;
  email: string | null;
  bio: string;
  skills: string[];
  contactPhone: string | null;
  contactLinks: Array<{ label: string; url: string }>;
  managerName: string | null;
  status: string;
  ptoBalanceHours: number;
  joinedAt: string | null;
  adminNotes: string | null;
  // Public stats (already permission-filtered upstream).
  stats: {
    ticketsClosed: number | null;
    activeTickets: number | null;
    completedTickets: number | null;
    totalTimeWorkedMinutes: number | null;
    totalAssignedAssets: number | null;
    avgResolutionHours: number | null;
  };
}

export interface ReportTimeEntry {
  clockInAt: string;
  clockOutAt: string | null;
  durationMinutes: number;
  note: string;
  edited: boolean;
}

export interface ReportTicket {
  ticketCode: string;
  title: string;
  clientName: string | null;
  status: string;
  priority: string;
  createdAt: string;
  resolvedAt: string | null;
  resolutionHours: number | null;
}

export interface ReportAsset {
  assetTag: string;
  category: string;
  serialNumber: string;
  status: string;
  location: string;
  assignedAt: string | null;
}

export interface ReportAssetHistory {
  assetTag: string | null;
  changedAt: string;
  prevUserName: string | null;
  newUserName: string | null;
  changedByName: string | null;
}

export interface ReportBadge {
  name: string;
  category: string;
  earnedAt: string;
  source: string;
  reason: string;
}

export interface ReportData {
  type: ReportType;
  typeLabel: string;
  filters: ReportFilters;
  profile: ReportProfile;
  generatedAt: string;
  generatedByName: string;
  generatedByRole: string;
  // Optional sections — present only when both included by filters AND
  // the requester has permission.
  timeEntries?: ReportTimeEntry[] | null;
  timeSummary?: { totalMinutes: number; entryCount: number } | null;
  tickets?: ReportTicket[] | null;
  ticketSummary?: { resolved: number; avgResolutionHours: number | null } | null;
  assets?: ReportAsset[] | null;
  assetHistory?: ReportAssetHistory[] | null;
  badges?: ReportBadge[] | null;
  managerNotes?: string | null;
  // Branding pulled from app_settings.
  branding?: {
    logoDataUrl: string | null;
    portalName: string;
  };
}

// ---------- Layout constants ----------

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 50;
const HEADER_H = 90;
const FOOTER_H = 36;
const BODY_TOP = PAGE_H - HEADER_H - 8;
const BODY_BOTTOM = FOOTER_H + 8;

const BRAND = rgb(0.16, 0.39, 0.74); // tailwind blue-700-ish
const BRAND_DARK = rgb(0.07, 0.21, 0.43);
const TEXT = rgb(0.13, 0.16, 0.2);
const MUTED = rgb(0.45, 0.5, 0.55);
const LINE = rgb(0.85, 0.87, 0.9);
const BG_HEADER = rgb(0.95, 0.97, 1);

// ---------- Helpers ----------

function fmtDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function fmtDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function fmtMinutes(min: number | null | undefined): string {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function fmtHours(h: number | null | undefined): string {
  if (h == null) return "—";
  return `${h.toFixed(1)}h`;
}

function roleLabel(role: string): string {
  return role
    .split("_")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  public_profile: "Public Profile",
  internal_manager: "Internal Manager Report",
  time_tracking: "Time Tracking Report",
  ticket_performance: "Ticket Performance Report",
  asset_assignment: "Asset Assignment Report",
  badges: "Badges & Achievements Report",
  full_performance: "Full User Performance Report",
};

export function reportTypeLabel(type: ReportType): string {
  return REPORT_TYPE_LABELS[type];
}

// Word-wrap helper that respects font metrics.
function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  if (!text) return [""];
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) { lines.push(""); continue; }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      const w = font.widthOfTextAtSize(candidate, size);
      if (w > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

// Sanitize text so pdf-lib's WinAnsi encoder doesn't crash on glyphs the
// standard font doesn't support. We approximate common smart punctuation
// and replace anything else outside the 0x20-0xFF range with '?'.
function sanitize(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2026]/g, "...")
    .replace(/[\u00A0]/g, " ")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "?");
}

// ---------- Renderer ----------

interface Renderer {
  doc: PDFDocument;
  fontReg: PDFFont;
  fontBold: PDFFont;
  page: PDFPage;
  cursorY: number;
  pageNumber: number;
  totalPages: { value: number };
  data: ReportData;
  logo: PDFImage | null;
}

async function loadLogo(doc: PDFDocument, dataUrl: string | null): Promise<PDFImage | null> {
  if (!dataUrl) return null;
  try {
    const match = dataUrl.match(/^data:image\/(png|jpe?g);base64,(.+)$/i);
    if (!match) return null;
    const kind = match[1].toLowerCase();
    const bytes = Buffer.from(match[2], "base64");
    return kind === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  } catch {
    return null;
  }
}

function startNewPage(r: Renderer): void {
  r.page = r.doc.addPage([PAGE_W, PAGE_H]);
  r.pageNumber += 1;
  r.totalPages.value = Math.max(r.totalPages.value, r.pageNumber);
  r.cursorY = BODY_TOP;
  drawHeader(r);
}

function ensureSpace(r: Renderer, needed: number): void {
  if (r.cursorY - needed < BODY_BOTTOM) startNewPage(r);
}

function drawHeader(r: Renderer): void {
  // Solid background bar.
  r.page.drawRectangle({
    x: 0, y: PAGE_H - HEADER_H, width: PAGE_W, height: HEADER_H, color: BG_HEADER,
  });
  r.page.drawRectangle({
    x: 0, y: PAGE_H - HEADER_H, width: PAGE_W, height: 4, color: BRAND,
  });

  const innerLeft = MARGIN_X;
  let textX = innerLeft;

  // Logo (PNG/JPG only).
  if (r.logo) {
    const targetH = 44;
    const scale = targetH / r.logo.height;
    const w = r.logo.width * scale;
    r.page.drawImage(r.logo, {
      x: innerLeft, y: PAGE_H - HEADER_H + (HEADER_H - targetH) / 2,
      width: w, height: targetH,
    });
    textX = innerLeft + w + 14;
  }

  const portalName = r.data.branding?.portalName ?? "Employee Portal";
  r.page.drawText(sanitize(portalName), {
    x: textX, y: PAGE_H - HEADER_H + HEADER_H / 2 + 6,
    size: 14, font: r.fontBold, color: BRAND_DARK,
  });
  r.page.drawText(sanitize(r.data.typeLabel), {
    x: textX, y: PAGE_H - HEADER_H + HEADER_H / 2 - 12,
    size: 10, font: r.fontReg, color: MUTED,
  });

  // Right-side metadata: subject + generated date.
  const subject = `Subject: ${r.data.profile.name}`;
  const generated = `Generated: ${fmtDateTime(r.data.generatedAt)}`;
  const sw = r.fontReg.widthOfTextAtSize(sanitize(subject), 9);
  const gw = r.fontReg.widthOfTextAtSize(sanitize(generated), 9);
  r.page.drawText(sanitize(subject), {
    x: PAGE_W - MARGIN_X - sw, y: PAGE_H - HEADER_H + HEADER_H / 2 + 6,
    size: 9, font: r.fontReg, color: TEXT,
  });
  r.page.drawText(sanitize(generated), {
    x: PAGE_W - MARGIN_X - gw, y: PAGE_H - HEADER_H + HEADER_H / 2 - 8,
    size: 9, font: r.fontReg, color: MUTED,
  });
}

function drawFooter(r: Renderer, page: PDFPage, pageNumber: number, totalPages: number): void {
  page.drawLine({
    start: { x: MARGIN_X, y: FOOTER_H }, end: { x: PAGE_W - MARGIN_X, y: FOOTER_H },
    thickness: 0.5, color: LINE,
  });
  const text =
    "CONFIDENTIAL — This report contains personnel information intended only for authorized recipients. " +
    "Do not distribute without permission.";
  const lines = wrapText(sanitize(text), r.fontReg, 7.5, PAGE_W - MARGIN_X * 2 - 60);
  let y = FOOTER_H - 10;
  for (const line of lines) {
    page.drawText(line, { x: MARGIN_X, y, size: 7.5, font: r.fontReg, color: MUTED });
    y -= 9;
  }
  const pageText = `Page ${pageNumber} of ${totalPages}`;
  const pw = r.fontReg.widthOfTextAtSize(pageText, 8);
  page.drawText(pageText, {
    x: PAGE_W - MARGIN_X - pw, y: FOOTER_H - 10, size: 8, font: r.fontReg, color: MUTED,
  });
}

function sectionTitle(r: Renderer, label: string): void {
  ensureSpace(r, 28);
  r.cursorY -= 6;
  r.page.drawText(sanitize(label.toUpperCase()), {
    x: MARGIN_X, y: r.cursorY, size: 10, font: r.fontBold, color: BRAND_DARK,
  });
  r.cursorY -= 4;
  r.page.drawLine({
    start: { x: MARGIN_X, y: r.cursorY }, end: { x: PAGE_W - MARGIN_X, y: r.cursorY },
    thickness: 0.75, color: BRAND,
  });
  r.cursorY -= 10;
}

function drawKeyValueGrid(r: Renderer, rows: Array<[string, string]>): void {
  const labelW = 110;
  const lineH = 14;
  const valueW = PAGE_W - MARGIN_X * 2 - labelW - 8;
  for (const [label, valueRaw] of rows) {
    const value = valueRaw && valueRaw.trim() ? valueRaw : "—";
    const wrapped = wrapText(sanitize(value), r.fontReg, 10, valueW);
    const blockH = wrapped.length * lineH;
    ensureSpace(r, blockH + 2);
    r.page.drawText(sanitize(label), {
      x: MARGIN_X, y: r.cursorY - 10, size: 9, font: r.fontBold, color: MUTED,
    });
    let y = r.cursorY - 10;
    for (const line of wrapped) {
      r.page.drawText(line, { x: MARGIN_X + labelW, y, size: 10, font: r.fontReg, color: TEXT });
      y -= lineH;
    }
    r.cursorY -= Math.max(lineH, blockH) + 2;
  }
  r.cursorY -= 4;
}

function drawParagraph(r: Renderer, text: string, opts: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb> } = {}): void {
  const size = opts.size ?? 10;
  const font = opts.bold ? r.fontBold : r.fontReg;
  const color = opts.color ?? TEXT;
  const lines = wrapText(sanitize(text), font, size, PAGE_W - MARGIN_X * 2);
  for (const line of lines) {
    ensureSpace(r, size + 4);
    r.page.drawText(line, { x: MARGIN_X, y: r.cursorY - size, size, font, color });
    r.cursorY -= size + 4;
  }
}

function drawTable(
  r: Renderer,
  columns: Array<{ label: string; width: number; align?: "left" | "right" }>,
  rows: string[][],
): void {
  const lineH = 14;
  const headerH = 18;
  const totalW = columns.reduce((s, c) => s + c.width, 0);
  const startX = MARGIN_X;

  function drawHeaderRow() {
    ensureSpace(r, headerH + lineH);
    r.page.drawRectangle({
      x: startX, y: r.cursorY - headerH + 2, width: totalW, height: headerH, color: BG_HEADER,
    });
    let x = startX;
    for (const col of columns) {
      r.page.drawText(sanitize(col.label), {
        x: x + 4, y: r.cursorY - headerH + 7, size: 8.5, font: r.fontBold, color: BRAND_DARK,
      });
      x += col.width;
    }
    r.cursorY -= headerH;
    r.page.drawLine({
      start: { x: startX, y: r.cursorY + 1 }, end: { x: startX + totalW, y: r.cursorY + 1 },
      thickness: 0.5, color: LINE,
    });
  }

  drawHeaderRow();

  if (rows.length === 0) {
    ensureSpace(r, lineH);
    r.page.drawText("No records found in the selected range.", {
      x: startX + 4, y: r.cursorY - 11, size: 9, font: r.fontReg, color: MUTED,
    });
    r.cursorY -= lineH + 2;
    return;
  }

  for (const row of rows) {
    // Pre-wrap each cell to compute row height.
    const cellLines = row.map((cell, i) => {
      const col = columns[i];
      return wrapText(sanitize(cell ?? ""), r.fontReg, 9, col.width - 8);
    });
    const rowH = Math.max(lineH, Math.max(...cellLines.map((l) => l.length)) * 11 + 4);
    if (r.cursorY - rowH < BODY_BOTTOM) {
      startNewPage(r);
      drawHeaderRow();
    }
    let x = startX;
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i];
      const lines = cellLines[i];
      let y = r.cursorY - 10;
      for (const line of lines) {
        const drawX = col.align === "right"
          ? x + col.width - 4 - r.fontReg.widthOfTextAtSize(line, 9)
          : x + 4;
        r.page.drawText(line, { x: drawX, y, size: 9, font: r.fontReg, color: TEXT });
        y -= 11;
      }
      x += col.width;
    }
    r.page.drawLine({
      start: { x: startX, y: r.cursorY - rowH + 1 },
      end: { x: startX + totalW, y: r.cursorY - rowH + 1 },
      thickness: 0.25, color: LINE,
    });
    r.cursorY -= rowH;
  }
  r.cursorY -= 6;
}

// ---------- Per-section renderers ----------

function renderSummary(r: Renderer): void {
  const p = r.data.profile;
  sectionTitle(r, "Summary");
  const dateRange =
    r.data.filters.dateFrom || r.data.filters.dateTo
      ? `${fmtDate(r.data.filters.dateFrom ?? null)} — ${fmtDate(r.data.filters.dateTo ?? null)}`
      : "All time";
  drawKeyValueGrid(r, [
    ["User", `${p.name} (${roleLabel(p.role)})`],
    ["Department", p.department ?? "—"],
    ["Job title", p.jobTitle || "—"],
    ["Date range", dateRange],
    ["Generated by", `${r.data.generatedByName} (${roleLabel(r.data.generatedByRole)})`],
  ]);
}

function renderProfile(r: Renderer, includeContact: boolean): void {
  const p = r.data.profile;
  sectionTitle(r, "Profile");
  const rows: Array<[string, string]> = [
    ["Name", p.name],
    ["Role", roleLabel(p.role)],
    ["Department", p.department ?? "—"],
    ["Job title", p.jobTitle || "—"],
  ];
  if (includeContact && p.email) rows.push(["Email", p.email]);
  if (includeContact && p.contactPhone) rows.push(["Phone", p.contactPhone]);
  if (p.skills.length > 0) rows.push(["Skills", p.skills.join(", ")]);
  if (includeContact && p.contactLinks.length > 0) {
    rows.push(["Links", p.contactLinks.map((l) => `${l.label}: ${l.url}`).join("\n")]);
  }
  if (p.bio) rows.push(["Bio", p.bio]);
  drawKeyValueGrid(r, rows);
}

function renderInternalDetails(r: Renderer): void {
  const p = r.data.profile;
  sectionTitle(r, "Internal Details");
  drawKeyValueGrid(r, [
    ["Status", p.status],
    ["Manager", p.managerName ?? "—"],
    ["PTO balance", `${p.ptoBalanceHours.toFixed(1)} hours`],
    ["Member since", fmtDate(p.joinedAt ?? null)],
  ]);
}

function renderManagerNotes(r: Renderer): void {
  if (r.data.managerNotes == null) return;
  sectionTitle(r, "Private Manager Notes");
  drawParagraph(r, r.data.managerNotes || "(no notes recorded)");
}

function renderStatsSummary(r: Renderer): void {
  const s = r.data.profile.stats;
  const rows: Array<[string, string]> = [];
  if (s.ticketsClosed != null) rows.push(["Tickets closed (lifetime)", String(s.ticketsClosed)]);
  if (s.activeTickets != null) rows.push(["Active tickets", String(s.activeTickets)]);
  if (s.completedTickets != null) rows.push(["Completed tickets", String(s.completedTickets)]);
  if (s.totalTimeWorkedMinutes != null) rows.push(["Total time worked", fmtMinutes(s.totalTimeWorkedMinutes)]);
  if (s.totalAssignedAssets != null) rows.push(["Assigned assets", String(s.totalAssignedAssets)]);
  if (s.avgResolutionHours != null) rows.push(["Avg resolution time", fmtHours(s.avgResolutionHours)]);
  if (rows.length === 0) return;
  sectionTitle(r, "Performance Snapshot");
  drawKeyValueGrid(r, rows);
}

function renderTimeTracking(r: Renderer): void {
  if (!r.data.timeEntries) return;
  sectionTitle(r, "Time Tracking");
  if (r.data.timeSummary) {
    drawParagraph(
      r,
      `${r.data.timeSummary.entryCount} entries — total ${fmtMinutes(r.data.timeSummary.totalMinutes)}`,
      { bold: true },
    );
    r.cursorY -= 4;
  }
  drawTable(
    r,
    [
      { label: "Clock in", width: 130 },
      { label: "Clock out", width: 130 },
      { label: "Duration", width: 70, align: "right" },
      { label: "Note", width: 182 },
    ],
    r.data.timeEntries.map((e) => [
      fmtDateTime(e.clockInAt),
      e.clockOutAt ? fmtDateTime(e.clockOutAt) : "(in progress)",
      fmtMinutes(e.durationMinutes),
      e.edited ? `[edited] ${e.note}` : e.note,
    ]),
  );
}

function renderTicketPerformance(r: Renderer): void {
  if (!r.data.tickets) return;
  sectionTitle(r, "Ticket Performance");
  if (r.data.ticketSummary) {
    drawParagraph(
      r,
      `${r.data.ticketSummary.resolved} tickets resolved in range — avg resolution ${fmtHours(r.data.ticketSummary.avgResolutionHours)}`,
      { bold: true },
    );
    r.cursorY -= 4;
  }
  drawTable(
    r,
    [
      { label: "Code", width: 90 },
      { label: "Title", width: 180 },
      { label: "Client", width: 110 },
      { label: "Status", width: 60 },
      { label: "Resolved", width: 72, align: "right" },
    ],
    r.data.tickets.map((t) => [
      t.ticketCode,
      t.title,
      t.clientName ?? "—",
      t.status,
      t.resolvedAt ? fmtDate(t.resolvedAt) : "—",
    ]),
  );
}

function renderAssetAssignment(r: Renderer): void {
  if (!r.data.assets && !r.data.assetHistory) return;
  sectionTitle(r, "Asset Assignment");
  if (r.data.assets) {
    drawParagraph(r, `Currently assigned (${r.data.assets.length})`, { bold: true });
    r.cursorY -= 4;
    drawTable(
      r,
      [
        { label: "Tag", width: 110 },
        { label: "Category", width: 110 },
        { label: "Serial", width: 130 },
        { label: "Status", width: 70 },
        { label: "Location", width: 92 },
      ],
      r.data.assets.map((a) => [a.assetTag, a.category, a.serialNumber, a.status, a.location]),
    );
  }
  if (r.data.assetHistory && r.data.assetHistory.length > 0) {
    drawParagraph(r, `Assignment history (${r.data.assetHistory.length})`, { bold: true });
    r.cursorY -= 4;
    drawTable(
      r,
      [
        { label: "Date", width: 110 },
        { label: "Asset", width: 110 },
        { label: "From", width: 110 },
        { label: "To", width: 110 },
        { label: "Changed by", width: 72 },
      ],
      r.data.assetHistory.map((h) => [
        fmtDateTime(h.changedAt),
        h.assetTag ?? "—",
        h.prevUserName ?? "(unassigned)",
        h.newUserName ?? "(unassigned)",
        h.changedByName ?? "—",
      ]),
    );
  }
}

function renderBadges(r: Renderer): void {
  if (!r.data.badges) return;
  sectionTitle(r, "Badges & Achievements");
  drawTable(
    r,
    [
      { label: "Badge", width: 160 },
      { label: "Category", width: 100 },
      { label: "Earned", width: 120 },
      { label: "Source", width: 70 },
      { label: "Reason", width: 62 },
    ],
    r.data.badges.map((b) => [
      b.name,
      b.category,
      fmtDate(b.earnedAt),
      b.source,
      b.reason || "—",
    ]),
  );
}

// ---------- Public API ----------

export async function renderReportPdf(data: ReportData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${data.typeLabel} - ${data.profile.name}`);
  doc.setAuthor(data.generatedByName);
  doc.setSubject(data.typeLabel);
  doc.setProducer("Employee Portal");
  doc.setCreator("Employee Portal");

  const fontReg = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await loadLogo(doc, data.branding?.logoDataUrl ?? null);

  const r: Renderer = {
    doc,
    fontReg,
    fontBold,
    page: doc.addPage([PAGE_W, PAGE_H]),
    cursorY: BODY_TOP,
    pageNumber: 1,
    totalPages: { value: 1 },
    data,
    logo,
  };
  drawHeader(r);

  // Section selection per report type.
  renderSummary(r);

  switch (data.type) {
    case "public_profile":
      renderProfile(r, true);
      renderStatsSummary(r);
      break;
    case "internal_manager":
      renderProfile(r, true);
      renderInternalDetails(r);
      renderStatsSummary(r);
      if (data.managerNotes != null) renderManagerNotes(r);
      break;
    case "time_tracking":
      renderProfile(r, false);
      renderTimeTracking(r);
      break;
    case "ticket_performance":
      renderProfile(r, false);
      renderTicketPerformance(r);
      break;
    case "asset_assignment":
      renderProfile(r, false);
      renderAssetAssignment(r);
      break;
    case "badges":
      renderProfile(r, false);
      renderBadges(r);
      break;
    case "full_performance":
      renderProfile(r, true);
      renderInternalDetails(r);
      renderStatsSummary(r);
      if (data.timeEntries) renderTimeTracking(r);
      if (data.tickets) renderTicketPerformance(r);
      if (data.assets || data.assetHistory) renderAssetAssignment(r);
      if (data.badges) renderBadges(r);
      if (data.managerNotes != null) renderManagerNotes(r);
      break;
  }

  // Footer pass over every page now that the total count is known.
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    drawFooter(r, pages[i], i + 1, pages.length);
  }

  return await doc.save();
}
