import {
  Activity01Icon,
  BoxesIcon,
  File01Icon,
  FingerPrintIcon,
  Home01Icon,
  Key01Icon,
  Plug01Icon,
  Settings05Icon,
  TaskDone01Icon,
  Shield01Icon,
  UserCircleIcon,
  UserGroupIcon,
  UserIcon,
} from "@hugeicons/core-free-icons";

export const items = [
  { to: "/org/$organizationSlug", label: "Home", icon: Home01Icon, exact: true },
  { to: "/org/$organizationSlug/apps", label: "Apps", icon: BoxesIcon },
  { to: "/org/$organizationSlug/connect", label: "Connections", icon: Plug01Icon },
  { to: "/org/$organizationSlug/accounts", label: "Accounts", icon: UserCircleIcon },
  { to: "/org/$organizationSlug/approvals", label: "Approvals", icon: Shield01Icon },
  { to: "/org/$organizationSlug/files", label: "Files", icon: File01Icon },
  { to: "/org/$organizationSlug/groups", label: "Groups", icon: UserGroupIcon },
  { to: "/org/$organizationSlug/activity", label: "Activity", icon: Activity01Icon },
] as const;

export const adminItems = [
  { to: "/org/$organizationSlug/tasks", label: "Tasks", icon: TaskDone01Icon },
] as const;

export const settings = {
  to: "/org/$organizationSlug/settings",
  label: "Settings",
  icon: Settings05Icon,
} as const;

export const accountItems = [
  { to: "/account/profile", label: "Profile", icon: UserIcon },
  { to: "/account/security", label: "Security", icon: FingerPrintIcon },
  { to: "/account/tokens", label: "Tokens", icon: Key01Icon },
] as const;
