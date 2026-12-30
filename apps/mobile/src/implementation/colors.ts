import { type ColorValue, Platform, PlatformColor } from "react-native";

const system = (ios: string, android: string): ColorValue =>
  Platform.select({ ios: PlatformColor(ios), default: PlatformColor(android) });

export const colors = {
  text: system("label", "?android:attr/textColorPrimary"),
  secondaryText: system("secondaryLabel", "?android:attr/textColorSecondary"),
  disabledText: system("tertiaryLabel", "?android:attr/textColorTertiary"),
  link: system("link", "?android:attr/colorAccent"),
  error: system("systemRed", "@android:color/holo_red_dark"),
  warning: system("systemOrange", "@android:color/holo_orange_dark"),
  separator: system("separator", "?android:attr/textColorTertiary"),
  buttonBackground: system("label", "?android:attr/textColorPrimary"),
  buttonText: system("systemBackground", "?android:attr/colorBackground"),
};
