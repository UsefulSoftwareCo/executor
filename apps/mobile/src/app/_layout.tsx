import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { useColorScheme } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SessionProvider, useSession } from "../implementation/session.tsx";

const Screens = () => {
  const { state } = useSession();
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={state.kind === "signed-in"}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="open/[app]" options={{ headerShown: true, headerBackTitle: "Apps" }} />
      </Stack.Protected>
      <Stack.Protected guard={state.kind !== "signed-in"}>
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
