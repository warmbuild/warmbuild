const PENDING_HASH = "warmbuild-pending-hash";

export const restorePendingHash = () => {
  try {
    const hash = window.sessionStorage.getItem(PENDING_HASH);
    if (!hash) return;
    window.sessionStorage.removeItem(PENDING_HASH);
    if (hash.startsWith("#/invite/") && !window.location.hash) window.location.hash = hash;
  } catch {
    // No storage: nothing was kept.
  }
};

// An invite code stays in this tab (sessionStorage) across the sign-in: in `next` it would
// reach the server's request log, which the fragment keeps it out of.
export const goToSignIn = () => {
  let hash = window.location.hash;
  if (hash.startsWith("#/invite/")) {
    try {
      window.sessionStorage.setItem(PENDING_HASH, hash);
      hash = "";
    } catch {
      // No storage (a private window): the code travels in `next`.
    }
  }
  window.location.href = `/auth/github/login?next=${encodeURIComponent("/app/" + hash)}`;
};
