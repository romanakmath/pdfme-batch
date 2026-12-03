/**
 * Filename = invoice number, plus ".pdf" if it is not already there.
 * The number is not reformatted. Characters that cannot be a single file
 * name are rejected rather than rewritten.
 */

const UNSAFE = /[<>:"|?*\u0000-\u001f]/;

export function filenameFromInvoiceNumber(invoiceNumber) {
  const name = String(invoiceNumber);
  if (name.trim() === "") {
    throw new Error("Invoice number is empty");
  }
  if (name !== name.trim()) {
    throw new Error(
      `Invoice number ${JSON.stringify(name)} has leading or trailing whitespace, so it cannot be used as a file name`,
    );
  }
  if (name.includes("/") || name.includes("\\")) {
    throw new Error(
      `Invoice number ${JSON.stringify(name)} cannot be a file name because it contains a path separator`,
    );
  }
  if (name === "." || name === "..") {
    throw new Error(`Invoice number ${JSON.stringify(name)} cannot be a file name`);
  }
  if (UNSAFE.test(name)) {
    throw new Error(
      `Invoice number ${JSON.stringify(name)} contains a character that is not allowed in a file name`,
    );
  }
  return name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`;
}
