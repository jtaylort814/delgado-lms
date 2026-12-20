// Completion certificates for drivers and office employees: shared markup for the screen, a dedicated
// single-certificate print flow (US Letter landscape, 0.5in margins — see the @page rules in styles.css),
// and a client-side PDF export with the same page geometry built with pdf-lib.
import { PDFDocument, StandardFonts, rgb } from "./vendor/pdf-lib.mjs";

const LOGO_URL = "./assets/Delgado-logo.png";
// US Letter landscape in PDF points (72 pt per inch) with 0.5in printer-safe margins.
export const PAGE = { width: 792, height: 612, margin: 36 };
const COLORS = {
  navy: rgb(17 / 255, 39 / 255, 64 / 255),
  blue: rgb(23 / 255, 77 / 255, 120 / 255),
  gold: rgb(198 / 255, 146 / 255, 44 / 255),
  ink: rgb(23 / 255, 50 / 255, 74 / 255),
  muted: rgb(94 / 255, 113 / 255, 130 / 255)
};

let certificates = [];
let logoBytes = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

export function formatCertificateDate(value) {
  if (!value) return "—";
  const text = String(value).slice(0, 10);
  const [year, month, day] = text.split("-").map(Number);
  if (!year || !month || !day) return text;
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

/**
 * Normalizes a completed training record into the fields printed on a certificate.
 * `{ id, recipient, employeeId, course, completedAt, score, footnote? }`
 */
export function certificateRecord({ id, recipient, employeeId, course, completedAt, score, footnote = "" }) {
  return {
    id: String(id),
    recipient: String(recipient || "").trim() || "Employee",
    employeeId: String(employeeId || "").trim(),
    course: String(course || "").trim() || "Training course",
    completedAt: completedAt ? String(completedAt).slice(0, 10) : "",
    score: score == null ? null : Number(score),
    footnote: String(footnote || "")
  };
}

export function certificateMeta(record) {
  return [
    record.employeeId ? `Employee ID ${record.employeeId}` : "",
    `Completed ${formatCertificateDate(record.completedAt)}`,
    record.score == null ? "" : `Score ${record.score}%`
  ].filter(Boolean).join(" · ");
}

export function certificateMarkup(record, index) {
  return `<article class="certificate" data-certificate-index="${index}" data-certificate-id="${escapeHtml(record.id)}" aria-label="Certificate of Completion: ${escapeHtml(record.course)}">
    <img class="certificate-logo" src="${LOGO_URL}" alt="Delgado Logistics">
    <div class="eyebrow">DELGADO LOGISTICS • TRAINING CENTER</div>
    <h1>Certificate of Completion</h1>
    <p class="certificate-lead">This certifies that</p>
    <div class="certificate-name">${escapeHtml(record.recipient)}</div>
    <p class="certificate-lead">has successfully completed</p>
    <h2 class="certificate-course">${escapeHtml(record.course)}</h2>
    <p class="certificate-meta">${escapeHtml(certificateMeta(record))}</p>
    ${record.footnote ? `<p class="certificate-meta">${escapeHtml(record.footnote)}</p>` : ""}
  </article>`;
}

/** Screen layout: each certificate with its own Print / Download PDF actions (hidden when printing). */
export function certificateListMarkup(records) {
  certificates = records.map((record) => certificateRecord(record));
  return `<div class="certificate-list">${certificates.map((record, index) => `<section class="certificate-entry">
    <div class="certificate-actions no-print">
      <span class="certificate-actions-title">${escapeHtml(record.course)}</span>
      <div class="actions">
        <button class="btn secondary small" type="button" data-certificate-action="print" data-certificate-index="${index}">Print Certificate</button>
        <button class="btn small" type="button" data-certificate-action="download" data-certificate-index="${index}">Download PDF</button>
      </div>
    </div>
    ${certificateMarkup(record, index)}
  </section>`).join("")}</div>`;
}

export function printableFileName(record) {
  const slug = record.course.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "certificate";
  return `Delgado-Certificate-${slug}${record.completedAt ? `-${record.completedAt}` : ""}.pdf`;
}

// Printing: only the chosen certificate is rendered; the shell, menus, buttons, and footer are hidden by the
// print stylesheet, and the certificate fills the single 10in x 7.5in printable area.
export function printCertificate(index) {
  const element = document.querySelector(`.certificate[data-certificate-index="${index}"]`);
  if (!element) return false;
  document.body.classList.add("printing-certificate");
  element.classList.add("is-printing");
  const cleanup = () => {
    document.body.classList.remove("printing-certificate");
    element.classList.remove("is-printing");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
  // Browsers without afterprint support still get a clean screen once the dialog closes.
  setTimeout(() => { if (document.body.classList.contains("printing-certificate")) cleanup(); }, 60_000);
  return true;
}

async function loadLogo() {
  if (logoBytes) return logoBytes;
  const response = await fetch(LOGO_URL, { cache: "force-cache" });
  if (!response.ok) throw new Error("The Delgado logo could not be loaded for the certificate.");
  logoBytes = new Uint8Array(await response.arrayBuffer());
  return logoBytes;
}

// Shrinks a line's font size until it fits the printable width (long course titles never clip).
function fitSize(font, text, size, maxWidth, minimum = 10) {
  let current = size;
  while (current > minimum && font.widthOfTextAtSize(text, current) > maxWidth) current -= 1;
  return current;
}

function wrapText(font, text, size, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !line) line = candidate;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

/** Builds the certificate PDF: one US Letter landscape page, 0.5in margins, content centered. */
export async function buildCertificatePdf(input) {
  const record = certificateRecord(input);
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Certificate of Completion – ${record.course}`);
  pdf.setAuthor("Delgado Logistics, LLC");
  pdf.setSubject(`${record.recipient} · ${record.course}`);
  pdf.setProducer("Delgado Logistics LMS");
  pdf.setCreator("Delgado Logistics LMS");
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const { width, height, margin } = PAGE;
  const innerWidth = width - margin * 2;
  const innerHeight = height - margin * 2;

  // Double gold border just inside the printer-safe margin (mirrors the on-screen 10px double border).
  page.drawRectangle({ x: margin, y: margin, width: innerWidth, height: innerHeight, borderColor: COLORS.gold, borderWidth: 3 });
  page.drawRectangle({ x: margin + 8, y: margin + 8, width: innerWidth - 16, height: innerHeight - 16, borderColor: COLORS.gold, borderWidth: 1.5 });

  const textWidth = innerWidth - 120;
  const centerX = width / 2;
  const centered = (text, size, font, y, color) => {
    page.drawText(text, { x: centerX - font.widthOfTextAtSize(text, size) / 2, y, size, font, color });
  };

  // Measure the block first so it can be centered vertically inside the border.
  const titleSize = 34;
  const nameSize = fitSize(bold, record.recipient, 30, textWidth, 16);
  const courseSize = fitSize(bold, record.course, 22, textWidth * 1.6, 14);
  const courseLines = wrapText(bold, record.course, courseSize, textWidth);
  const metaText = certificateMeta(record);
  const metaSize = fitSize(regular, metaText, 12, textWidth, 8);
  const logoHeight = 96;
  const blocks = [
    { height: logoHeight, gap: 14 },
    { height: 10, gap: 14 },               // eyebrow
    { height: titleSize, gap: 20 },        // title
    { height: 13, gap: 12 },               // "This certifies that"
    { height: nameSize, gap: 14 },         // recipient
    { height: 13, gap: 12 },               // "has successfully completed"
    { height: courseSize * courseLines.length + (courseLines.length - 1) * 6, gap: 18 }, // course
    { height: metaSize, gap: record.footnote ? 8 : 0 },
    ...(record.footnote ? [{ height: 10, gap: 0 }] : [])
  ];
  const total = blocks.reduce((sum, block) => sum + block.height + block.gap, 0);
  let cursor = height / 2 + total / 2;

  const logo = await pdf.embedPng(await loadLogo());
  const logoDims = logo.scale(logoHeight / logo.height);
  cursor -= logoHeight;
  page.drawImage(logo, { x: centerX - logoDims.width / 2, y: cursor, width: logoDims.width, height: logoDims.height });
  cursor -= blocks[0].gap;

  cursor -= 10;
  centered("DELGADO LOGISTICS  •  TRAINING CENTER", 10, bold, cursor, COLORS.blue);
  cursor -= blocks[1].gap;

  cursor -= titleSize;
  centered("Certificate of Completion", titleSize, bold, cursor, COLORS.blue);
  cursor -= blocks[2].gap;

  cursor -= 13;
  centered("This certifies that", 13, regular, cursor, COLORS.ink);
  cursor -= blocks[3].gap;

  cursor -= nameSize;
  centered(record.recipient, nameSize, bold, cursor, COLORS.navy);
  cursor -= blocks[4].gap;

  cursor -= 13;
  centered("has successfully completed", 13, regular, cursor, COLORS.ink);
  cursor -= blocks[5].gap;

  for (const line of courseLines) {
    cursor -= courseSize;
    centered(line, courseSize, bold, cursor, COLORS.navy);
    cursor -= 6;
  }
  cursor -= blocks[6].gap - 6;

  cursor -= metaSize;
  centered(metaText, metaSize, regular, cursor, COLORS.muted);
  if (record.footnote) {
    cursor -= blocks[7].gap + 10;
    centered(record.footnote, 10, regular, cursor, COLORS.muted);
  }

  return pdf.save();
}

export async function downloadCertificatePdf(index) {
  const record = certificates[index];
  if (!record) return false;
  const bytes = await buildCertificatePdf(record);
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = printableFileName(record);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

export function currentCertificates() {
  return certificates;
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-certificate-action]");
  if (!button) return;
  const index = Number(button.dataset.certificateIndex);
  if (button.dataset.certificateAction === "print") printCertificate(index);
  if (button.dataset.certificateAction === "download") {
    button.disabled = true;
    try {
      await downloadCertificatePdf(index);
    } catch (error) {
      const toast = document.querySelector("#toast");
      if (toast) {
        toast.textContent = error.message;
        toast.classList.add("show", "error-toast");
        setTimeout(() => toast.classList.remove("show", "error-toast"), 4000);
      }
    } finally {
      button.disabled = false;
    }
  }
});
