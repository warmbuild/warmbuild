import type { TenantSummary } from "@warmbuild/api";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Callout, SkeletonCard, Stack, ToastProvider } from "@warmbuild/ui";
import { Admin, AdminLoading } from "./admin/admin.tsx";
import { loaders, startFirstScreen } from "./first-screen.ts";
import { Shell } from "./dashboard-shell.tsx";
import { Problem, routeOf, useHash, useLoad } from "./hooks.tsx";
import { NoTenants } from "./no-tenants.tsx";
import { RedeemInvite } from "./invites/redeem-invite.tsx";
import { goToSignIn, restorePendingHash } from "./sign-in-redirect.ts";
import { TenantLoading, TenantView } from "./tenant-view.tsx";

/** The screen the address opens, drawn before the account is known. */
function OpeningSkeleton({ route }: { readonly route: ReadonlyArray<string> }) {
  const [section, id, tab] = route;
  if (section === "admin") return <AdminLoading tab={id ?? "tenants"} />;
  if (section === undefined || section === "t") {
    return <TenantLoading tenantId={id ?? ""} tab={tab ?? "overview"} />;
  }
  return <SkeletonCard rows={4} label="Loading your account" />;
}

function App() {
  const route = useHash();
  const me = useLoad(loaders.me, [], "me");

  if (me.error?.tag === "SignedOut") {
    goToSignIn();
    return null;
  }
  if (me.error)
    return (
      <Shell>
        <Problem error={me.error} onRetry={me.reload} />
      </Shell>
    );
  if (!me.data) {
    return (
      <Shell>
        <OpeningSkeleton route={route} />
      </Shell>
    );
  }

  restorePendingHash();
  const data = me.data;
  const installed = new URLSearchParams(window.location.search).get("installed");
  const [section, id, tab, ...rest] = route;
  let body: ReactNode;
  let current: TenantSummary | undefined;
  if (section === "invite" && id) body = <RedeemInvite code={id} />;
  else if (section === "admin" && data.isAdmin) body = <Admin tab={id ?? "tenants"} />;
  else {
    const tenant =
      data.tenants.find((t) => t.id === id) ??
      (section === "t" && id && data.isAdmin ? undefined : data.tenants[0]);
    current = tenant;
    const tenantId = tenant?.id ?? (section === "t" ? id : undefined);
    body = tenantId ? (
      <TenantView
        key={tenantId}
        me={data}
        tenantId={tenantId}
        tab={tab ?? "overview"}
        rest={rest}
      />
    ) : (
      <NoTenants me={data} />
    );
  }
  return (
    <Shell me={data}>
      <Stack gap={6}>
        {installed !== null && (
          <Callout tone="success">
            The GitHub App is installed.
            {current?.status === "pending" &&
              " New accounts wait for approval; you can set everything up meanwhile."}
            {current && (
              <>
                {" "}
                Next: <a href={`#/t/${current.id}/setup`}>set up CI</a>, and Warmbuild shows the
                change for your workflow.
              </>
            )}
          </Callout>
        )}
        {body}
      </Stack>
    </Shell>
  );
}

startFirstScreen(routeOf(window.location.hash));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
