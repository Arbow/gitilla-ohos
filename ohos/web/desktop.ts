import { resolveLanguage, translate } from "../../src/i18n";

// The shared settings views reference desktop services. Do not expose them
// through the repository bridge or attempt Tauri IPC on HarmonyOS.
export const isTauri = () => false;
export async function invoke(): Promise<never> {
  const language = resolveLanguage(document.documentElement.lang, navigator.language);
  throw Error(translate(language, "settings.unavailableOnOHOS"));
}
