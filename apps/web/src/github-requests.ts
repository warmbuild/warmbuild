import { githubHeaders } from "@warmbuild/backend/github-app";

export const GITHUB_API = "https://api.github.com";

export const getJson = async (token: string, path: string) => {
  const response = await fetch(`${GITHUB_API}${path}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`GitHub ${path.split("?")[0]} ${response.status}`);
  return response.json();
};

export const failUnlessOk = async (response: Response, what: string) => {
  if (response.ok) return response;
  throw new Error(`GitHub ${what} ${response.status}`);
};

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export const contentsPath = (repository: string, path: string, ref: string) =>
  `/repos/${encodePath(repository)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`;

// The Contents API takes file contents as base64 of their UTF-8 bytes.
export const base64Of = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const chars = Array.from(bytes, (byte) => String.fromCharCode(byte));
  return btoa(chars.join(""));
};
