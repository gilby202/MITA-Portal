import { PDFDocument, StandardFonts, rgb, PDFPage, PDFFont } from "pdf-lib";

export type ReportType =
  | "summary"
  | "time_attendance"
  | "tickets"
  | "tasks"
  | "assets"
  | "badges"
  | "full";

export type TimeEntryRow = {
  clockInAt: Date | string;
  clockOutAt: Date | string | null;
  entryType: string | null;
  note: string | null;
};

export type TicketRow = {
  ticketNumber: number;
  title: string;
  clientName: string | null;
  status: string;
  priority: string;
  createdAt: Date | string;
  resolvedAt: Date | string | null;
};

export type TaskRow = {
  title: string;
  status: string;
  priority: string;
  dueDate: Date | string | null;
};

export type AssetRow = {
  assetTag: string;
  category: string;
  serialNumber: string | null;
  location: string | null;
  status: string;
};

export type BadgeRow = {
  name: string;
  description: string | null;
  earnedAt: Date | string;
  reason: string | null;
};

export type UserReportStats = {
  ticketsClosed: string | number | null;
  activeTickets: string | number | null;
  totalTimeWorked: string | number | null;
  totalAssignedAssets: string | number | null;
  avgResolutionTime: string | number | null;
};

export type UserReportInput = {
  name: string;
  role: string;
  reportType: ReportType;
  generatedAt: Date;
  generatedBy: string;
  logoDataUrl?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  bio?: string | null;
  skills?: string[] | null;
  email?: string | null;
  phone?: string | null;
  dateFrom?: Date;
  dateTo?: Date;
  stats?: UserReportStats | null;
  timeEntries?: TimeEntryRow[];
  tickets?: TicketRow[];
  tasks?: TaskRow[];
  assets?: AssetRow[];
  badges?: BadgeRow[];
  managerNotes?: string | null;
};

// ─── helpers ────────────────────────────────────────────────────────────────

function sanitize(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[^\x20-\x7e]/g, "?");
}

function trunc(s: string | null | undefined, max: number): string {
  const c = sanitize(s);
  return c.length > max ? c.slice(0, max - 1) + "\u2026" : c;
}

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "\u2014";
  const dt = typeof d === "string" ? new Date(d) : d;
  if (isNaN(dt.getTime())) return "\u2014";
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function fmtTime(d: Date | string | null | undefined): string {
  if (!d) return "\u2014";
  const dt = typeof d === "string" ? new Date(d) : d;
  if (isNaN(dt.getTime())) return "\u2014";
  return dt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return "\u2014";
  const dt = typeof d === "string" ? new Date(d) : d;
  if (isNaN(dt.getTime())) return "\u2014";
  return `${fmtDate(dt)} ${fmtTime(dt)}`;
}

function fmtDuration(
  ci: Date | string | null | undefined,
  co: Date | string | null | undefined,
): string {
  if (!ci || !co) return "\u2014";
  const a = typeof ci === "string" ? new Date(ci) : ci;
  const b = typeof co === "string" ? new Date(co) : co;
  const mins = Math.round((b.getTime() - a.getTime()) / 60000);
  if (mins < 0) return "\u2014";
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
}

function fmtMinutes(v: string | number | null | undefined): string {
  if (v == null) return "\u2014";
  const n = Number(v);
  if (isNaN(n)) return "\u2014";
  return `${Math.floor(n / 60)}h ${String(Math.round(n % 60)).padStart(2, "0")}m`;
}

function fmtHours(v: string | number | null | undefined): string {
  if (v == null) return "\u2014";
  const n = Number(v);
  if (isNaN(n)) return "\u2014";
  return `${n.toFixed(1)}h`;
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read Only",
};

const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  summary: "Profile Summary",
  time_attendance: "Time & Attendance",
  tickets: "Ticket History",
  tasks: "Task History",
  assets: "Assigned Assets",
  badges: "Badge Collection",
  full: "Full Profile Report",
};

// ─── colour palette ──────────────────────────────────────────────────────────

const C_PRIMARY = rgb(0.13, 0.31, 0.65);
const C_HEADER_BG = rgb(0.2, 0.4, 0.75);
const C_HEADER_TEXT = rgb(1, 1, 1);
const C_DARK = rgb(0.1, 0.1, 0.1);
const C_MID = rgb(0.38, 0.38, 0.38);
const C_LIGHT = rgb(0.58, 0.58, 0.58);
const C_ROW_ALT = rgb(0.95, 0.96, 0.98);
const C_TH_BG = rgb(0.88, 0.91, 0.96);
const C_RULE = rgb(0.83, 0.86, 0.9);

// ─── layout constants ────────────────────────────────────────────────────────

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 48;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const FOOTER_ZONE = 38; // bottom area reserved for footer
const BODY_MIN_Y = MARGIN + FOOTER_ZONE;
const ROW_H = 14;
const SECTION_H = 20;
const LINE_H = 13;

// ─── multi-page canvas ───────────────────────────────────────────────────────

class PdfCanvas {
  doc: PDFDocument;
  page!: PDFPage;
  y = 0;
  pageNum = 0;
  font: PDFFont;
  bold: PDFFont;
  readonly footer: string;
  readonly contTitle: string;

  constructor(
    doc: PDFDocument,
    font: PDFFont,
    bold: PDFFont,
    footer: string,
    contTitle: string,
  ) {
    this.doc = doc;
    this.font = font;
    this.bold = bold;
    this.footer = footer;
    this.contTitle = contTitle;
  }

  private drawFooter() {
    const fy = MARGIN - 8;
    this.page.drawLine({
      start: { x: MARGIN, y: fy + 13 },
      end: { x: PAGE_W - MARGIN, y: fy + 13 },
      thickness: 0.5,
      color: C_RULE,
    });
    this.page.drawText(`Confidential \u00B7 ${this.footer}`, {
      x: MARGIN,
      y: fy,
      size: 7,
      font: this.font,
      color: C_LIGHT,
    });
    const ps = `Page ${this.pageNum}`;
    const pw = this.font.widthOfTextAtSize(ps, 7);
    this.page.drawText(ps, {
      x: PAGE_W - MARGIN - pw,
      y: fy,
      size: 7,
      font: this.font,
      color: C_LIGHT,
    });
  }

  newPage(isFirst = false) {
    if (this.page) this.drawFooter();
    this.pageNum++;
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - MARGIN;

    if (!isFirst) {
      this.page.drawText(sanitize(this.contTitle) + " (continued)", {
        x: MARGIN,
        y: this.y - 10,
        size: 8,
        font: this.bold,
        color: C_MID,
      });
      this.page.drawLine({
        start: { x: MARGIN, y: this.y - 22 },
        end: { x: PAGE_W - MARGIN, y: this.y - 22 },
        thickness: 0.5,
        color: C_RULE,
      });
      this.y -= 30;
      this.drawFooter();
    }
  }

  finalize() {
    this.drawFooter();
  }

  ensure(h: number) {
    if (this.y - h < BODY_MIN_Y) this.newPage(false);
  }

  // ── section header bar ──────────────────────────────────────────────────

  drawSectionHeader(title: string) {
    this.ensure(SECTION_H + 6);
    this.y -= 4;
    this.page.drawRectangle({
      x: MARGIN,
      y: this.y - SECTION_H + 4,
      width: CONTENT_W,
      height: SECTION_H,
      color: C_HEADER_BG,
    });
    this.page.drawText(title.toUpperCase(), {
      x: MARGIN + 7,
      y: this.y - SECTION_H + 4 + 6,
      size: 8.5,
      font: this.bold,
      color: C_HEADER_TEXT,
    });
    this.y -= SECTION_H + 2;
  }

  // ── table helpers ───────────────────────────────────────────────────────

  drawTableHeader(cols: { label: string; x: number; w: number; right?: boolean }[]) {
    this.ensure(ROW_H + 2);
    this.page.drawRectangle({
      x: MARGIN,
      y: this.y - ROW_H + 2,
      width: CONTENT_W,
      height: ROW_H,
      color: C_TH_BG,
    });
    for (const col of cols) {
      const t = trunc(col.label, Math.ceil(col.w / 5));
      const tw = this.bold.widthOfTextAtSize(t, 7);
      const tx = col.right ? col.x + col.w - tw - 2 : col.x + 2;
      this.page.drawText(t, {
        x: MARGIN + tx,
        y: this.y - ROW_H + 4,
        size: 7,
        font: this.bold,
        color: C_PRIMARY,
      });
    }
    this.y -= ROW_H + 1;
  }

  drawTableRow(
    cols: { text: string; x: number; w: number; right?: boolean }[],
    idx: number,
  ) {
    this.ensure(ROW_H);
    if (idx % 2 === 1) {
      this.page.drawRectangle({
        x: MARGIN,
        y: this.y - ROW_H + 2,
        width: CONTENT_W,
        height: ROW_H,
        color: C_ROW_ALT,
      });
    }
    for (const col of cols) {
      const t = trunc(col.text, Math.ceil(col.w / 5.5));
      const tw = this.font.widthOfTextAtSize(t, 7);
      const tx = col.right ? col.x + col.w - tw - 2 : col.x + 2;
      this.page.drawText(t, {
        x: MARGIN + tx,
        y: this.y - ROW_H + 4,
        size: 7,
        font: this.font,
        color: C_DARK,
      });
    }
    this.y -= ROW_H;
  }

  drawEmptyRow(msg: string) {
    this.ensure(ROW_H);
    this.page.drawText(msg, {
      x: MARGIN + 8,
      y: this.y - ROW_H + 4,
      size: 7,
      font: this.font,
      color: C_LIGHT,
    });
    this.y -= ROW_H + 2;
  }

  drawCount(n: number, noun: string) {
    this.ensure(LINE_H + 2);
    this.page.drawText(`${n} ${noun}${n === 1 ? "" : "s"}`, {
      x: MARGIN + 4,
      y: this.y - LINE_H,
      size: 7,
      font: this.font,
      color: C_LIGHT,
    });
    this.y -= LINE_H + 4;
  }

  // ── label-value row ────────────────────────────────────────────────────

  drawLabel(label: string, value: string, indentLabel = 4, indentValue = 110) {
    this.ensure(LINE_H);
    this.page.drawText(`${label}:`, {
      x: MARGIN + indentLabel,
      y: this.y - LINE_H + 2,
      size: 8.5,
      font: this.bold,
      color: C_MID,
    });
    this.page.drawText(trunc(value, 90), {
      x: MARGIN + indentValue,
      y: this.y - LINE_H + 2,
      size: 8.5,
      font: this.font,
      color: C_DARK,
    });
    this.y -= LINE_H;
  }

  // ── word-wrapped paragraph ─────────────────────────────────────────────

  drawParagraph(text: string, indent = 4, maxW = CONTENT_W - 8, size = 8.5) {
    const words = sanitize(text).split(/\s+/);
    let line = "";
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (this.font.widthOfTextAtSize(test, size) > maxW && line) {
        this.ensure(LINE_H);
        this.page.drawText(line, {
          x: MARGIN + indent,
          y: this.y - LINE_H + 2,
          size,
          font: this.font,
          color: C_DARK,
        });
        this.y -= LINE_H;
        line = w;
      } else {
        line = test;
      }
    }
    if (line) {
      this.ensure(LINE_H);
      this.page.drawText(line, {
        x: MARGIN + indent,
        y: this.y - LINE_H + 2,
        size,
        font: this.font,
        color: C_DARK,
      });
      this.y -= LINE_H;
    }
  }

  spacer(h = 6) {
    this.y -= h;
  }
}

// ─── first-page header ───────────────────────────────────────────────────────

async function drawPageOneHeader(
  canvas: PdfCanvas,
  input: UserReportInput,
): Promise<void> {
  const { page, doc, bold, font } = canvas;
  let logoW = 0;

  if (input.logoDataUrl) {
    try {
      const comma = input.logoDataUrl.indexOf(",");
      if (comma !== -1) {
        const meta = input.logoDataUrl.slice(5, comma);
        const bytes = Buffer.from(input.logoDataUrl.slice(comma + 1), "base64");
        let img;
        if (meta.startsWith("image/png")) img = await doc.embedPng(bytes);
        else if (meta.startsWith("image/jpeg") || meta.startsWith("image/jpg"))
          img = await doc.embedJpg(bytes);
        if (img) {
          const d = img.scale(44 / img.height);
          page.drawImage(img, {
            x: MARGIN,
            y: canvas.y - d.height,
            width: d.width,
            height: d.height,
          });
          logoW = d.width + 10;
        }
      }
    } catch {
      /* ignore broken logo */
    }
  }

  const tx = MARGIN + logoW;
  const ty = canvas.y - 6;

  page.drawText("Employee Report", { x: tx, y: ty, size: 18, font: bold, color: C_PRIMARY });
  page.drawText(sanitize(input.name), { x: tx, y: ty - 20, size: 12, font: bold, color: C_DARK });
  page.drawText(ROLE_LABELS[input.role] ?? input.role, {
    x: tx,
    y: ty - 34,
    size: 8.5,
    font,
    color: C_MID,
  });

  const rx = PAGE_W - MARGIN - 160;
  page.drawText(REPORT_TYPE_LABELS[input.reportType] ?? input.reportType, {
    x: rx,
    y: ty,
    size: 8.5,
    font: bold,
    color: C_PRIMARY,
  });
  if (input.dateFrom && input.dateTo) {
    page.drawText(`${fmtDate(input.dateFrom)} \u2013 ${fmtDate(input.dateTo)}`, {
      x: rx,
      y: ty - 14,
      size: 8,
      font,
      color: C_MID,
    });
  }
  page.drawText(`Generated: ${fmtDateTime(input.generatedAt)}`, {
    x: rx,
    y: ty - 26,
    size: 8,
    font,
    color: C_MID,
  });
  page.drawText(`By: ${sanitize(input.generatedBy)}`, {
    x: rx,
    y: ty - 38,
    size: 8,
    font,
    color: C_MID,
  });

  canvas.y = Math.min(ty - 52, canvas.y - 52);
  page.drawLine({
    start: { x: MARGIN, y: canvas.y },
    end: { x: PAGE_W - MARGIN, y: canvas.y },
    thickness: 1.5,
    color: C_PRIMARY,
  });
  canvas.y -= 14;
}

// ─── section renderers ───────────────────────────────────────────────────────

function renderStats(c: PdfCanvas, stats: UserReportStats | null | undefined) {
  if (!stats) return;
  c.drawSectionHeader("Performance Summary");
  const pairs: [string, string][] = [
    ["Tickets Closed", String(stats.ticketsClosed ?? "\u2014")],
    ["Active Tickets", String(stats.activeTickets ?? "\u2014")],
    ["Total Time Worked", fmtMinutes(stats.totalTimeWorked)],
    ["Assigned Assets", String(stats.totalAssignedAssets ?? "\u2014")],
    ["Avg Resolution Time", fmtHours(stats.avgResolutionTime)],
  ];
  const half = Math.ceil(pairs.length / 2);
  for (let i = 0; i < half; i++) {
    c.ensure(LINE_H);
    const [ll, lv] = pairs[i]!;
    c.page.drawText(`${ll}:`, {
      x: MARGIN + 4,
      y: c.y - LINE_H + 2,
      size: 8.5,
      font: c.bold,
      color: C_MID,
    });
    c.page.drawText(lv, {
      x: MARGIN + 140,
      y: c.y - LINE_H + 2,
      size: 8.5,
      font: c.font,
      color: C_DARK,
    });
    const r = pairs[i + half];
    if (r) {
      const [rl, rv] = r;
      c.page.drawText(`${rl}:`, {
        x: MARGIN + 270,
        y: c.y - LINE_H + 2,
        size: 8.5,
        font: c.bold,
        color: C_MID,
      });
      c.page.drawText(rv, {
        x: MARGIN + 410,
        y: c.y - LINE_H + 2,
        size: 8.5,
        font: c.font,
        color: C_DARK,
      });
    }
    c.y -= LINE_H;
  }
  c.spacer(6);
}

function renderProfile(c: PdfCanvas, input: UserReportInput) {
  c.drawSectionHeader("Profile Information");
  if (input.jobTitle) c.drawLabel("Job Title", input.jobTitle);
  if (input.department) c.drawLabel("Department", input.department);
  if (input.email) c.drawLabel("Email", input.email);
  if (input.phone) c.drawLabel("Phone", input.phone);
  if (input.skills && input.skills.length > 0)
    c.drawLabel("Skills", input.skills.slice(0, 25).join(", "));
  if (input.bio) {
    c.ensure(LINE_H + 4);
    c.page.drawText("Bio:", {
      x: MARGIN + 4,
      y: c.y - LINE_H + 2,
      size: 8.5,
      font: c.bold,
      color: C_MID,
    });
    c.y -= LINE_H;
    c.drawParagraph(input.bio);
  }
  c.spacer(6);
}

function renderTime(c: PdfCanvas, entries: TimeEntryRow[]) {
  c.drawSectionHeader("Time & Attendance");
  const cols = [
    { label: "Date", x: 0, w: 85 },
    { label: "Clock In", x: 85, w: 78 },
    { label: "Clock Out", x: 163, w: 78 },
    { label: "Duration", x: 241, w: 65 },
    { label: "Type", x: 306, w: 72 },
    { label: "Note", x: 378, w: 138 },
  ] as const;
  c.drawTableHeader(cols as any);
  if (!entries.length) {
    c.drawEmptyRow("No time entries in this period.");
  } else {
    entries.forEach((e, i) =>
      c.drawTableRow(
        [
          { text: fmtDate(e.clockInAt), x: 0, w: 85 },
          { text: fmtTime(e.clockInAt), x: 85, w: 78 },
          { text: e.clockOutAt ? fmtTime(e.clockOutAt) : "\u2014", x: 163, w: 78 },
          { text: fmtDuration(e.clockInAt, e.clockOutAt), x: 241, w: 65 },
          { text: e.entryType ?? "regular", x: 306, w: 72 },
          { text: e.note ?? "", x: 378, w: 138 },
        ],
        i,
      ),
    );
    c.drawCount(entries.length, "entry");
  }
  c.spacer(8);
}

function renderTickets(c: PdfCanvas, tickets: TicketRow[]) {
  c.drawSectionHeader("Ticket History");
  const cols = [
    { label: "#", x: 0, w: 36, right: true },
    { label: "Title", x: 36, w: 165 },
    { label: "Client", x: 201, w: 95 },
    { label: "Status", x: 296, w: 75 },
    { label: "Priority", x: 371, w: 62 },
    { label: "Created", x: 433, w: 83 },
  ] as const;
  c.drawTableHeader(cols as any);
  if (!tickets.length) {
    c.drawEmptyRow("No tickets in this period.");
  } else {
    tickets.forEach((t, i) =>
      c.drawTableRow(
        [
          { text: `#${t.ticketNumber}`, x: 0, w: 36, right: true },
          { text: t.title, x: 36, w: 165 },
          { text: t.clientName ?? "", x: 201, w: 95 },
          { text: t.status, x: 296, w: 75 },
          { text: t.priority, x: 371, w: 62 },
          { text: fmtDate(t.createdAt), x: 433, w: 83 },
        ],
        i,
      ),
    );
    c.drawCount(tickets.length, "ticket");
  }
  c.spacer(8);
}

function renderTasks(c: PdfCanvas, tasks: TaskRow[]) {
  c.drawSectionHeader("Task History");
  const cols = [
    { label: "Title", x: 0, w: 225 },
    { label: "Status", x: 225, w: 85 },
    { label: "Priority", x: 310, w: 75 },
    { label: "Due Date", x: 385, w: 131 },
  ] as const;
  c.drawTableHeader(cols as any);
  if (!tasks.length) {
    c.drawEmptyRow("No tasks in this period.");
  } else {
    tasks.forEach((t, i) =>
      c.drawTableRow(
        [
          { text: t.title, x: 0, w: 225 },
          { text: t.status, x: 225, w: 85 },
          { text: t.priority, x: 310, w: 75 },
          { text: fmtDate(t.dueDate), x: 385, w: 131 },
        ],
        i,
      ),
    );
    c.drawCount(tasks.length, "task");
  }
  c.spacer(8);
}

function renderAssets(c: PdfCanvas, assets: AssetRow[]) {
  c.drawSectionHeader("Assigned Assets");
  const cols = [
    { label: "Asset Tag", x: 0, w: 125 },
    { label: "Category", x: 125, w: 105 },
    { label: "Serial #", x: 230, w: 118 },
    { label: "Location", x: 348, w: 105 },
    { label: "Status", x: 453, w: 63 },
  ] as const;
  c.drawTableHeader(cols as any);
  if (!assets.length) {
    c.drawEmptyRow("No assets currently assigned.");
  } else {
    assets.forEach((a, i) =>
      c.drawTableRow(
        [
          { text: a.assetTag, x: 0, w: 125 },
          { text: a.category, x: 125, w: 105 },
          { text: a.serialNumber ?? "\u2014", x: 230, w: 118 },
          { text: a.location ?? "\u2014", x: 348, w: 105 },
          { text: a.status, x: 453, w: 63 },
        ],
        i,
      ),
    );
    c.drawCount(assets.length, "asset");
  }
  c.spacer(8);
}

function renderBadges(c: PdfCanvas, badges: BadgeRow[]) {
  c.drawSectionHeader("Badge Collection");
  const cols = [
    { label: "Badge", x: 0, w: 140 },
    { label: "Description", x: 140, w: 200 },
    { label: "Earned", x: 340, w: 90 },
    { label: "Note", x: 430, w: 86 },
  ] as const;
  c.drawTableHeader(cols as any);
  if (!badges.length) {
    c.drawEmptyRow("No badges earned yet.");
  } else {
    badges.forEach((b, i) =>
      c.drawTableRow(
        [
          { text: b.name, x: 0, w: 140 },
          { text: b.description ?? "", x: 140, w: 200 },
          { text: fmtDate(b.earnedAt), x: 340, w: 90 },
          { text: b.reason ?? "", x: 430, w: 86 },
        ],
        i,
      ),
    );
    c.drawCount(badges.length, "badge");
  }
  c.spacer(8);
}

function renderManagerNotes(c: PdfCanvas, notes: string) {
  c.drawSectionHeader("Manager Notes (Confidential)");
  c.drawParagraph(notes);
  c.spacer(8);
}

// ─── public API ──────────────────────────────────────────────────────────────

export async function renderUserReport(input: UserReportInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const stamp = input.generatedAt.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const contTitle = `${REPORT_TYPE_LABELS[input.reportType] ?? input.reportType} \u2013 ${sanitize(input.name)}`;

  const canvas = new PdfCanvas(doc, font, bold, stamp, contTitle);
  canvas.newPage(true);
  await drawPageOneHeader(canvas, input);

  const rt = input.reportType;
  if (rt === "summary" || rt === "full") {
    renderStats(canvas, input.stats);
    renderProfile(canvas, input);
  }
  if (rt === "time_attendance" || rt === "full") renderTime(canvas, input.timeEntries ?? []);
  if (rt === "tickets" || rt === "full") renderTickets(canvas, input.tickets ?? []);
  if (rt === "tasks" || rt === "full") renderTasks(canvas, input.tasks ?? []);
  if (rt === "assets" || rt === "full") renderAssets(canvas, input.assets ?? []);
  if (rt === "badges" || rt === "full") renderBadges(canvas, input.badges ?? []);
  if (input.managerNotes) renderManagerNotes(canvas, input.managerNotes);

  canvas.finalize();
  return doc.save();
}

export { renderUserReport as renderSimpleUserReport };
