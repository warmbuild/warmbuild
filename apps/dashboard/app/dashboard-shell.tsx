import type { Me } from "@warmbuild/api";
import type { ReactNode } from "react";
import {
  AppShell,
  Avatar,
  HideOnMobile,
  LinkButton,
  Menu,
  Select,
  Skeleton,
  Stack,
  ThemeToggle,
} from "@warmbuild/ui";
import { useHash } from "./hooks.tsx";

const ACCOUNT_SELECT_WIDTH = 220;
const ADMIN_LINK_WIDTH = 52;
const CONTROL_HEIGHT = 28;
const AVATAR_SIZE = 24;

export function Shell({ me, children }: { readonly me?: Me; readonly children: ReactNode }) {
  const route = useHash();
  const onAdmin = route[0] === "admin";
  const nav = !me ? (
    <Skeleton width={ACCOUNT_SELECT_WIDTH} height={CONTROL_HEIGHT} />
  ) : (
    me.tenants.length > 0 && (
      <Select
        label="Account"
        hideLabel
        size="sm"
        value={
          route[0] === "t"
            ? (route[1] ?? "")
            : route[0] === "admin"
              ? ""
              : (me.tenants[0]?.id ?? "")
        }
        onChange={(e) =>
          (window.location.hash = e.target.value ? `#/t/${e.target.value}` : "#/admin")
        }
        options={[
          ...me.tenants.map((t) => ({ value: t.id, label: t.login })),
          ...(me.isAdmin ? [{ value: "", label: "Admin" }] : []),
        ]}
      />
    )
  );
  const actions = (
    <Stack direction="row" gap={1}>
      <HideOnMobile>
        <Stack direction="row" gap={1}>
          {!me && <Skeleton width={ADMIN_LINK_WIDTH} height={CONTROL_HEIGHT} />}
          {me?.isAdmin && (
            <LinkButton
              variant="ghost"
              size="sm"
              href="#/admin"
              aria-current={onAdmin ? "page" : undefined}
            >
              Admin
            </LinkButton>
          )}
          <LinkButton variant="ghost" size="sm" href="/docs/">
            Docs
          </LinkButton>
        </Stack>
      </HideOnMobile>
      <ThemeToggle />
      {!me && <Skeleton width={AVATAR_SIZE} height={AVATAR_SIZE} radius="50%" />}
      {me && (
        <Menu
          label={`Account menu for ${me.user.login}`}
          trigger={<Avatar src={me.user.avatarUrl} login={me.user.login} />}
          heading={
            <>
              Signed in as<b>{me.user.login}</b>
            </>
          }
        >
          {me.isAdmin && (
            <a href="#/admin" aria-current={onAdmin ? "page" : undefined}>
              Admin
            </a>
          )}
          <a href="/docs/">Docs</a>
          <a href="/">Home</a>
          <hr />
          <a href="/auth/logout">Sign out</a>
        </Menu>
      )}
    </Stack>
  );
  return (
    <AppShell nav={nav} actions={actions}>
      {children}
    </AppShell>
  );
}
