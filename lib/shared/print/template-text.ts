/**
 * A label as a template's text holds it: written as HTML, and never read as a tag of the template
 * language.
 */
const templateText = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{\{/g, "\\{{");

export { templateText };
