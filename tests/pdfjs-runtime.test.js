import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

test("PDF.js can parse generated PDF documents in the Node runtime", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Certificate of Completion");
  const task = getDocument({ data: await pdf.save(), verbosity: 0 });
  try {
    const document = await task.promise;
    assert.equal(document.numPages, 1);
    const text = await (await document.getPage(1)).getTextContent();
    assert.ok(text.items.some((item) => item.str.includes("Certificate of Completion")));
  } finally {
    await task.destroy();
  }
});
