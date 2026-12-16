import { ClientError } from "./errors.js";

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const input = String(text).replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field === "") {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new ClientError("CSV contains an unclosed quoted field.");
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  if (!rows.length) throw new ClientError("CSV file is empty.");

  const headers = rows.shift().map((header) => header.trim().toLowerCase());
  if (new Set(headers).size !== headers.length) throw new ClientError("CSV contains duplicate column names.");
  const parsed = rows.map((cells, rowIndex) => {
    const item = Object.fromEntries(headers.map((header, index) => [header, (cells[index] || "").trim()]));
    if (cells.length > headers.length && cells.slice(headers.length).some((cell) => cell.trim())) {
      throw new ClientError(`CSV row ${rowIndex + 2} has more values than the header.`);
    }
    return { ...item, rowNumber: rowIndex + 2 };
  });
  Object.defineProperty(parsed, "headers", { value: headers });
  return parsed;
}
