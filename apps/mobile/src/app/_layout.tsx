import { useEffect } from "react";
import * as Notifications from "expo-notifications";
import * as WebBrowser from "expo-web-browser";
import { notificationDestination } from "../implementation/identities.ts";
import { router, DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { useColorScheme } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SessionProvider, useSession } from "../implementation/session.tsx";

const Screens = () => {
  const { workspace, state, busy } = useSession();
  const response = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!response || state.kind === "loading") return;
    Notifications.clearLastNotificationResponse();
    if (!workspace || busy || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER)
      return;
    const target = notificationDestination(workspace, response.notification.request.content.data);
    if (target?.kind === "app") router.push({ pathname: "/open/[app]", params: target.params });
    if (target?.kind === "approval") void WebBrowser.openBrowserAsync(target.url);
  }, [response, workspace, state.kind, busy]);
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={workspace !== null}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="open/[app]" options={{ headerShown: true, headerBackTitle: "Apps" }} />
      </Stack.Protected>
      <Stack.Protected guard={workspace === null}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
    </Stack>
  );
};

export default function RootLayout() {
  const scheme = useColorScheme();
  return (
    <ThemeProvider value={scheme === "dark" ? DarkTheme : DefaultTheme}>
      <SessionProvider>
        <StatusBar style="auto" />
        <Screens />
      </SessionProvider>
    </ThemeProvider>
  );
}
