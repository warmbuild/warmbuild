// Thrown deep in the recursive SLF parse and turned into ActivityLogError by parseActivityLog.
export class Malformed extends Error {}
export class Truncated extends Error {
  constructor() {
    super("the log ends early");
  }
}

type Token =
  | { readonly t: "int"; readonly v: number }
  | { readonly t: "double"; readonly v: number }
  | { readonly t: "null" }
  | { readonly t: "string"; readonly v: string }
  | { readonly t: "data"; readonly v: string }
  | { readonly t: "array"; readonly n: number }
  | { readonly t: "class"; readonly name: string }
  | { readonly t: "instance"; readonly name: string };

const SLF_MAGIC = "SLF0";
const DOUBLE_BYTES = 8;

const isLowerHexDigit = (byte: number) => (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 102);

// SLF0 tokens: a run of lowercase hex digits (the value) followed by a one-character marker.
export class Reader {
  private at = SLF_MAGIC.length;
  private readonly classes: Array<string> = [];
  private readonly bytes: Buffer;

  constructor(bytes: Buffer) {
    this.bytes = bytes;
    if (bytes.toString("latin1", 0, SLF_MAGIC.length) !== SLF_MAGIC) {
      throw new Malformed("not an SLF0 log");
    }
  }

  get done() {
    return this.at >= this.bytes.length;
  }

  next(): Token {
    for (;;) {
      const token = this.token();
      if (token.t !== "class") return token;
      this.classes.push(token.name);
    }
  }

  private token(): Token {
    if (this.done) throw new Truncated();
    const start = this.at;
    const end = this.endOfDigits(start);
    if (end >= this.bytes.length) throw new Truncated();
    const marker = String.fromCharCode(this.bytes[end]!);
    const digits = this.bytes.toString("latin1", start, end);
    this.at = end + 1;
    return this.tokenFor(marker, digits, end);
  }

  private endOfDigits(start: number) {
    let end = start;
    while (end < this.bytes.length && isLowerHexDigit(this.bytes[end]!)) end++;
    return end;
  }

  private tokenFor(marker: string, digits: string, markerAt: number): Token {
    switch (marker) {
      case "#":
        return { t: "int", v: Number.parseInt(digits, 10) };
      case "^":
        return { t: "double", v: doubleOf(digits) };
      case "-":
        return { t: "null" };
      case '"':
        return { t: "string", v: this.text(Number.parseInt(digits, 10)) };
      case "*":
        return { t: "data", v: this.text(Number.parseInt(digits, 10)) };
      case "(":
        return { t: "array", n: Number.parseInt(digits, 10) };
      case "%":
        return { t: "class", name: this.className(Number.parseInt(digits, 10)) };
      case "@":
        return { t: "instance", name: this.classes[Number.parseInt(digits, 10) - 1] ?? "?" };
      default:
        throw new Malformed(`unexpected token ${JSON.stringify(marker)} at ${markerAt}`);
    }
  }

  private text(length: number) {
    if (this.at + length > this.bytes.length) throw new Truncated();
    const value = this.bytes.toString("utf8", this.at, this.at + length);
    this.at += length;
    return value;
  }

  private className(length: number) {
    const name = this.bytes.toString("latin1", this.at, this.at + length);
    this.at += length;
    return name;
  }
}

const doubleOf = (hex: string) => {
  const bytes = Buffer.from(hex, "hex");
  return bytes.length === DOUBLE_BYTES ? bytes.readDoubleLE(0) : Number.NaN;
};
