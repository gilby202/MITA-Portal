import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export type SimpleUserReportInput = {
  name: string;
  role: string;
  generatedAt: Date;
};

function sanitize(s: string): string {
  return s.replace(/[\u0000-\u001f]/g, " ").replace(/[^\x20-\x7e]/g, "?");
}

export async function renderSimpleUserReport(
  input: SimpleUserReportInput,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawText("User Profile Report", {
    x: 50,
    y: 740,
    size: 22,
    font: bold,
    color: rgb(0.1, 0.1, 0.1),
  });

  let y = 690;
  const drawRow = (label: string, value: string) => {
    page.drawText(label, { x: 50, y, size: 12, font: bold, color: rgb(0.3, 0.3, 0.3) });
    page.drawText(sanitize(value), { x: 170, y, size: 12, font, color: rgb(0, 0, 0) });
    y -= 24;
  };

  drawRow("Name:", input.name);
  drawRow("Role:", input.role);
  drawRow("Generated:", input.generatedAt.toISOString().replace("T", " ").slice(0, 19) + " UTC");

  return await doc.save();
}
