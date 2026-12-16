/**
 * One CSV cell, escaped the way a spreadsheet expects.
 *
 * Kept in its own module, away from the export service, so the escaping rule is
 * testable without dragging the PDF/JSX half of the export feature into a check
 * script — and reusable the day a second CSV sink appears.
 *
 * Two distinct things are handled, and they are not interchangeable:
 *
 *   - structural escaping — a value containing a comma, a quote, or a newline would
 *     otherwise break the column count, so it is wrapped in double quotes with any
 *     inner quote doubled (RFC 4180);
 *   - formula-injection mitigation — a spreadsheet interprets a cell beginning with
 *     `=`, `+`, `-`, `@` (and, for leniency, a leading tab or carriage return) as a
 *     formula, so the value is prefixed with an apostrophe, which spreadsheets treat
 *     as "the rest is text".
 *
 * Today's export columns are enums, numbers, and translation strings, so neither
 * case can currently arise from real data; the escaping exists because a CSV's
 * column set is exactly the kind of thing that grows a free-text field later, and
 * the reader of that future diff should not have to remember where the sink is.
 */
export const csvCell = (value: unknown): string => {
    let text = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
    }
    if (/[",\n\r]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
};
