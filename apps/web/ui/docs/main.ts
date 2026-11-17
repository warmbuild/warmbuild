import "../site/site.css";
import "../site/site.ts";
import { docsUrl, pageOfSection } from "../content/docs-pages.ts";

/**
 * The docs were one page until each part got its own. Links from before, such as
 * /docs/#selection in a README, a bookmark or an old CI summary, land on /docs/ with the section
 * in the hash; the server never sees the hash, so the redirect happens here.
 */
const redirectOldAnchor = () => {
  if (location.pathname !== "/docs/") return;
  const id = decodeURIComponent(location.hash.slice(1));
  const page = pageOfSection(id);
  if (!page || page.slug === "") return;
  location.replace(docsUrl(id));
};

redirectOldAnchor();
