import { Tabs } from "expo-router";
import { Pressable, Text } from "react-native";
import { useSession } from "../../implementation/session.tsx";
import { colors } from "../../implementation/colors.ts";

export default function TabsLayout() {
  const { signOut } = useSession();
  return (
    <Tabs
      screenOptions={{
        headerRight: () => (
          <Pressable
            accessibilityRole="button"
            onPress={() => void signOut()}
            style={{ paddingHorizontal: 16 }}
          >
            <Text style={{ fontSize: 17, color: colors.link }}>Sign out</Text>
          </Pressable>
        ),
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Scheduled approvals" }} />
      <Tabs.Screen name="apps" options={{ title: "Apps" }} />
    </Tabs>
  );
}
