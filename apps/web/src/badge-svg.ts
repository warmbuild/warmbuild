// A shields-style badge: a grey label on the left, a coloured message on the right. Pure, so the
// README badge route and its tests render the same bytes.

export interface Badge {
  readonly label: string;
  readonly message: string;
  /** The message side's fill, a CSS colour such as `#4c1`. */
  readonly color: string;
}

// Average advance of an 11px Verdana glyph; `textLength` stretches the text to the width counted
// from it, so a wider string never spills out of its box.
const CHAR_WIDTH = 7;
// Space on either side of each text, as shields.io leaves it.
const PADDING = 5;
// Shields' badge height; README badges line up when they share it.
const HEIGHT = 20;
const LABEL_COLOR = "#555";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeXml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

/** The text's width in pixels, counted from its characters (code points, not UTF-16 units). */
export const textWidth = (text: string) => Array.from(text).length * CHAR_WIDTH;

const boxWidth = (text: string) => textWidth(text) + 2 * PADDING;

const text = (content: string, centre: number) => {
  const escaped = escapeXml(content);
  const fit = `textLength="${textWidth(content)}" lengthAdjust="spacingAndGlyphs"`;
  return (
    `<text x="${centre}" y="15" fill="#010101" fill-opacity=".3" ${fit}>${escaped}</text>` +
    `<text x="${centre}" y="14" ${fit}>${escaped}</text>`
  );
};

export const badgeSvg = (badge: Badge) => {
  const labelWidth = boxWidth(badge.label);
  const messageWidth = boxWidth(badge.message);
  const width = labelWidth + messageWidth;
  const title = escapeXml(`${badge.label}: ${badge.message}`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HEIGHT}" ` +
    `role="img" aria-label="${title}"><title>${title}</title>` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" ` +
    `stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${width}" height="${HEIGHT}" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${labelWidth}" height="${HEIGHT}" fill="${LABEL_COLOR}"/>` +
    `<rect x="${labelWidth}" width="${messageWidth}" height="${HEIGHT}" ` +
    `fill="${escapeXml(badge.color)}"/>` +
    `<rect width="${width}" height="${HEIGHT}" fill="url(#s)"/></g>` +
    `<g fill="#fff" text-anchor="middle" ` +
    `font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">` +
    text(badge.label, labelWidth / 2) +
    text(badge.message, labelWidth + messageWidth / 2) +
    `</g></svg>`
  );
};
