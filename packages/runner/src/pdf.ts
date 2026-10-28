import type { PdfText } from "@zeta/core";
import { readFile } from "node:fs/promises";
import { extractText, getDocumentProxy } from "unpdf";

// The text of a PDF, for a model that does not read PDF files (prepareInput in @zeta/core).
// unpdf is PDF.js in JavaScript: no program to install. A scanned PDF has no text.

/** The text of all pages and the page count. Throws on a file that is not a PDF or has a password. */
export async function pdfText(path: string): Promise<PdfText> {
  // verbosity 0: errors only, no PDF.js warnings in the log.
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(path)), { verbosity: 0 });
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: true });
    return { text, pages: totalPages };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
