import { Option, Result, Schema } from "effect";
import { parse } from "yaml";

// Project files and tool output are written by others: one that does not parse is read as
// "no document", and each caller decides what that means.

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export const yamlDocument = (text: string): unknown =>
  Result.getOrUndefined(Result.try(() => parse(text)));

export const jsonDocument = (text: string): unknown => Option.getOrUndefined(decodeJson(text));
