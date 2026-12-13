const ESC = "\x1b[";

// Each style ends with its own reset (22 for bold and faint, 39 for the colour), so styles nest.
export const sgr = (open: string, close: string) => (text: string) =>
  text === "" ? text : `${ESC}${open}m${text}${ESC}${close}m`;

export const HIDE_CURSOR = `${ESC}?25l`;
export const SHOW_CURSOR = `${ESC}?25h`;
export const CLEAR_LINE = `\r${ESC}2K`;
